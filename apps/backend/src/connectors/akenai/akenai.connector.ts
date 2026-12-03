import { Logger } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { normalizeCurrency } from '../common/currency';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import {
  fromMinor,
  isLiveAkenaiService,
  mapAkenaiInvoice,
  mapAkenaiLegacyRow,
  mapAkenaiPayment,
  mapAkenaiService,
} from './akenai.mapper';
import {
  AkenaiBalance,
  AkenaiCatalog,
  AkenaiInvoice,
  AkenaiLegacyRow,
  AkenaiPage,
  AkenaiPayment,
  AkenaiProblem,
  AkenaiService,
} from './akenai.types';

const BASE_URL = 'https://my.akenai.host/v1';
const MAX_PAGES = 50; // safety cap so a broken offset contract can't loop forever

// Akenai API v1: no npm SDK, so a thin axios client with `Authorization: Bearer ak_…`.
// The token needs services:read + billing:read in a rule not limited to servers or locations
// (a limited rule never covers balance/payments/invoices).
export class AkenaiConnector implements Connector {
  private readonly http: AxiosInstance;
  private readonly logger = new Logger(AkenaiConnector.name);

  constructor(token: string) {
    this.http = createHttp({
      baseURL: BASE_URL,
      timeout: REQUEST_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    });
    // Errors are problem+json: surface `detail` and the code from `type` instead of a bare status.
    this.http.interceptors.response.use(undefined, (e) => {
      if (axios.isAxiosError(e) && e.response) {
        const body = e.response.data as AkenaiProblem | undefined;
        const text = body?.detail || body?.title || e.message;
        const code = body?.type?.split(':').pop();
        throw new Error(`Akenai: ${text}${code ? ` (${code})` : ''}`);
      }
      throw e;
    });
  }

  kind(): string {
    return 'akenai';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { data } = await this.http.get<AkenaiBalance>('/balance', { signal });
    if (typeof data?.balance_minor !== 'number') {
      throw new Error('Akenai: unexpected /balance response (no `balance_minor`)');
    }
    return {
      balance: fromMinor(data.balance_minor),
      currency: normalizeCurrency(data.currency, 'USD'),
    };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const [{ data }, locations] = await Promise.all([
      this.http.get<{ items: AkenaiService[] }>('/services', { signal }),
      this.fetchLocations(signal),
    ]);
    return (data?.items ?? [])
      .filter(isLiveAkenaiService)
      .map((s) => mapAkenaiService(s, locations.get(s.location_id)));
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const [payments, invoices, legacy] = await Promise.all([
      this.paginate<AkenaiPayment>('/payments', 100, signal),
      this.paginate<AkenaiInvoice>('/invoices', 200, signal),
      this.fetchLegacyHistory(signal),
    ]);
    return [
      ...payments.map(mapAkenaiPayment),
      ...invoices.map(mapAkenaiInvoice),
      ...legacy.map(mapAkenaiLegacyRow),
    ].filter((p): p is PaymentData => p !== null);
  }

  /**
   * Accounts moved from BILLmanager keep their earlier top-ups and charges only here.
   * Best-effort: the current ledger still imports if this history is unavailable.
   */
  private async fetchLegacyHistory(signal: AbortSignal): Promise<AkenaiLegacyRow[]> {
    try {
      return await this.paginate<AkenaiLegacyRow>('/balance/legacy-history', 200, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      this.logger.warn(`Akenai legacy history unavailable: ${String(e)}`);
      return [];
    }
  }

  /** Public catalog, only for the country of each location. Best-effort. */
  private async fetchLocations(
    signal: AbortSignal,
  ): Promise<Map<string, { country: string; name: string }>> {
    try {
      const { data } = await this.http.get<AkenaiCatalog>('/catalog', { signal });
      return new Map((data?.locations ?? []).map((l) => [l.id, l]));
    } catch (e) {
      if (signal.aborted) throw e;
      this.logger.warn(`Akenai catalog unavailable, countries left as stored: ${String(e)}`);
      return new Map();
    }
  }

  /** Walk offset pages until `next_offset` is null; dedupe by id in case rows shift meanwhile. */
  private async paginate<T extends { id: string }>(
    path: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<T[]> {
    const byId = new Map<string, T>();
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data } = await this.http.get<AkenaiPage<T>>(path, {
        params: { limit, offset },
        signal,
      });
      for (const row of data?.items ?? []) byId.set(row.id, row);
      if (data?.next_offset == null || !data.items?.length) break;
      offset = data.next_offset;
    }
    return [...byId.values()];
  }
}
