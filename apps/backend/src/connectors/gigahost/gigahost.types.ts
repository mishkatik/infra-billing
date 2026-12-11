import { z } from 'zod';

// Only the fields the connector reads (https://gigahost.no/en/api-dokumentasjon). The API sends
// most numbers as strings; zod drops everything else (hardware, activity log, card details).

const id = z.union([z.string(), z.number()]).transform(String);
const num = z.union([z.string(), z.number()]).nullish();

export const gigahostServerSchema = z.object({
  srv_id: id,
  srv_name: z.string().nullish(),
  srv_label: z.string().nullish(),
  srv_type: z.string().nullish(),
  srv_primary_ip: z.string().nullish(),
  srv_suspended: z.boolean().nullish(),
  datacenter: z
    .object({
      dc_name: z.string().nullish(),
      region_name: z.string().nullish(),
      region_country: z.string().nullish(),
    })
    .nullish(),
  order: z
    .object({
      order_id: id,
      order_billing_date: num,
      product_name: z.string().nullish(),
    })
    .nullish(),
});

export const gigahostServerPageSchema = z.object({
  meta: z.object({ total_pages: z.coerce.number().optional() }),
  data: z.array(gigahostServerSchema),
});

export const gigahostOrderSchema = z.object({
  order_id: id,
  order_billing_type: z.string().nullish(),
  order_billing_date: num,
  order_billing_cycle: num,
  order_status: z.string().nullish(),
  order_total: num,
  order_currency: z.string().nullish(),
  products: z
    .array(
      z.object({
        srv_id: id.nullish(),
        op_type: z.string().nullish(),
        product_name: z.string().nullish(),
        product_alt_name: z.string().nullish(),
      }),
    )
    .nullish(),
});

export const gigahostInvoiceSchema = z.object({
  inv_id: id,
  inv_number: num,
  inv_date: num,
  inv_bookdate: num,
  inv_total_vat: num,
  inv_currency: z.string().nullish(),
  inv_paid: num,
  inv_topup: num,
  inv_credit: num,
  inv_credited: num,
  // Unpaid invoices only; lines that aren't a server carry a null srv_id.
  services: z.array(z.object({ srv_id: id.nullish() })).nullish(),
});

export const gigahostHourlySchema = z.object({
  srv_id: id.nullish(),
  rate_hourly: num,
  monthly_cap: num,
  currency: z.string().nullish(),
});

export const gigahostBillingSchema = z.object({
  data: z.object({
    invoices: z.array(gigahostInvoiceSchema),
    orders: z.array(gigahostOrderSchema),
    billing: z.object({ payment_type: z.string().nullish() }).nullish(),
    credit: z.array(z.object({ credit_currency: z.string(), credit_amount: num })).nullish(),
    hourly: z.array(gigahostHourlySchema).nullish(),
  }),
});

export type GigahostServer = z.infer<typeof gigahostServerSchema>;
export type GigahostOrder = z.infer<typeof gigahostOrderSchema>;
export type GigahostInvoice = z.infer<typeof gigahostInvoiceSchema>;
export type GigahostHourly = z.infer<typeof gigahostHourlySchema>;
export type GigahostBilling = z.infer<typeof gigahostBillingSchema>['data'];
