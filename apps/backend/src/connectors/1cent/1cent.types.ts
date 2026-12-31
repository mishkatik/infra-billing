import Decimal from 'decimal.js';
import { z } from 'zod';

// 1Cent.host client API (https://bill.1cent.host/api/docs). The docs name the endpoints but not the
// response fields, so money, dates and ids are checked strictly, while a surprise in a field that is
// only informative never fails the sync.

/** Roubles as a decimal string; ledger amounts carry a sign: "+200.00", "-470.00". */
const money = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/)
  .transform((v) => new Decimal(v));
const info = z.string().nullish().catch(null);

export const oneCentAccount = z.object({ balance: money });

export const oneCentService = z.object({
  id: z.string().min(1),
  name: info,
  productType: info, // VPS | DEDICATED
  status: info, // ACTIVE | SUSPENDED | …
  tariff: z.object({ name: info }).nullish().catch(null),
  datacenter: z.object({ code: info, name: info }).nullish().catch(null),
  osImage: info,
  ipv4: info,
  autoRenew: z.boolean().nullish().catch(null),
  periodMonths: z.number().int().positive().nullish(), // 1 | 3 | 6 | 12
  renewalPrice: money.nullish(), // for the whole term, with the personal discount
  expiresAt: z.string().nullish(),
  nextCharge: z.object({ amount: money.nullish(), at: z.string().nullish() }).nullish(), // auto-renew only
});
export type OneCentService = z.infer<typeof oneCentService>;

export const oneCentTransaction = z.object({
  id: z.string().min(1),
  type: z.string(), // DEPOSIT | CHARGE | CREDIT
  signedAmount: money,
  description: z.string().nullish(),
  serviceId: z.string().nullish(),
  createdAt: z.string(),
});
export type OneCentTransaction = z.infer<typeof oneCentTransaction>;

export interface OneCentError {
  message?: string | string[]; // a list when several fields are wrong
}
