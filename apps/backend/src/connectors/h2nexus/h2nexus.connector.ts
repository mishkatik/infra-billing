import axios, { type AxiosInstance } from 'axios';
import { z } from 'zod';
import { normalizeCurrency } from '../common/currency';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import {
  H2_CURRENCY,
  isLiveH2Service,
  mapH2Charge,
  mapH2Payment,
  mapH2Service,
} from './h2nexus.mapper';
import { type H2Error, h2Charge, h2Me, h2Payment, h2Service } from './h2nexus.types';

const BASE_URL = 'https://api.h2.nexus';
const PAGE_SIZE = 200; // API maximum
const MAX_PAGES = 100; // safety cap so a broken offset contract can't loop forever

// H2NEXUS API v1: no npm SDK, so a thin axios client with `Authorization: Bearer h2k_…`.
// A key with the `read` scope is enough. Keys work only from the addresses listed in them.
export class H2NexusConnector implements Connector {
  private readonly http: AxiosInstance;

  constructor(key: string) {
    this.http = createHttp({
      baseURL: BASE_URL,
      timeout: REQUEST_TIMEOUT_MS,
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${key.trim()}`, Accept: 'application/json' },
    });
  }

  kind(): string {
    return 'h2nexus';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const me = await this.get('/me', h2Me, signal);
    return { balance: me.balance, currency: normalizeCurrency(me.currency, H2_CURRENCY) };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const services = await this.list('/services', h2Service, signal);
    return services.filter(isLiveH2Service).map(mapH2Service);
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const [payments, charges] = await Promise.all([
      this.list('/billing/payments', h2Payment, signal, { status: 'paid' }),
      this.list('/billing/charges', h2Charge, signal),
    ]);
    return [...payments.map(mapH2Payment), ...charges.map(mapH2Charge)].filter(
      (p): p is PaymentData => p !== null,
    );
  }

  private async get<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    params?: Record<string, string | number>,
  ): Promise<T> {
    let body: unknown;
    try {
      ({ data: body } = await this.http.get(path, { params, signal }));
    } catch (e) {
      if (!axios.isAxiosError(e) || !e.response) throw e;
      const { code, error } = (e.response.data ?? {}) as H2Error;
      const hint =
        code === 'api_key_ip_denied'
          ? '; add the address of this server to the key or set a SOCKS proxy for the account'
          : '';
      throw new Error(
        `H2NEXUS: ${path}: ${error || `HTTP ${e.response.status}`}${code ? ` (${code})` : ''}${hint}`,
      );
    }
    const result = schema.safeParse(body);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(
        `H2NEXUS: unexpected ${path} response (${issue?.path.join('.') || 'body'}: ${issue?.message})`,
      );
    }
    return result.data;
  }

  /** Walk offset pages until a short one; dedupe by id in case rows shift meanwhile. */
  private async list<T extends { id: number }>(
    path: string,
    item: z.ZodType<T>,
    signal: AbortSignal,
    params: Record<string, string> = {},
  ): Promise<T[]> {
    const schema = z.array(item);
    const byId = new Map<number, T>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await this.get(path, schema, signal, {
        ...params,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      for (const row of rows) byId.set(row.id, row);
      if (rows.length < PAGE_SIZE) return [...byId.values()];
    }
    // A partial list would mark the missing services inactive.
    throw new Error(`H2NEXUS: ${path}: too many pages`);
  }
}
