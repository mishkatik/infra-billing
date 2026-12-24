import type Decimal from 'decimal.js';
import type { PaymentData, ServiceData } from '../connector.interface';
import type { H2Charge, H2Payment, H2Service } from './h2nexus.types';

/** Every amount in the API is in US dollars. */
export const H2_CURRENCY = 'USD';

function parseDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Deleted servers are gone; `ordered` ones were never paid for, so they cost nothing yet. */
export function isLiveH2Service(s: H2Service): boolean {
  return s.status !== 'deleted' && s.status !== 'ordered' && s.suspend_reason !== 'deleting';
}

/** Periods we don't model are pro-rated to the nearest one (6 months → monthly, 24 → yearly). */
export function h2Period(
  unit: string,
  months: number | null | undefined,
  cost: Decimal,
): { period?: string; cost: Decimal } {
  if (unit === 'day') return { period: 'daily', cost };
  if (unit !== 'month') return { cost };
  const n = months ?? 1;
  if (n === 3) return { period: 'quarterly', cost };
  if (n > 0 && n % 12 === 0) return { period: 'yearly', cost: cost.div(n / 12) };
  return { period: 'monthly', cost: n > 1 ? cost.div(n) : cost };
}

export function mapH2Service(s: H2Service): ServiceData {
  return {
    externalId: String(s.id),
    name: s.name || s.hostname || s.plan || `#${s.id}`,
    type: s.kind === 'dedicated' ? 'dedicated' : 'vps',
    countryCode: s.location_country?.toUpperCase() || undefined,
    ...h2Period(s.period_unit, s.period_months, s.cost),
    currency: H2_CURRENCY,
    nextBilling: parseDate(s.expires_at),
    meta: {
      plan: s.plan || null,
      status: s.status,
      suspendReason: s.suspend_reason || null,
      hostname: s.hostname || null,
      ip: s.ipv4 || null,
      extraIps: s.extra_ips ?? [],
      os: s.os || null,
      specs: { vcpu: s.vcpu ?? null, ramMib: s.ram_mib ?? null, diskGib: s.disk_gib ?? null },
      location: s.location || null,
      autoRenew: s.auto_renew ?? null,
      periodMonths: s.period_months ?? null,
      createdOn: s.created_on || null,
    },
  };
}

/**
 * A paid top-up, as the full invoice amount. `credited` is smaller by the payment commission, but
 * that commission is also a charge of its own, so only the full amount agrees with the balance.
 */
export function mapH2Payment(p: H2Payment): PaymentData | null {
  const date = parseDate(p.paid_at);
  if (p.status !== 'paid' || !date || p.amount.lte(0)) return null;
  return {
    externalId: `payment:${p.id}`,
    type: 'topup',
    amount: p.amount,
    currency: H2_CURRENCY,
    date,
    description: [p.number, p.method].filter(Boolean).join(': ') || undefined,
  };
}

/** A balance charge. Refunds are skipped: they return to the balance and show up there. */
export function mapH2Charge(c: H2Charge): PaymentData | null {
  const date = parseDate(c.charged_on);
  if (!date || c.amount.lte(0)) return null;
  return {
    externalId: `charge:${c.id}`,
    type: 'charge',
    amount: c.amount,
    currency: H2_CURRENCY,
    date,
    // Descriptions come with line breaks inside: "… (1.2.3.4, host)\n, Month".
    description:
      c.description?.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim() || c.operation || undefined,
    serviceExternalId: c.service_id ? String(c.service_id) : undefined,
  };
}
