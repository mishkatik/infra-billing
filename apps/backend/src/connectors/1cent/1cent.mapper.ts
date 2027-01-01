import type { PaymentData, ServiceData } from '../connector.interface';
import type { OneCentService, OneCentTransaction } from './1cent.types';

/** Every amount in the API is in roubles. */
export const ONE_CENT_CURRENCY = 'RUB';

const PERIODS: Record<number, string> = { 3: 'quarterly', 12: 'yearly' };

function parseDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Suspended servers still renew; deleted ones are gone. */
export function isLiveOneCentService(s: OneCentService): boolean {
  return !/delet/i.test(s.status ?? '');
}

export function mapOneCentService(s: OneCentService): ServiceData {
  const months = s.periodMonths ?? 1;
  const price = s.renewalPrice ?? s.nextCharge?.amount ?? undefined;
  const period = PERIODS[months];
  return {
    externalId: s.id,
    name: s.name || s.tariff?.name || s.id,
    type: s.productType === 'DEDICATED' ? 'dedicated' : 'vps',
    // Datacenter codes start with the country: "nl", "fi-hicpu".
    countryCode: /^([a-z]{2})(?:-|$)/i.exec(s.datacenter?.code ?? '')?.[1]?.toUpperCase(),
    // The price covers the whole term. Half a year has no period of its own, so it goes per month.
    cost: period ? price : price?.div(months),
    currency: ONE_CENT_CURRENCY,
    // Without a price the stored cost stays, and it must keep its own period.
    period: price && (period ?? 'monthly'),
    nextBilling: parseDate(s.nextCharge?.at) ?? parseDate(s.expiresAt),
    meta: {
      plan: s.tariff?.name ?? null,
      status: s.status ?? null,
      ip: s.ipv4 ?? null,
      os: s.osImage ?? null,
      location: s.datacenter?.name ?? null,
      autoRenew: s.autoRenew ?? null,
      periodMonths: months,
    },
  };
}

/**
 * Top-ups and charges. `CREDIT` rows (money returned for unused days, bonuses) were not paid by the
 * owner: they only show up in the balance. So do rows whose sign contradicts their type.
 */
export function mapOneCentTransaction(t: OneCentTransaction): PaymentData | null {
  const date = parseDate(t.createdAt);
  const topup = t.type === 'DEPOSIT' && t.signedAmount.gt(0);
  const charge = t.type === 'CHARGE' && t.signedAmount.lt(0);
  if (!date || !(topup || charge)) return null;
  return {
    externalId: `transaction:${t.id}`,
    type: topup ? 'topup' : 'charge',
    amount: t.signedAmount.abs(),
    currency: ONE_CENT_CURRENCY,
    date,
    description: t.description || undefined,
    serviceExternalId: (charge && t.serviceId) || undefined,
  };
}
