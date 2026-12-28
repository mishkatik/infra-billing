import Decimal from 'decimal.js';
import { z } from 'zod';

// Senko Digital API v1 (https://api.senko.digital). Only the fields we use. Enums stay plain
// strings: the API may add new values at any time.

const id = z.number().int().nonnegative();

/** Decimal string with an ISO 4217 code; the balance is negative when money is owed. */
const money = z.object({
  amount: z
    .string()
    .regex(/^-?\d+(?:\.\d+)?$/)
    .transform((v) => new Decimal(v)),
  currency: z.string(),
});

export const senkoBalance = z.object({ balance: money });

/** Shared shape of the service lists; fields a product does not have are absent. */
export const senkoService = z.object({
  id,
  name: z.string().nullish(), // absent for DNS hosting
  plan: z.string(),
  price: money,
  paid_until: z.string().nullable(), // YYYY-MM-DD
  auto_renew: z.boolean(),
  // unknown | ordered | active | suspended[_admin|_abuse] | deleted | processing | deleting
  status: z.string(),
  deletes_on: z.string().nullish(),
  ipv4: z.string().nullish(), // virtual servers
  ip: z.string().nullish(), // dedicated and game servers
  location: z.object({ city: z.string().nullable(), country: z.string().nullable() }).nullish(),
  os: z.object({ name: z.string() }).nullish(),
  game: z.string().nullish(),
});
export type SenkoService = z.infer<typeof senkoService>;

export const senkoPayment = z.object({
  id,
  number: z.string(),
  created_on: z.string(),
  amount: money,
  status: z.string(), // pending | processing | paid | credited | refunded | cancelled | unknown
  type: z.string(), // payment | partner_payout
  method: z.object({ name: z.string() }).nullish(),
});
export type SenkoPayment = z.infer<typeof senkoPayment>;

export const senkoExpense = z.object({
  id,
  name: z.string(),
  service_id: id.nullable(),
  type: z.string().nullable(), // virtual_server | domain | ip | …
  charged_on: z.string(),
  amount: money, // tax included
});
export type SenkoExpense = z.infer<typeof senkoExpense>;

export interface SenkoError {
  error?: { code?: string; message?: string; details?: { client_ip?: string } };
}
