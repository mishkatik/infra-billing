import type { PaymentData, ServiceData } from '../connector.interface';
import type { SenkoExpense, SenkoPayment, SenkoService } from './senko.types';

function parseDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Deleted services are gone; `ordered` ones are not paid for yet. */
export function isLiveSenkoService(s: SenkoService): boolean {
  return !['deleted', 'deleting', 'ordered'].includes(s.status);
}

export function mapSenkoService(s: SenkoService, type: string): ServiceData {
  return {
    // Service ids are shared by all products: an expense refers to its service by the id alone.
    externalId: String(s.id),
    name: s.name || s.plan || `#${s.id}`,
    type,
    countryCode: s.location?.country?.toUpperCase() || undefined,
    cost: s.price.amount,
    currency: s.price.currency,
    // The API quotes prices per month whatever the renewal period is. The docs name no period for
    // domains and dedicated servers: domains are sold by the year, dedicated servers by the month.
    period: type === 'domain' ? 'yearly' : 'monthly',
    nextBilling: parseDate(s.paid_until),
    meta: {
      plan: s.plan,
      status: s.status,
      ip: s.ipv4 ?? s.ip ?? null,
      os: s.os?.name ?? null,
      game: s.game ?? null,
      location: s.location?.city ?? null,
      autoRenew: s.auto_renew,
      deletesOn: s.deletes_on ?? null,
    },
  };
}

/** A received top-up. Referral rewards (`partner_payout`) are not money the owner paid. */
export function mapSenkoPayment(p: SenkoPayment): PaymentData | null {
  const date = parseDate(p.created_on);
  const received = p.status === 'paid' || p.status === 'credited';
  if (p.type !== 'payment' || !received || !date || p.amount.amount.lte(0)) return null;
  return {
    externalId: `payment:${p.id}`,
    type: 'topup',
    amount: p.amount.amount,
    currency: p.amount.currency,
    date,
    description: [p.number, p.method?.name].filter(Boolean).join(': ') || undefined,
  };
}

/**
 * An extra address is a service of its own that no list returns; its charge names the server it
 * belongs to: "Add-on Public IPv4-address  - 1 pcs. (FI-1 #123)".
 */
function expenseServiceId(e: SenkoExpense): string | undefined {
  const parent = e.type === 'ip' ? /#(\d+)\)\s*$/.exec(e.name)?.[1] : undefined;
  return parent ?? (e.service_id == null ? undefined : String(e.service_id));
}

export function mapSenkoExpense(e: SenkoExpense): PaymentData | null {
  const date = parseDate(e.charged_on);
  if (!date || e.amount.amount.lte(0)) return null;
  return {
    externalId: `expense:${e.id}`,
    type: 'charge',
    amount: e.amount.amount,
    currency: e.amount.currency,
    date,
    // Names come with line breaks inside: "… (192.0.2.1, host)\n, Month".
    description: e.name.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim() || undefined,
    serviceExternalId: expenseServiceId(e),
  };
}
