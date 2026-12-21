import type Decimal from 'decimal.js';
import { z } from 'zod';
import type { PaymentData, ServiceData } from '../connector.interface';
import type { domain, invoice, service } from './ultahost.types';

function billing(cycle: string, cost: Decimal) {
  switch (cycle.toLowerCase()) {
    case 'monthly':
      return { period: 'monthly', cost };
    case 'quarterly':
      return { period: 'quarterly', cost };
    case 'semi-annually':
      return { period: 'monthly', cost: cost.div(6) };
    case 'annually':
      return { period: 'yearly', cost };
    case 'biennially':
      return { period: 'yearly', cost: cost.div(2) };
    case 'triennially':
      return { period: 'yearly', cost: cost.div(3) };
    case 'free account':
    case 'one time':
      return { period: 'onetime', cost };
    default:
      return {};
  }
}

function dueDate(value?: string | null) {
  return value && !value.startsWith('0000') && z.iso.date().safeParse(value).success
    ? new Date(value)
    : null;
}

export function mapService(s: z.infer<typeof service>): ServiceData {
  return {
    externalId: `service:${s.id}`,
    name: s.domain || s.product_name || `Service #${s.id}`,
    type: /\b(vps|vds)\b/i.test(s.product_name ?? '') ? 'vps' : 'hosting',
    ...billing(s.billingcycle, s.amount),
    nextBilling: dueDate(s.nextduedate),
    meta: { product: s.product_name ?? null, billingCycle: s.billingcycle },
  };
}

export function mapDomain(d: z.infer<typeof domain>): ServiceData {
  return {
    externalId: `domain:${d.id}`,
    name: d.domain || `Domain #${d.id}`,
    type: 'domain',
    period: 'yearly',
    cost: d.recurringamount.div(d.registrationperiod),
    nextBilling: dueDate(d.nextduedate),
    meta: { registrationYears: d.registrationperiod },
  };
}

export function mapPaidInvoice(i: z.infer<typeof invoice>, currency: string): PaymentData {
  return {
    externalId: `invoice:${i.id}`,
    description: `Invoice #${i.invoicenum || i.id}`,
    amount: i.total,
    type: 'topup',
    currency,
    date: new Date(i.date),
  };
}
