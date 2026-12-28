import axios, { type AxiosInstance } from 'axios';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import {
  isLiveSenkoService,
  mapSenkoExpense,
  mapSenkoPayment,
  mapSenkoService,
} from './senko.mapper';
import {
  type SenkoError,
  senkoBalance,
  senkoExpense,
  senkoPayment,
  senkoService,
} from './senko.types';

const BASE_URL = 'https://api.senko.digital/v1';

const SERVICE_LISTS = [
  { path: '/vds', type: 'vps' },
  { path: '/dedicated', type: 'dedicated' },
  { path: '/game-servers', type: 'other' },
  { path: '/domains', type: 'domain' },
  { path: '/dns-hosting', type: 'other' },
];

// Senko Digital API v1: no SDK, so a thin axios client with `Authorization: Bearer snk_…`.
// Lists come whole, without pagination.
export class SenkoConnector implements Connector {
  private readonly http: AxiosInstance;

  constructor(token: string) {
    this.http = createHttp({
      baseURL: BASE_URL,
      timeout: REQUEST_TIMEOUT_MS,
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
    });
  }

  kind(): string {
    return 'senko';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    // The bonus credit is not real money, so only the main balance counts.
    const { balance } = await this.get('/payments/balance', senkoBalance, signal);
    return { balance: balance.amount, currency: balance.currency };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const lists = await Promise.all(
      SERVICE_LISTS.map(async ({ path, type }) =>
        (await this.list(path, senkoService, signal))
          .filter(isLiveSenkoService)
          .map((s) => mapSenkoService(s, type)),
      ),
    );
    return lists.flat();
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const [payments, expenses] = await Promise.all([
      this.list('/payments', senkoPayment, signal),
      this.list('/payments/expenses', senkoExpense, signal),
    ]);
    return [...payments.map(mapSenkoPayment), ...expenses.map(mapSenkoExpense)].filter(
      (p): p is PaymentData => p !== null,
    );
  }

  private async list<S extends z.ZodTypeAny>(
    path: string,
    item: S,
    signal: AbortSignal,
  ): Promise<z.output<S>[]> {
    return (await this.get(path, z.object({ items: z.array(item) }), signal, { items: [] })).items;
  }

  /** `whenDisabled` is returned when the API says the section is not available to the account. */
  private async get<S extends z.ZodTypeAny>(
    path: string,
    schema: S,
    signal: AbortSignal,
    whenDisabled?: z.output<S>,
  ): Promise<z.output<S>> {
    let body: unknown;
    try {
      ({ data: body } = await this.http.get(path, { signal }));
    } catch (e) {
      if (!axios.isAxiosError(e) || !e.response) throw e;
      const { code, message, details } = (e.response.data as SenkoError | undefined)?.error ?? {};
      if (whenDisabled && e.response.status === 404 && code === 'feature_disabled') {
        return whenDisabled;
      }
      const hint =
        code === 'api_token_ip_not_allowed' && details?.client_ip
          ? ` Request came from ${details.client_ip}.`
          : '';
      throw new Error(
        `Senko: ${path}: ${code ? `${code}: ` : ''}${message || `HTTP ${e.response.status}`}${hint}`,
      );
    }
    const result = schema.safeParse(body);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(
        `Senko: unexpected ${path} response (${issue?.path.join('.') || 'body'}: ${issue?.message})`,
      );
    }
    return result.data;
  }
}
