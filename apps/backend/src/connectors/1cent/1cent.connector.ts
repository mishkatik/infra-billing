import axios, { type AxiosInstance } from 'axios';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import {
  isLiveOneCentService,
  mapOneCentService,
  mapOneCentTransaction,
  ONE_CENT_CURRENCY,
} from './1cent.mapper';
import {
  type OneCentError,
  type OneCentTransaction,
  oneCentAccount,
  oneCentService,
  oneCentTransaction,
} from './1cent.types';

const BASE_URL = 'https://bill.1cent.host/api';
const PAGE_SIZE = 100; // API maximum
const MAX_PAGES = 100; // safety cap so a broken page contract can't loop forever

// 1Cent.host client API: no SDK, so a thin axios client with `Authorization: Bearer cx_…`.
// A read-only key is enough. The ledger is /account/transactions: /payments has no pagination.
export class OneCentConnector implements Connector {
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
    return '1cent';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { balance } = await this.get('/account', oneCentAccount, signal);
    return { balance, currency: ONE_CENT_CURRENCY };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const services = await this.get('/services', z.array(oneCentService), signal);
    return services.filter(isLiveOneCentService).map(mapOneCentService);
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const schema = z.object({ items: z.array(oneCentTransaction) });
    // Keyed by id: a new row shifts the pages, and the last row of a page comes again on the next.
    const byId = new Map<string, OneCentTransaction>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const params = { page, pageSize: PAGE_SIZE };
      const { items } = await this.get('/account/transactions', schema, signal, params);
      for (const t of items) byId.set(t.id, t);
      if (items.length < PAGE_SIZE) {
        return [...byId.values()]
          .map(mapOneCentTransaction)
          .filter((p): p is PaymentData => p !== null);
      }
    }
    throw new Error('1Cent.host: /account/transactions: too many pages');
  }

  private async get<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    signal: AbortSignal,
    params?: Record<string, number>,
  ): Promise<z.output<S>> {
    let body: unknown;
    try {
      ({ data: body } = await this.http.get(path, { params, signal }));
    } catch (e) {
      if (!axios.isAxiosError(e) || !e.response) throw e;
      const { status, headers, data } = e.response;
      // The hoster keeps a browser check in front of the whole site, the API included. Only the
      // hoster can let a server through it, so name the reason instead of a bare HTTP 403.
      if (headers['ant-mitigated'] === 'challenge') {
        throw new Error(
          `1Cent.host: ${path}: the browser check in front of the site stopped the request, it never reached the API. Ask 1Cent.host support to allow API requests from this server (request id ${headers['ant-ray']}).`,
        );
      }
      const { message } = (data ?? {}) as OneCentError;
      const reason = Array.isArray(message) ? message.join('; ') : message;
      throw new Error(`1Cent.host: ${path}: ${reason || `HTTP ${status}`}`);
    }
    const result = schema.safeParse(body);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(
        `1Cent.host: unexpected ${path} response (${issue?.path.join('.') || 'body'}: ${issue?.message})`,
      );
    }
    return result.data;
  }
}
