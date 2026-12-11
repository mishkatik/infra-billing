import Decimal from 'decimal.js';

export interface UsageRow {
  resourceId: string;
  /** Billing day, YYYY-MM-DD. */
  day: string;
  amount: Decimal.Value;
}

/**
 * Daily cost of each resource of a usage-billed cloud: its average billed day over the last
 * `days` before `to`. A resource's first day is skipped when it falls inside the window and
 * later days exist: it was created that day and ran only part of it.
 */
export function averageDailyCost(rows: UsageRow[], to: Date, days = 30): Map<string, Decimal> {
  const since = new Date(to.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map<string, Map<string, Decimal>>();
  for (const row of rows) {
    if (!row.resourceId || row.day < since) continue;
    const perDay = byDay.get(row.resourceId) ?? new Map<string, Decimal>();
    perDay.set(row.day, (perDay.get(row.day) ?? new Decimal(0)).plus(row.amount));
    byDay.set(row.resourceId, perDay);
  }
  return new Map(
    [...byDay].map(([id, perDay]) => {
      const billed = [...perDay].sort(([a], [b]) => a.localeCompare(b));
      if (billed.length > 1 && billed[0][0] !== since) billed.shift();
      const total = billed.reduce((sum, [, amount]) => sum.plus(amount), new Decimal(0));
      return [id, total.div(billed.length)];
    }),
  );
}
