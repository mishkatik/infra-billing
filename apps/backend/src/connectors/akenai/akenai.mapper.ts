import Decimal from 'decimal.js';
import { normalizeCurrency } from '../common/currency';
import { PaymentData, ServiceData } from '../connector.interface';
import { AkenaiInvoice, AkenaiLegacyRow, AkenaiPayment, AkenaiService } from './akenai.types';

const FALLBACK_CURRENCY = 'USD';

export const fromMinor = (minor: number): Decimal => new Decimal(minor).div(100);

function parseDate(raw: string | null | undefined): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function isLiveAkenaiService(s: AkenaiService): boolean {
  return s.status !== 'terminated' && !s.terminated_at;
}

/** Periods we don't model are pro-rated to the nearest one (6 months → monthly, 24 → yearly). */
export function akenaiPeriod(months: number, price: Decimal): { period: string; cost: Decimal } {
  if (months === 3) return { period: 'quarterly', cost: price };
  if (months > 0 && months % 12 === 0) return { period: 'yearly', cost: price.div(months / 12) };
  return { period: 'monthly', cost: months > 1 ? price.div(months) : price };
}

export function mapAkenaiService(
  s: AkenaiService,
  location?: { country: string; name: string },
): ServiceData {
  const { period, cost } = akenaiPeriod(s.period_months, fromMinor(s.renewal_minor));
  return {
    externalId: s.id,
    name: s.hostname || s.plan_name || s.id,
    type: 'vps',
    countryCode: location?.country?.toUpperCase() || undefined,
    cost,
    currency: normalizeCurrency(s.currency, FALLBACK_CURRENCY),
    period,
    nextBilling: parseDate(s.current_period_end),
    meta: {
      plan: s.plan_name,
      status: s.status,
      powerState: s.power_state,
      ip: s.ipv4?.[0]?.address ?? null,
      ipv6: s.ipv6 ?? [],
      specs: s.specs ?? null,
      autoRenew: s.auto_renew,
      location: location?.name ?? null,
      periodMonths: s.period_months,
      graceUntil: s.grace_until,
      suspendReason: s.suspend_reason,
      createdAt: s.created_at,
    },
  };
}

/** A settled top-up, net of refunds, as the USD credited to the balance. */
export function mapAkenaiPayment(p: AkenaiPayment): PaymentData | null {
  if (p.status !== 'succeeded' && p.status !== 'partially_refunded') return null;
  const amount = fromMinor(p.amount_usd_minor - (p.refunded_usd_minor ?? 0));
  const date = parseDate(p.completed_at) ?? parseDate(p.created_at);
  if (amount.lte(0) || !date) return null;
  return {
    externalId: `payment:${p.id}`,
    type: 'topup',
    amount,
    currency: FALLBACK_CURRENCY,
    date,
    description: `${p.charge_amount} ${p.charge_currency} via ${p.provider}`,
  };
}

/**
 * A balance charge. Credit notes are skipped: the ledger has no negative amounts, and the
 * money they return shows up in the balance anyway.
 */
export function mapAkenaiInvoice(i: AkenaiInvoice): PaymentData | null {
  if (i.kind !== 'charge') return null;
  const date = parseDate(i.paid_at);
  if (!date || i.total_minor <= 0) return null;
  const serviceIds = new Set(i.lines.map((l) => l.service_id).filter(Boolean));
  const [serviceId] = serviceIds;
  return {
    externalId: `invoice:${i.id}`,
    type: 'charge',
    amount: fromMinor(i.total_minor),
    currency: normalizeCurrency(i.currency, FALLBACK_CURRENCY),
    date,
    description: [i.number, i.lines[0]?.description].filter(Boolean).join(': '),
    serviceExternalId: serviceIds.size === 1 ? (serviceId as string) : undefined,
  };
}

/**
 * Pre-migration BILLmanager row: credited top-ups and collected charges. Refunds and BM credits
 * are skipped like credit notes; the uncollected part of a charge was never paid.
 */
export function mapAkenaiLegacyRow(r: AkenaiLegacyRow): PaymentData | null {
  const date = parseDate(r.occurred_at);
  if (!date) return null;
  const base = {
    externalId: `legacy:${r.id}`,
    currency: normalizeCurrency(r.currency, FALLBACK_CURRENCY),
    date,
    description: r.description || r.reference,
  };
  if (r.kind === 'payment' && r.status === 'credited') {
    const amount = new Decimal(r.amount);
    return amount.gt(0) ? { ...base, type: 'topup', amount } : null;
  }
  if (r.kind === 'charge') {
    const amount = new Decimal(r.amount).minus(r.unpaid || 0);
    if (amount.lte(0)) return null;
    return { ...base, type: 'charge', amount, serviceExternalId: r.service_id ?? undefined };
  }
  return null;
}
