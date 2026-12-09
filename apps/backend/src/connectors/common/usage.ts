import Decimal from 'decimal.js';

export interface UsageRow {
  resourceId: string;
  /** Billing day, YYYY-MM-DD. */
  day: string;
  amount: Decimal.Value;
}

/**
 * Daily cost of each resource of a usage-billed cloud: its average billed day over the last
 * `days` before `to`. Days a resource ran only part of (created, deleted) pull the average down
 * slightly.
 */
export function averageDailyCost(rows: UsageRow[], to: Date, days = 30): Map<string, Decimal> {
  const since = new Date(to.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const sums = new Map<string, { amount: Decimal; days: Set<string> }>();
  for (const row of rows) {
    if (!row.resourceId || row.day < since) continue;
    const sum = sums.get(row.resourceId) ?? { amount: new Decimal(0), days: new Set<string>() };
    sum.amount = sum.amount.plus(row.amount);
    sum.days.add(row.day);
    sums.set(row.resourceId, sum);
  }
  return new Map([...sums].map(([id, { amount, days }]) => [id, amount.div(days.size)]));
}
