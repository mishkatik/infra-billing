import axios, { type AxiosInstance } from 'axios';
import type { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import { mapGigahostAccount, mapGigahostInvoice, mapGigahostServices } from './gigahost.mapper';
import {
  GigahostBilling,
  GigahostServer,
  gigahostBillingSchema,
  gigahostServerPageSchema,
} from './gigahost.types';

const BASE_URL = 'https://api.gigahost.no/api/v0';
const MAX_PAGES = 100;

/**
 * Gigahost REST API (https://gigahost.no/en/api-dokumentasjon), `Authorization: Bearer` with a
 * personal API key (`flux_live_…`) that has read access to servers and billing. `/billing` holds
 * the account credit, the orders (prices) and the invoices; `/servers` the server list.
 */
export class GigahostConnector implements Connector {
  private readonly http: AxiosInstance;
  private billingRequest?: Promise<GigahostBilling>;

  constructor(token: string) {
    this.http = createHttp({
      baseURL: BASE_URL,
      timeout: REQUEST_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}` },
      // The JSON API never legitimately redirects; refuse rather than re-send the token elsewhere.
      maxRedirects: 0,
    });
  }

  kind(): string {
    return 'gigahost';
  }

  private async get<T extends z.ZodTypeAny>(
    path: string,
    schema: T,
    signal: AbortSignal,
    params?: Record<string, number>,
  ): Promise<z.infer<T>> {
    let data: unknown;
    try {
      ({ data } = await this.http.get(path, { signal, params }));
    } catch (e) {
      // Never rethrow the AxiosError: its config carries the API key.
      const err = axios.isAxiosError(e) ? e : null;
      const body = err?.response?.data as { meta?: { message?: string } } | undefined;
      const status = err?.response?.status;
      const reason = body?.meta?.message || err?.code || 'request failed';
      throw new Error(`Gigahost: ${path}: ${status ? `HTTP ${status}: ` : ''}${reason}`);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error(`Gigahost: invalid ${path} response`);
    return parsed.data;
  }

  /** One request per sync serves the balance, the prices and the payments. */
  private billing(signal: AbortSignal): Promise<GigahostBilling> {
    this.billingRequest ??= this.get('/billing', gigahostBillingSchema, signal).then((r) => r.data);
    return this.billingRequest;
  }

  private async servers(signal: AbortSignal): Promise<GigahostServer[]> {
    const servers: GigahostServer[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.get('/servers', gigahostServerPageSchema, signal, { page });
      servers.push(...res.data);
      if (page >= (res.meta.total_pages ?? 1)) return servers;
    }
    throw new Error('Gigahost: server pagination limit exceeded');
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    return mapGigahostAccount(await this.billing(signal));
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const [servers, billing] = await Promise.all([this.servers(signal), this.billing(signal)]);
    return mapGigahostServices(servers, billing);
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const { invoices } = await this.billing(signal);
    return invoices.map(mapGigahostInvoice).filter((p): p is PaymentData => p !== null);
  }
}
