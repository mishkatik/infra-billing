import { z } from 'zod';

export const ruvdsBalanceSchema = z.object({
  amount: z.number(),
  currency: z.literal(1),
});

const ruvdsServerSchema = z.object({
  virtual_server_id: z.number().int().positive(),
  user_comment: z.string().nullish().catch(undefined),
  paid_till: z.iso.datetime({ offset: true }).nullish().catch(undefined),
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
