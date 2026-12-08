import axios from 'axios';
import Decimal from 'decimal.js';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, ServiceData } from '../connector.interface';
import { mapRuvdsServer } from './ruvds.mapper';
import { ruvdsBalanceSchema, ruvdsServerPageSchema } from './ruvds.types';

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
    const services: ServiceData[] = [];
    let page: number | null = 1;
    while (page !== null) {
      const { data }: { data: unknown } = await this.http.get('/v2/servers', {
        signal,
        params: { page, get_paid_till: true },
      });
      const result = ruvdsServerPageSchema.safeParse(data);
      if (!result.success) throw new Error('RUVDS: invalid server list');
      services.push(...result.data.servers.map(mapRuvdsServer));
      const nextPage: number | null = result.data.pagination.next_page;
      if (nextPage !== null && nextPage !== page + 1) {
        throw new Error('RUVDS: invalid server pagination');
      }
      page = nextPage;
    }
    return services;
  }
}
