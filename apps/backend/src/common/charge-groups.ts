import Decimal from 'decimal.js';
import { Payment } from '@generated/prisma/client';
import { CHARGE_GROUP_MIN, PaymentChargeGroup, Payment as PaymentDto } from '@infra/shared';
import { mapPayment } from './mappers';

const groupKey = (p: Payment) =>
  [p.accountUuid, p.serviceUuid, p.paymentDate.toISOString().slice(0, 7), p.currency].join('|');

/**
 * Fold the charges of one service in one UTC month into a single row once there are
 * CHARGE_GROUP_MIN of them (daily billing). Rows must be sorted newest first; a group takes the
 * place of its newest charge, everything else keeps its order.
 */
export function collapseCharges(rows: Payment[]): (PaymentDto | PaymentChargeGroup)[] {
  const counts = new Map<string, number>();
  for (const p of rows) {
    if (p.type === 'charge') counts.set(groupKey(p), (counts.get(groupKey(p)) ?? 0) + 1);
  }
  const groups = new Map<string, PaymentChargeGroup>();
  const sums = new Map<string, Decimal>();
  const out: (PaymentDto | PaymentChargeGroup)[] = [];
  for (const p of rows) {
    const key = groupKey(p);
    if (p.type !== 'charge' || counts.get(key)! < CHARGE_GROUP_MIN) {
      out.push(mapPayment(p));
      continue;
    }
    let group = groups.get(key);
    if (!group) {
      group = {
        month: key.split('|')[2],
        providerUuid: p.providerUuid,
        accountUuid: p.accountUuid,
        serviceUuid: p.serviceUuid,
        currency: p.currency,
        count: 0,
        amount: '0',
        items: [],
      };
      groups.set(key, group);
      out.push(group);
    }
    group.count++;
    sums.set(
      key,
      (sums.get(key) ?? new Decimal(0)).plus((p.amountOverride ?? p.amount).toString()),
    );
    group.items.push(mapPayment(p));
  }
  for (const [key, g] of groups) g.amount = sums.get(key)!.toFixed(2);
  return out;
}
