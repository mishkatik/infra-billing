import axios from 'axios';
import Decimal from 'decimal.js';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import { mapRuvdsPayments, mapRuvdsServer } from './ruvds.mapper';
import {
  type RuvdsCost,
  type RuvdsPayment,
  type RuvdsServer,
  ruvdsBalanceSchema,
  ruvdsCostSchema,
  ruvdsPaymentPageSchema,
  ruvdsServerPageSchema,
} from './ruvds.types';

export class RuvdsConnector implements Connector {
  private readonly http;

  constructor(token: string) {
    this.http = createHttp({
      baseURL: 'https://api.ruvds.com',
      timeout: REQUEST_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}` },
      maxRedirects: 0,
    });
    this.http.interceptors.response.use(undefined, (error: unknown) => {
      if (axios.isAxiosError(error)) {
        // Axios config includes the token, and sync errors are persisted.
        throw new Error(
          error.response ? `RUVDS: HTTP ${error.response.status}` : 'RUVDS: request failed',
        );
      }
      throw error;
    });
  }

  kind(): string {
    return 'ruvds';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { data } = await this.http.get<unknown>('/v2/balance', {
      signal,
      params: { type: 'default', currency_id: 1 },
    });
    const result = ruvdsBalanceSchema.safeParse(data);
    if (!result.success) throw new Error('RUVDS: invalid balance response');
    return { balance: new Decimal(result.data.amount), currency: 'RUB' };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const servers: RuvdsServer[] = [];
    let page: number | null = 1;
    while (page !== null) {
      const { data }: { data: unknown } = await this.http.get('/v2/servers', {
        signal,
        params: { page, get_paid_till: true },
      });
      const result = ruvdsServerPageSchema.safeParse(data);
      if (!result.success) throw new Error('RUVDS: invalid server list');
      servers.push(...result.data.servers.filter((s) => s.status !== 'deleted'));
      const nextPage: number | null = result.data.pagination.next_page;
      if (nextPage !== null && nextPage !== page + 1) {
        throw new Error('RUVDS: invalid server pagination');
      }
      page = nextPage;
    }
    return Promise.all(
      servers.map(async (s) => mapRuvdsServer(s, await this.fetchCost(s, signal))),
    );
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const rows: RuvdsPayment[] = [];
    let page: number | null = 1;
    while (page !== null) {
      const { data }: { data: unknown } = await this.http.get('/v2/payments', {
        signal,
        params: { type: 'default', page, per_page: 100 },
      });
      const result = ruvdsPaymentPageSchema.safeParse(data);
      if (!result.success) throw new Error('RUVDS: invalid payment list');
      rows.push(...result.data.payments);
      const nextPage: number | null = result.data.pagination.next_page;
      if (nextPage !== null && nextPage !== page + 1) {
        throw new Error('RUVDS: invalid payment pagination');
      }
      page = nextPage;
    }
    return mapRuvdsPayments(rows);
  }

  /** Price lives in a per-server endpoint; best-effort, a failure leaves the service unpriced. */
  private async fetchCost(server: RuvdsServer, signal: AbortSignal): Promise<RuvdsCost | null> {
    try {
      const { data } = await this.http.get<unknown>(
        `/v2/servers/${server.virtual_server_id}/cost`,
        { signal },
      );
      const result = ruvdsCostSchema.safeParse(data);
      return result.success ? result.data : null;
    } catch {
      if (signal.aborted) throw signal.reason;
      return null;
    }
  }
}
