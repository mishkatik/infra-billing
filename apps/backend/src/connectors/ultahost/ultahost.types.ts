import Decimal from 'decimal.js';
import { z } from 'zod';

const money = z
  .union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)])
  .transform((v) => new Decimal(v));
const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
export const profile = z.object({
  credit: money,
  currency_code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
});
export const service = z.object({
  id,
  product_name: z.string().nullish(),
  domain: z.string().nullish(),
  amount: money,
  billingcycle: z.string(),
  nextduedate: z.string().nullish(),
  status: z.string(),
});
export const domain = z.object({
  id,
  domain: z.string().nullish(),
  recurringamount: money,
  registrationperiod: z.coerce.number().int().positive(),
  nextduedate: z.string().nullish(),
  status: z.string(),
});
export const invoice = z.object({
  id,
  invoicenum: z.string().nullish(),
  date: z.iso.date(),
  total: money,
  status: z.string(),
});
export const pagination = z.object({
  total_records: z.number().int().nonnegative(),
  current_offset: z.number().int().nonnegative(),
  has_more: z.boolean(),
  next_offset: z.number().int().nonnegative().nullable(),
});
