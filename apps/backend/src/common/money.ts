import dayjs from 'dayjs';
import Decimal from 'decimal.js';
import { Period } from '@infra/shared';

const HOURS_PER_MONTH = 730;
const DAYS_PER_MONTH = new Decimal(HOURS_PER_MONTH).div(24); // ≈30.42, consistent with hourly
const WEEKS_PER_MONTH = new Decimal(HOURS_PER_MONTH).div(24 * 7); // ≈4.345, consistent with daily/hourly

/** Money field from a provider API where absent/null means zero. */
export function toDecimal(value: Decimal.Value | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

/**
 * daily/hourly = metered auto-debit from a prepaid balance: the provider drains the account
 * continuously, so there is no dated charge to prepare for or to miss. Such services stay out of
 * the upcoming/overdue lists and their provider is watched via balance runway instead.
 * weekly is a dated charge (not metered), like monthly/quarterly/yearly.
 */
export function isMeteredPeriod(period: Period): boolean {
  return period === 'daily' || period === 'hourly';
}

/**
 * Normalize a per-period cost to a monthly cost (same currency, no FX).
 * onetime → 0 (capital expense, excluded from recurring totals).
 */
export function monthlyCost(cost: Decimal.Value, period: Period): Decimal {
  const c = new Decimal(cost);
  switch (period) {
    case 'monthly':
      return c;
    case 'yearly':
      return c.div(12);
    case 'quarterly':
      return c.div(3);
    case 'weekly':
      return c.mul(WEEKS_PER_MONTH);
    case 'daily':
      return c.mul(DAYS_PER_MONTH);
    case 'hourly':
      return c.mul(HOURS_PER_MONTH);
    case 'onetime':
      return new Decimal(0);
    default:
      return new Decimal(0);
  }
}

/**
 * Forecast stepping increment for a billing period.
 * Returns null for `onetime` (no recurrence).
 */
export function periodStep(period: string): { n: number; u: dayjs.ManipulateType } | null {
  switch (period) {
    case 'monthly':
    case 'hourly':
      return { n: 1, u: 'month' };
    case 'quarterly':
      return { n: 3, u: 'month' };
    case 'weekly':
      return { n: 1, u: 'week' };
    case 'daily':
      return { n: 1, u: 'day' };
    case 'yearly':
      return { n: 1, u: 'year' };
    case 'onetime':
      return null;
    default:
      return { n: 1, u: 'month' };
  }
}
