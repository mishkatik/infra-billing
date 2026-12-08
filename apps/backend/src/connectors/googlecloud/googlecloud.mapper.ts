import Decimal from 'decimal.js';
import type { PaymentData, ServiceData } from '../connector.interface';
import type { BigQueryResults } from './googlecloud.types';

export function invoiceMonth(now: Date, offset: number): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    .toISOString()
    .slice(0, 7)
    .replace('-', '');
}

export function mapGoogleCloudCosts(rows: NonNullable<BigQueryResults['rows']>, current: string) {
  const payments: PaymentData[] = [];
  const services = new Map<string, ServiceData>();
  let currency: string | undefined;

  for (const { f } of rows) {
    const [month, serviceId, description, unit, cost] = f.map(({ v }) => v);
    if (
      !month ||
      !/^\d{4}(0[1-9]|1[0-2])$/.test(month) ||
      !serviceId ||
      !description ||
      !unit ||
      !/^[A-Z]{3}$/.test(unit) ||
      cost == null
    ) {
      throw new Error('Google Cloud: unexpected BigQuery billing row');
    }
    currency ??= unit;
    if (currency !== unit)
      throw new Error('Google Cloud: billing export contains multiple currencies');

    const amount = new Decimal(cost);
    if (!amount.isFinite()) throw new Error('Google Cloud: invalid BigQuery billing amount');
    const serviceExternalId = `googlecloud:service:${serviceId}`;
    const date = new Date(`${month.slice(0, 4)}-${month.slice(4)}-01T00:00:00Z`);
    // Keep zero and negative totals so a credit can correct a charge imported on a prior sync.
    payments.push({
      externalId: `googlecloud:month:${month}:${serviceId}`,
      amount,
      currency,
      date,
      type: 'charge',
      description,
      serviceExternalId,
    });

    const service: ServiceData = services.get(serviceExternalId) ?? {
      externalId: serviceExternalId,
      name: description,
      type: 'other',
      currency,
      period: 'monthly',
      nextBilling: null,
      meta: {},
    };
    if (month !== current || service.meta.lastMonth === undefined) {
      service.cost = Decimal.max(0, amount);
    }
    if (month === current) service.name = description;
    service.meta[month === current ? 'monthToDate' : 'lastMonth'] = amount.toFixed(2);
    services.set(serviceExternalId, service);
  }

  return {
    account: { balance: null, currency: currency ?? 'USD' },
    services: [...services.values()],
    payments,
  };
}
