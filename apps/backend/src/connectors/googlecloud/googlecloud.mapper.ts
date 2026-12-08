import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import type { cloudasset_v1 } from '@googleapis/cloudasset';
import type { PaymentData, ServiceData } from '../connector.interface';
import type { BigQueryResults } from './googlecloud.types';

export const ASSET_TYPES: Record<string, string> = {
  'compute.googleapis.com/Instance': 'vps',
  'compute.googleapis.com/Disk': 'storage',
  'storage.googleapis.com/Bucket': 'storage',
  'sqladmin.googleapis.com/Instance': 'db',
};

export function invoiceMonth(now: Date, offset: number): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    .toISOString()
    .slice(0, 7)
    .replace('-', '');
}

export function mapGoogleCloudCosts(
  assets: cloudasset_v1.Schema$ResourceSearchResult[],
  rows: NonNullable<BigQueryResults['rows']>,
  current: string,
) {
  const services = new Map<string, ServiceData>();
  const assetIds = new Map<string, string>();
  for (const asset of assets) {
    if (!asset.name || !asset.assetType || !ASSET_TYPES[asset.assetType])
      throw new Error('Google Cloud: unexpected asset inventory result');
    const id = `googlecloud:resource:${asset.name}`;
    if (assetIds.has(asset.name)) throw new Error('Google Cloud: duplicate asset inventory result');
    assetIds.set(asset.name, id);
    services.set(id, {
      externalId: id,
      name: asset.displayName || asset.name.split('/').pop() || asset.name,
      type: ASSET_TYPES[asset.assetType],
      cost: new Decimal(0),
      period: 'monthly',
      nextBilling: null,
      meta: { assetType: asset.assetType, location: asset.location ?? null },
    });
  }
  const sums = new Map<string, { id: string; month: string; amount: Decimal; currency: string }>();
  const ledger = new Map<
    string,
    { id: string; month: string; amount: Decimal; currency: string }
  >();
  let currency: string | undefined;
  for (const { f } of rows) {
    const [month, serviceId, description, unit, resource, cost] = f.map(({ v }) => v);
    if (
      !month ||
      !/^\d{4}(0[1-9]|1[0-2])$/.test(month) ||
      !serviceId ||
      !description ||
      !unit ||
      !/^[A-Z]{3}$/.test(unit) ||
      cost == null
    )
      throw new Error('Google Cloud: unexpected BigQuery billing row');
    currency ??= unit;
    if (currency !== unit)
      throw new Error('Google Cloud: billing export contains multiple currencies');
    const amount = new Decimal(cost);
    if (!amount.isFinite()) throw new Error('Google Cloud: invalid BigQuery billing amount');
    const id = (resource && assetIds.get(resource)) || `googlecloud:category:${serviceId}`;
    if (!services.has(id))
      services.set(id, {
        externalId: id,
        name: description,
        type: 'other',
        period: 'monthly',
        nextBilling: null,
        meta: { category: true },
      });
    const sourceKey = JSON.stringify([month, serviceId, resource || '']);
    const source = ledger.get(sourceKey);
    ledger.set(sourceKey, {
      id,
      month,
      amount: (source?.amount ?? new Decimal(0)).plus(amount),
      currency: unit,
    });
    const key = JSON.stringify([month, id]);
    const prev = sums.get(key);
    sums.set(key, {
      id,
      month,
      amount: (prev?.amount ?? new Decimal(0)).plus(amount),
      currency: unit,
    });
  }
  const payments: PaymentData[] = [];
  for (const { id, month, amount, currency: unit } of sums.values()) {
    const service = services.get(id)!;
    service.currency = unit;
    service.meta[month === current ? 'monthToDate' : 'lastMonth'] = amount.toFixed(2);
  }
  for (const [sourceKey, { id, month, amount, currency: unit }] of ledger) {
    const service = services.get(id)!;
    const hash = createHash('sha256').update(sourceKey).digest('hex');
    payments.push({
      externalId: `googlecloud:charge:${hash}`,
      type: 'charge',
      amount,
      currency: unit,
      date: new Date(`${month.slice(0, 4)}-${month.slice(4)}-01T00:00:00Z`),
      description: service.name,
      serviceExternalId: id,
    });
  }
  for (const service of services.values()) {
    const raw = service.meta.lastMonth ?? service.meta.monthToDate;
    if (typeof raw === 'string') service.cost = Decimal.max(0, new Decimal(raw));
  }
  return {
    account: { balance: null, currency: currency ?? 'USD' },
    services: [...services.values()],
    payments,
  };
}
