import Decimal from 'decimal.js';
import { Account, PaymentData, ServiceData } from '../connector.interface';
import { GigahostBilling, GigahostInvoice, GigahostOrder, GigahostServer } from './gigahost.types';

/** Gigahost is a Norwegian company: NOK is its base billing currency. */
const FALLBACK_CURRENCY = 'NOK';

const HOURS_PER_MONTH = 730;

// Live accounts name the country in `region_country` (in Norwegian) and the city in
// `region_name`; the docs example has the country in `region_name`.
const COUNTRY_CODES: Record<string, string> = { Norge: 'NO', Norway: 'NO' };

interface Price {
  cost: Decimal;
  currency: string;
  period: string;
}

function decimal(value: string | number | null | undefined): Decimal | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  return new Decimal(String(value));
}

/** Order dates come as `DD.MM.YYYY` (the docs also show Unix seconds, which invoices use). */
function parseDate(value: string | number | null | undefined): Date | null {
  const raw = String(value ?? '').trim();
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  if (dmy) return new Date(`${dmy[3]}-${dmy[2]}-${dmy[1]}T00:00:00Z`);
  const seconds = Number(raw);
  return seconds > 0 ? new Date(seconds * 1000) : null;
}

/** A cycle is a number of months; lengths without a matching period are pro-rated to a month. */
function recurringPrice(order: GigahostOrder): Price | undefined {
  const total = decimal(order.order_total);
  const months = Number(order.order_billing_cycle);
  if (!total || order.order_billing_type !== 'recurring' || !(months >= 1)) return undefined;
  const currency = order.order_currency || FALLBACK_CURRENCY;
  if (months === 3) return { cost: total, currency, period: 'quarterly' };
  if (months === 12) return { cost: total, currency, period: 'yearly' };
  return { cost: total.div(months), currency, period: 'monthly' };
}

/** Pay-as-you-go lines of one server (the server itself, extra IPs): a full month, capped. */
function hourlyPrice(serverId: string, billing: GigahostBilling): Price | undefined {
  const lines = (billing.hourly ?? []).filter((h) => h.srv_id === serverId);
  if (lines.length === 0) return undefined;
  let cost = new Decimal(0);
  for (const line of lines) {
    const month = (decimal(line.rate_hourly) ?? new Decimal(0)).mul(HOURS_PER_MONTH);
    const cap = decimal(line.monthly_cap);
    cost = cost.plus(cap?.gt(0) ? Decimal.min(month, cap) : month);
  }
  return { cost, currency: lines[0].currency || FALLBACK_CURRENCY, period: 'monthly' };
}

/** Distinct servers billed on one order. */
function orderServerIds(order: GigahostOrder): string[] {
  const ids = (order.products ?? []).map((p) => p.srv_id).filter((v) => v && v !== '0');
  return [...new Set(ids as string[])];
}

function mapServer(
  server: GigahostServer,
  order: GigahostOrder | undefined,
  billing: GigahostBilling,
): ServiceData {
  let price = hourlyPrice(server.srv_id, billing);
  if (!price && order) {
    // One order total can cover several servers: split it evenly between them.
    const recurring = recurringPrice(order);
    const share = Math.max(orderServerIds(order).length, 1);
    price = recurring && { ...recurring, cost: recurring.cost.div(share) };
  }
  return {
    externalId: server.srv_id,
    name: server.srv_name || server.srv_label || server.srv_primary_ip || `gh-${server.srv_id}`,
    type: server.srv_type === 'dedicated' ? 'dedicated' : 'vps',
    countryCode:
      COUNTRY_CODES[server.datacenter?.region_country ?? server.datacenter?.region_name ?? ''],
    cost: price?.cost,
    currency: price?.currency,
    period: price?.period,
    // `/billing` moves the order date a period ahead as soon as the next invoice is issued, still
    // unpaid; the server's own order keeps the date that invoice is due.
    nextBilling: parseDate(server.order?.order_billing_date || order?.order_billing_date),
    meta: {
      ip: server.srv_primary_ip,
      suspended: server.srv_suspended,
      datacenter: server.datacenter?.dc_name,
      product: server.order?.product_name,
      orderId: server.order?.order_id,
    },
  };
}

/** Active recurring orders without a server: web hosting, domains and other subscriptions. */
function mapOtherOrder(order: GigahostOrder): ServiceData | null {
  const price = recurringPrice(order);
  if (!price || price.cost.lte(0)) return null;
  const product = order.products?.[0];
  return {
    externalId: `order:${order.order_id}`,
    name: product?.product_alt_name || product?.product_name || `order-${order.order_id}`,
    type: 'other',
    cost: price.cost,
    currency: price.currency,
    period: price.period,
    nextBilling: parseDate(order.order_billing_date),
    meta: { orderId: order.order_id, productType: product?.op_type },
  };
}

export function mapGigahostServices(
  servers: GigahostServer[],
  billing: GigahostBilling,
): ServiceData[] {
  const orders = new Map(billing.orders.map((o) => [o.order_id, o]));
  const services = servers.map((s) => mapServer(s, orders.get(s.order?.order_id ?? ''), billing));
  const others = billing.orders
    .filter((o) => o.order_status === 'active' && orderServerIds(o).length === 0)
    .map(mapOtherOrder)
    .filter((s): s is ServiceData => s !== null);
  return [...services, ...others];
}

/**
 * Prepaid account credit is the balance. An account that pays by card or bank transfer and holds
 * no credit has no balance at all.
 */
function paysFromCredit(billing: GigahostBilling): boolean {
  return (billing.credit ?? []).length > 0 || billing.billing?.payment_type === 'credit';
}

export function mapGigahostAccount(billing: GigahostBilling): Account {
  const credit = billing.credit ?? [];
  const currency =
    credit[0]?.credit_currency ||
    billing.orders.find((o) => o.order_currency)?.order_currency ||
    FALLBACK_CURRENCY;
  if (!paysFromCredit(billing)) {
    return { balance: null, currency };
  }
  const balance = credit
    .filter((c) => c.credit_currency === currency)
    .reduce((sum, c) => sum.plus(decimal(c.credit_amount) ?? 0), new Decimal(0));
  return { balance, currency };
}

/**
 * Paid invoices. On an account that pays from credit a credit top-up is a `topup` and any other
 * paid invoice a `charge`, so the money isn't counted twice; on an account paying by card or bank
 * transfer every paid invoice is money paid to the hoster, a `topup`.
 */
export function mapGigahostPayments(billing: GigahostBilling): PaymentData[] {
  const fromCredit = paysFromCredit(billing);
  return billing.invoices
    .map((inv) => mapInvoice(inv, fromCredit))
    .filter((p): p is PaymentData => p !== null);
}

function mapInvoice(inv: GigahostInvoice, fromCredit: boolean): PaymentData | null {
  if (Number(inv.inv_paid) !== 1 || Number(inv.inv_credit) === 1) return null;
  if (Number(inv.inv_credited) === 1) return null;
  const amount = decimal(inv.inv_total_vat);
  const date = parseDate(inv.inv_bookdate) ?? parseDate(inv.inv_date);
  if (!amount || amount.lte(0) || !date) return null;
  const servers = (inv.services ?? []).flatMap((s) => (s.srv_id ? [s.srv_id] : []));
  return {
    externalId: `invoice:${inv.inv_id}`,
    type: fromCredit && Number(inv.inv_topup) !== 1 ? 'charge' : 'topup',
    amount,
    currency: inv.inv_currency || FALLBACK_CURRENCY,
    date,
    description: `Invoice ${inv.inv_number ?? inv.inv_id}`,
    serviceExternalId: servers.length === 1 ? servers[0] : undefined,
  };
}
