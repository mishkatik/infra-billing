import axios from 'axios';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector } from '../connector.interface';
import { mapDomain, mapPaidInvoice, mapService } from './ultahost.mapper';
import { domain, invoice, pagination, profile, service } from './ultahost.types';

export class UltaHostConnector implements Connector {
  private readonly http;
  private account?: Account;

  constructor(key: string) {
    this.http = createHttp({
      baseURL: 'https://bill.ultahost.com/client-api/v1',
      headers: { 'x-api-key': key },
      timeout: REQUEST_TIMEOUT_MS,
      maxRedirects: 0,
    });
  }

  kind() {
    return 'ultahost';
  }

  private async get<T>(
    action: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    params: Record<string, string | number> = {},
  ) {
    let body: unknown;
    try {
      ({ data: body } = await this.http.get('', { params: { action, ...params }, signal }));
    } catch (e) {
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      throw new Error(`UltaHost: ${action}: ${status ? `HTTP ${status}` : 'request failed'}`);
    }
    const result = schema.safeParse(body);
    if (!result.success) throw new Error(`UltaHost: invalid ${action} response`);
    return result.data;
  }

  private async list<T extends { id: string }>(
    action: string,
    item: z.ZodType<T>,
    status: string,
    signal: AbortSignal,
  ) {
    const schema = z.object({ status: z.literal(200), data: z.array(item), meta: pagination });
    const rows: T[] = [];
    const seen = new Set<string>();
    let offset = 0;
    for (;;) {
      const page = await this.get(action, schema, signal, { limit: 100, offset, status });
      const { current_offset, has_more, next_offset } = page.meta;
      if (
        current_offset !== offset ||
        (has_more && (!page.data.length || next_offset !== offset + page.data.length))
      ) {
        throw new Error(`UltaHost: invalid pagination for ${action}`);
      }
      for (const row of page.data) {
        if (seen.has(row.id)) throw new Error(`UltaHost: duplicate record in ${action}`);
        seen.add(row.id);
        rows.push(row);
      }
      if (!has_more) {
        if (rows.length !== page.meta.total_records)
          throw new Error(`UltaHost: incomplete ${action} response`);
        return rows;
      }
      if (next_offset === null) throw new Error(`UltaHost: missing offset for ${action}`);
      offset = next_offset;
    }
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { data } = await this.get(
      'get_profile',
      z.object({ status: z.literal(200), data: profile }),
      signal,
    );
    this.account = { balance: data.credit, currency: data.currency_code };
    return this.account;
  }

  async fetchServices(signal: AbortSignal) {
    const services = await this.list('get_services', service, 'Active', signal);
    const domains = await this.list('get_domains', domain, 'Active', signal);
    return [
      ...services.filter((s) => s.status === 'Active').map(mapService),
      ...domains.filter((d) => d.status === 'Active').map(mapDomain),
    ];
  }

  async fetchPayments(signal: AbortSignal) {
    const { currency } = this.account ?? (await this.fetchAccount(signal));
    const invoices = await this.list('get_invoices', invoice, 'Paid', signal);
    return invoices
      .filter((i) => i.status === 'Paid' && i.total.gt(0))
      .map((i) => mapPaidInvoice(i, currency));
  }
}
