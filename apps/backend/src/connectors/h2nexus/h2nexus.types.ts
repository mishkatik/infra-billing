import Decimal from 'decimal.js';
import { z } from 'zod';

// H2NEXUS API v1 (https://api.h2.nexus/openapi.json). Only the fields we use. Enums stay plain
// strings: the API may add new values at any time.

/** US dollars as a string with four decimals; negative for refunds. */
const money = z
  .string()
  .regex(/^-?\d+(?:\.\d+)?$/)
  .transform((v) => new Decimal(v));
const id = z.number().int().nonnegative();

export const h2Me = z.object({
  balance: money,
  currency: z.string().optional(),
});

export const h2Service = z.object({
  id,
  kind: z.string(), // vds | dedicated
  name: z.string(),
  hostname: z.string().nullish(),
  plan: z.string().nullish(),
  status: z.string(), // active | suspended | ordered | processing | failed | deleted
  suspend_reason: z.string().nullish(),
  created_on: z.string().nullish(),
  expires_at: z.string().nullish(), // null until the server is opened
  auto_renew: z.boolean().nullish(),
  period_unit: z.string(), // month | day
  period_months: z.number().int().nullish(),
  cost: money, // renewal price for one period
  location: z.string().nullish(),
  location_country: z.string().nullish(), // ISO 3166-1 alpha-2, empty when not set
  ipv4: z.string().nullish(),
  extra_ips: z.array(z.string()).nullish(),
  os: z.string().nullish(),
  vcpu: z.number().nullish(),
  ram_mib: z.number().nullish(),
  disk_gib: z.number().nullish(),
});
export type H2Service = z.infer<typeof h2Service>;

export const h2Payment = z.object({
  id,
  number: z.string().nullish(),
  status: z.string(), // new | pending | paid | cancelled | fraud | other
  amount: money, // what was paid, with the commission
  paid_at: z.string().nullish(),
  method: z.string().nullish(),
});
export type H2Payment = z.infer<typeof h2Payment>;

export const h2Charge = z.object({
  id,
  charged_on: z.string(), // YYYY-MM-DD, or empty
  amount: money, // negative for refunds
  operation: z.string().nullish(),
  description: z.string().nullish(),
  service_id: id, // 0 when the charge is not for a service
});
export type H2Charge = z.infer<typeof h2Charge>;

export interface H2Error {
  code?: string;
  error?: string;
}
