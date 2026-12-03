// Akenai API v1 (https://my.akenai.host/v1, spec: /v1/openapi.json). Only consumed fields are
// typed. Money is integer minor units (USD cents); paged lists use `limit` + `offset`.

/** GET /v1/balance (billing:read). */
export interface AkenaiBalance {
  currency: string;
  balance_minor: number;
  available_minor: number;
  reserved_minor: number;
  credit_limit_minor: number;
}

/** GET /v1/services item (services:read). Terminated servers are included in the list. */
export interface AkenaiService {
  id: string;
  hostname: string;
  plan_name: string;
  status: string;
  power_state: string | null;
  currency: string;
  period_months: number;
  /** Renewal price per period: plan + recurring addons. */
  renewal_minor: number;
  auto_renew: boolean;
  location_id: string;
  current_period_end: string | null;
  grace_until: string | null;
  suspend_reason: string | null;
  terminated_at?: string | null;
  ipv4?: Array<{ address: string }>;
  ipv6?: string[];
  specs?: {
    cpu?: number | null;
    ram_mib?: number | null;
    disk_mib?: number | null;
  };
  created_at: string;
}

/** GET /v1/catalog (public): only locations are read, to map `location_id` to a country. */
export interface AkenaiCatalog {
  locations?: Array<{ id: string; code: string; name: string; country: string }>;
}

/** Offset-paged envelope of /v1/payments and /v1/invoices. */
export interface AkenaiPage<T> {
  items: T[];
  next_offset?: number | null;
}

/** GET /v1/payments item: a balance top-up. */
export interface AkenaiPayment {
  id: string;
  status: 'pending' | 'succeeded' | 'partially_refunded' | 'refunded' | 'failed' | 'expired';
  provider: string;
  /** Credited to the balance, USD cents. */
  amount_usd_minor: number;
  refunded_usd_minor: number;
  charge_amount: string;
  charge_currency: string;
  created_at: string;
  completed_at: string | null;
}

/** GET /v1/invoices item: one per charge to the balance (prepaid, always `paid`). */
export interface AkenaiInvoice {
  id: string;
  number: string;
  kind: 'charge' | 'credit_note';
  currency: string;
  total_minor: number;
  paid_at: string;
  lines: Array<{ description: string; amount_minor: number; service_id?: string | null }>;
}

/**
 * GET /v1/balance/legacy-history item: the BILLmanager history from before the move to the
 * current billing (May–November 2026). Amounts are USD decimal strings, up to four decimals.
 */
export interface AkenaiLegacyRow {
  id: string;
  /** `payment` (top-up), `refund`, `credit` (bonus / unused resources), `charge`. */
  kind: string;
  /** Payments only: `credited` or `refunded`. */
  status: string | null;
  occurred_at: string;
  amount: string;
  /** Part of a charge BILLmanager never collected. */
  unpaid: string;
  currency: string;
  method: string | null;
  reference: string;
  description: string;
  service_id: string | null;
}

/** RFC 9457 problem body; `type` is `urn:akenai:problem:<code>`. */
export interface AkenaiProblem {
  type?: string;
  title?: string;
  detail?: string;
}
