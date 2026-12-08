import { z } from 'zod';

export const ruvdsBalanceSchema = z.object({
  amount: z.number(),
  currency: z.literal(1),
});

const ruvdsServerSchema = z.object({
  virtual_server_id: z.number().int().positive(),
  user_comment: z.string().nullish().catch(undefined),
  // Documented as UTC without an example, so a value without an offset is accepted too.
  paid_till: z.iso.datetime({ offset: true, local: true }).nullish().catch(undefined),
  status: z.string().optional().catch(undefined),
  datacenter: z.number().int().nullish().catch(undefined),
  cpu: z.number().optional().catch(undefined),
  ram: z.number().optional().catch(undefined),
  drive: z.number().optional().catch(undefined),
});

export type RuvdsServer = z.infer<typeof ruvdsServerSchema>;

export const ruvdsServerPageSchema = z.object({
  servers: z.array(ruvdsServerSchema),
  pagination: z.object({ next_page: z.number().int().positive().nullable() }),
});

/** `payment_period`: 1 trial, 2 month, 3 quarter, 4 half-year, 5 year, 0 not set. */
export const ruvdsCostSchema = z.object({
  cost_rub: z.number(),
  payment_period: z.number().int(),
});

export type RuvdsCost = z.infer<typeof ruvdsCostSchema>;

export const ruvdsPaymentPageSchema = z.object({
  payments: z.array(
    z.object({
      dt: z.iso.datetime({ offset: true, local: true }),
      /** 1 = incoming funds, 2 = charge. */
      direction: z.union([z.literal(1), z.literal(2)]),
      amount: z.number(),
      /** 1 RUB, 3 USD, 4 EUR. */
      currency: z.number().int(),
      type: z.string(),
      pay_source: z.string().nullish(),
    }),
  ),
  pagination: z.object({ next_page: z.number().int().positive().nullable() }),
});

export type RuvdsPayment = z.infer<typeof ruvdsPaymentPageSchema>['payments'][number];
