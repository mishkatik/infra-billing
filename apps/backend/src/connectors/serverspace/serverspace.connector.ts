import axios, { type AxiosInstance } from 'axios';
import Decimal from 'decimal.js';
import type { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import {
  dailyCosts,
  mapServerspaceDays,
  mapServerspaceResources,
  mapServerspaceServer,
  mapServerspaceVmwareServer,
} from './serverspace.mapper';
import {
  SERVERSPACE_BASE_URLS,
  ServerspaceCredentials,
  serverspaceDaysSchema,
  serverspaceProjectSchema,
  serverspaceResourcesSchema,
  serverspaceServersSchema,
  serverspaceServicesSchema,
  serverspaceVmwareLocationsSchema,
  serverspaceVmwareServersSchema,
} from './serverspace.types';

const HOUR_MS = 60 * 60 * 1000;
// The consumption endpoints reject periods longer than 366 days.
const HISTORY_DAYS = 365;

/**
 * The newest day that is over in every partner time zone from UTC-12 up (periods are dates in the
 * partner's zone, and today's charges are still being added).
 */
function lastFullDay(now: Date): string {
  return new Date(now.getTime() - 36 * HOUR_MS).toISOString().slice(0, 10);
}

/**
 * Serverspace Public API (https://docs.serverspace.io), `X-API-KEY` header, one key per project.
 * `baseUrl` picks the regional site; the project reports its own currency. Servers carry no
 * price, so a service costs what it was charged for the last full day.
 */
export class ServerspaceConnector implements Connector {
  private readonly http: AxiosInstance;
  private projectRequest?: Promise<z.infer<typeof serverspaceProjectSchema>['project']>;

  constructor(creds: ServerspaceCredentials) {
    const baseUrl = (creds.baseUrl ?? SERVERSPACE_BASE_URLS[0]).replace(/\/+$/, '');
    // Hard allowlist: anything else would send the API key to a foreign host.
    if (!SERVERSPACE_BASE_URLS.includes(baseUrl)) {
      throw new Error(`Serverspace: baseUrl must be one of ${SERVERSPACE_BASE_URLS.join(', ')}`);
    }
    this.http = createHttp({
      baseURL: `${baseUrl}/api/v1`,
      timeout: REQUEST_TIMEOUT_MS,
      headers: { 'X-API-KEY': creds.token },
      maxRedirects: 0,
    });
  }

  kind(): string {
    return 'serverspace';
  }

  private async get<T extends z.ZodTypeAny>(
    path: string,
    schema: T,
    signal: AbortSignal,
    params?: Record<string, string>,
  ): Promise<z.infer<T>> {
    let data: unknown;
    try {
      ({ data } = await this.http.get(path, { signal, params }));
    } catch (e) {
      // Never rethrow the AxiosError: its config carries the API key.
      const err = axios.isAxiosError(e) ? e : null;
      const status = err?.response?.status;
      throw new Error(
        `Serverspace: ${path}: ${status ? `HTTP ${status}` : (err?.code ?? 'request failed')}`,
      );
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new Error(`Serverspace: invalid ${path} response`);
    return parsed.data;
  }

  private project(signal: AbortSignal) {
    this.projectRequest ??= this.get('/project', serverspaceProjectSchema, signal).then(
      (r) => r.project,
    );
    return this.projectRequest;
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { balance, currency } = await this.project(signal);
    return { balance: new Decimal(String(balance)), currency };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const day = lastFullDay(new Date());
    const [{ currency }, enabled, usage] = await Promise.all([
      this.project(signal),
      this.get('/project/services', serverspaceServicesSchema, signal),
      this.get('/project/consumption/resources', serverspaceResourcesSchema, signal, {
        from: day,
        to: day,
      }),
    ]);
    const has = (name: string) => enabled.services.some((s) => s.service === name);
    const [vstack, vmware] = await Promise.all([
      has('vstack') ? this.get('/servers', serverspaceServersSchema, signal) : { servers: [] },
      has('vmware')
        ? this.get('/vmware/servers', serverspaceVmwareServersSchema, signal)
        : { servers: [] },
    ]);
    const costs = dailyCosts(usage.consumption.resources);
    const titles = await this.vmwareLocationTitles(vmware.servers.length > 0, signal);
    return [
      ...vstack.servers.map((s) => mapServerspaceServer(s, costs, currency)),
      ...vmware.servers.map((s) => mapServerspaceVmwareServer(s, costs, currency, titles)),
      ...mapServerspaceResources(costs, currency),
    ];
  }

  /** Only the country depends on it, so a failure leaves the servers without one. */
  private async vmwareLocationTitles(needed: boolean, signal: AbortSignal) {
    const titles = new Map<number, string | null | undefined>();
    if (!needed) return titles;
    try {
      const { locations } = await this.get(
        '/vmware/locations',
        serverspaceVmwareLocationsSchema,
        signal,
      );
      for (const l of locations) titles.set(l.id, l.tech_title);
    } catch {
      // optional
    }
    return titles;
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const now = new Date();
    const to = lastFullDay(now);
    const from = new Date(now.getTime() - HISTORY_DAYS * 24 * HOUR_MS).toISOString().slice(0, 10);
    const { consumption } = await this.get(
      '/project/consumption/daily',
      serverspaceDaysSchema,
      signal,
      { from, to },
    );
    return mapServerspaceDays(consumption.days, consumption.currency);
  }
}
