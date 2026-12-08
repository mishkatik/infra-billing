import Decimal from 'decimal.js';
import type { PaymentData, ServiceData } from '../connector.interface';
import type { RuvdsCost, RuvdsPayment, RuvdsServer } from './ruvds.types';

// Half-year has no period of its own, so it becomes a monthly-equivalent cost (as in HostBill).
// Trial and "not set" stay unpriced: a guessed period would skew the forecast.
function billing(cost: RuvdsCost | null): Pick<ServiceData, 'cost' | 'currency' | 'period'> {
  if (!cost) return {};
  const total = new Decimal(cost.cost_rub);
  switch (cost.payment_period) {
    case 2:
      return { cost: total, currency: 'RUB', period: 'monthly' };
    case 3:
      return { cost: total, currency: 'RUB', period: 'quarterly' };
    case 4:
      return { cost: total.div(6), currency: 'RUB', period: 'monthly' };
    case 5:
      return { cost: total, currency: 'RUB', period: 'yearly' };
    default:
      return {};
  }
}

const CURRENCIES: Record<number, string> = { 1: 'RUB', 3: 'USD', 4: 'EUR' };

// Dates are documented as UTC without an example, so a value without an offset is read as UTC.
function utc(value: string): Date {
  return new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
}

function paidTill(value: string | null | undefined): Date | null | undefined {
  return typeof value === 'string' ? utc(value) : value;
}

export function mapRuvdsServer(server: RuvdsServer, cost: RuvdsCost | null): ServiceData {
  return {
    externalId: String(server.virtual_server_id),
    name: server.user_comment?.trim() || `ruvds-${server.virtual_server_id}`,
    type: 'vps',
    ...billing(cost),
    nextBilling: paidTill(server.paid_till),
    meta: {
      status: server.status,
      datacenter: server.datacenter,
      cpu: server.cpu,
      ram: server.ram,
      disk: server.drive,
      paymentPeriod: cost?.payment_period,
    },
  };
}

/**
 * The ledger has no record ids, so the id is built from the row itself. Identical rows (two
 * servers charged the same amount in the same second) get an occurrence number, which stays
 * stable across syncs because the history only grows.
 */
export function mapRuvdsPayments(rows: RuvdsPayment[]): PaymentData[] {
  const seen = new Map<string, number>();
  const payments: PaymentData[] = [];
  for (const row of rows) {
    const currency = CURRENCIES[row.currency];
    if (row.type !== 'default' || !currency) continue;
    const type = row.direction === 1 ? 'topup' : 'charge';
    const date = utc(row.dt);
    const amount = new Decimal(row.amount).abs();
    const key = `${type}:${currency}:${date.toISOString()}:${amount.toFixed(2)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    payments.push({
      externalId: `${key}:${n}`,
      type,
      amount,
      currency,
      date,
      description: row.pay_source || undefined,
    });
  }
  return payments;
}
