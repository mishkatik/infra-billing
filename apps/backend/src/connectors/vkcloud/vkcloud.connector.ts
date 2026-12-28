import { createHash } from 'node:crypto';
import axios from 'axios';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import { averageDailyCost } from '../common/usage';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';
import { nextMarker } from '../hostvds/hostvds.mapper';

export const vkCloudCredentialsSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  /** OpenStack project ID (Keystone scope). */
  projectId: z.string().trim().min(1),
  /** Billing project PID (mcs…); defaults to the Keystone project name. */
  pid: z.string().trim().min(1).optional(),
});

type VkCloudCredentials = z.infer<typeof vkCloudCredentialsSchema>;

const KEYSTONE_URL = 'https://infra.mail.ru/infra/identity/v3/auth/tokens';
const BILLING_URL = 'https://msk.cloud.vk.ru/billing/public/v1/projects';
const REPORT_DAYS = 30;
// A resource billed within the last two days still exists; older ones are gone.
const ALIVE_DAYS = 2;
const PAGE_SIZE = 300;
// Moscow. The catalog also lists "kz" (VK Cloud Kazakhstan, billed separately): its Nova answers
// 500 for a Moscow project, and the billing API above covers Moscow only.
const REGION = 'RegionOne';

const tokenSchema = z.object({
  token: z.object({
    project: z.object({ id: z.string(), name: z.string() }).loose().optional(),
    catalog: z
      .array(
        z
          .object({
            type: z.string(),
            endpoints: z.array(
              z
                .object({ interface: z.string(), region: z.string().optional(), url: z.string() })
                .loose(),
            ),
          })
          .loose(),
      )
      .default([]),
  }),
});

// VK Cloud returns tiny amounts in scientific notation (e.g. "1.0871886E-7").
const amount = z.string().regex(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/);

const reportSchema = z.object({
  items: z.array(
    z
      .object({
        usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        service_code: z.string().nullish(),
        service_name: z.string().nullish(),
        resource_id: z.string().nullish(),
        resource_type: z.string().nullish(),
        resource_subtype: z.string().nullish(),
        money: amount,
        bonus: amount,
      })
      .loose(),
  ),
});

type ReportItem = z.infer<typeof reportSchema>['items'][number];

const serverSchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    status: z.string().optional(),
    flavor: z.object({ id: z.string().optional(), original_name: z.string().optional() }).loose(),
    'OS-EXT-AZ:availability_zone': z.string().optional(),
    'os-extended-volumes:volumes_attached': z.array(z.object({ id: z.string() }).loose()).nullish(),
    addresses: z
      .record(
        z.string(),
        z.array(z.object({ addr: z.string(), 'OS-EXT-IPS:type': z.string().optional() }).loose()),
      )
      .nullish(),
  })
  .loose();

const serversPageSchema = z.object({
  servers: z.array(serverSchema),
  servers_links: z
    .array(z.object({ rel: z.string().optional(), href: z.string().optional() }))
    .optional(),
});

const floatingIpsSchema = z.object({
  floatingips: z.array(
    z.object({ id: z.string(), floating_ip_address: z.string().nullish() }).loose(),
  ),
});

const portsSchema = z.object({
  ports: z.array(z.object({ id: z.string(), device_id: z.string().nullish() }).loose()),
});

type Server = z.infer<typeof serverSchema>;
type Session = {
  headers: { 'X-Auth-Token': string };
  pid: string;
  compute: string[];
  network: string[];
};

export class VkCloudConnector implements Connector {
  private readonly http = createHttp({ timeout: REQUEST_TIMEOUT_MS, maxRedirects: 0 });
  private readonly credentials: VkCloudCredentials;
  private session?: Promise<Session>;
  private report?: Promise<ReportItem[]>;
  readonly paymentReconciliationWindow: { from: Date; to: Date };

  constructor(credentials: unknown) {
    const parsed = vkCloudCredentialsSchema.safeParse(credentials);
    if (!parsed.success) throw new Error('VK Cloud: incomplete credentials');
    this.credentials = parsed.data;

    // Whole UTC days only: today's usage is still being metered.
    const to = new Date();
    to.setUTCHours(0, 0, 0, 0);
    const from = new Date(to);
    from.setUTCDate(from.getUTCDate() - REPORT_DAYS);
    this.paymentReconciliationWindow = { from, to };

    this.http.interceptors.response.use(undefined, (e) => {
      // The AxiosError config carries the password or the token, and sync errors reach logs and
      // the DB: keep only the status and the path.
      if (axios.isAxiosError(e)) {
        if (e.response?.status === 401) {
          throw new Error(
            'VK Cloud: invalid login, password or project ID (API access must be enabled)',
          );
        }
        const status = e.response?.status;
        throw new Error(
          `VK Cloud: ${status ? `HTTP ${status}` : e.message} ${pathOf(e.config?.url)}`,
        );
      }
      throw e;
    });
  }

  kind(): string {
    return 'vkcloud';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { headers, pid } = await this.auth(signal);
    const { data } = await this.http.get(
      `${BILLING_URL}/${encodeURIComponent(pid)}/balances/amount`,
      {
        headers,
        signal,
      },
    );
    // Only the personal account is money; the bonus account is promo credit.
    const parsed = z.object({ base: z.number() }).safeParse(data);
    if (!parsed.success) throw new Error('VK Cloud: invalid balance response');
    return { balance: new Decimal(parsed.data.base), currency: 'RUB' };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const session = await this.auth(signal);
    const report = await this.loadReport(signal);
    // A resource's price is what it costs, whichever account paid: bonus-funded projects
    // would otherwise show every service as free.
    const cost = averageDailyCost(
      report.flatMap((row) =>
        row.resource_id
          ? [
              {
                resourceId: row.resource_id,
                day: row.usage_day,
                amount: new Decimal(row.money).plus(row.bonus),
              },
            ]
          : [],
      ),
      this.paymentReconciliationWindow.to,
      REPORT_DAYS,
    );

    const servers = (
      await Promise.all(session.compute.map((url) => this.servers(url, session.headers, signal)))
    ).flat();
    // Disks and public IPs are billed apart but live with their VM: their cost goes to it.
    const owner = new Map<string, string>();
    for (const server of servers) {
      for (const volume of server['os-extended-volumes:volumes_attached'] ?? []) {
        owner.set(volume.id, server.id);
      }
      for (const ip of floatingIps(server)) owner.set(ip, server.id);
    }
    const serverIds = new Set(servers.map((s) => s.id));
    for (const url of session.network) {
      const base = `${url.replace(/\/v2\.0\/?$/, '')}/v2.0`;
      const { data } = await this.http.get(`${base}/floatingips`, {
        headers: session.headers,
        signal,
      });
      const parsed = floatingIpsSchema.safeParse(data);
      if (!parsed.success) throw new Error('VK Cloud: invalid floating IP list');
      for (const ip of parsed.data.floatingips) {
        const vm = ip.floating_ip_address && owner.get(ip.floating_ip_address);
        if (vm) owner.set(ip.id, vm);
      }
      // A VM plugged straight into the external network is billed per port ("Public IP",
      // external_port), not per floating IP.
      const { data: portData } = await this.http.get(`${base}/ports`, {
        headers: session.headers,
        signal,
      });
      const ports = portsSchema.safeParse(portData);
      if (!ports.success) throw new Error('VK Cloud: invalid port list');
      for (const port of ports.data.ports) {
        if (port.device_id && serverIds.has(port.device_id)) owner.set(port.id, port.device_id);
      }
    }

    const vmCost = new Map(servers.map((s) => [s.id, cost.get(s.id) ?? new Decimal(0)]));
    for (const [resourceId, amount] of cost) {
      const vm = owner.get(resourceId);
      if (vm && vm !== resourceId) vmCost.set(vm, vmCost.get(vm)!.plus(amount));
    }
    const services = servers.map((server) =>
      resource(
        server.id,
        server.name || server.id,
        'vps',
        vmCost.get(server.id),
        serverMeta(server),
      ),
    );

    // Everything else still billed (detached disks, buckets, Kubernetes, databases…).
    const known = new Set([...vmCost.keys(), ...owner.keys()]);
    const aliveSince = new Date(
      this.paymentReconciliationWindow.to.getTime() - ALIVE_DAYS * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const others = new Map<string, ReportItem>();
    for (const row of report) {
      if (row.resource_id && !known.has(row.resource_id) && row.usage_day >= aliveSince) {
        others.set(row.resource_id, row);
      }
    }
    for (const [id, row] of others) {
      const name = [row.service_name, row.resource_subtype].filter(Boolean).join(' ') || id;
      services.push(
        resource(id, `${name} · ${id.slice(0, 8)}`, serviceType(row), cost.get(id), {
          service: row.service_name,
          resourceType: row.resource_type,
          subtype: row.resource_subtype,
        }),
      );
    }
    return services;
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const totals = new Map<string, PaymentData>();
    for (const row of await this.loadReport(signal)) {
      // Charges are real money only; bonus spending never left the personal account.
      // Sum before rounding to kopecks: single metering rows can cost less than a kopeck.
      const service = row.service_name || row.service_code || 'VK Cloud';
      const key = JSON.stringify([row.usage_day, service]);
      const payment = totals.get(key);
      if (payment) {
        payment.amount = payment.amount.plus(row.money);
      } else {
        totals.set(key, {
          externalId: `vkcloud:charge:${createHash('sha256').update(key).digest('hex')}`,
          type: 'charge',
          amount: new Decimal(row.money),
          currency: 'RUB',
          date: new Date(`${row.usage_day}T00:00:00Z`),
          description: service,
        });
      }
    }
    return [...totals.values()].filter((payment) => !payment.amount.toDecimalPlaces(2).isZero());
  }

  private auth(signal: AbortSignal): Promise<Session> {
    this.session ??= this.signIn(signal).catch((error) => {
      this.session = undefined;
      throw error;
    });
    return this.session;
  }

  private async signIn(signal: AbortSignal): Promise<Session> {
    const { username, password, projectId } = this.credentials;
    // Service users (svc-…) live in the dedicated `service-users` domain; regular project users
    // (email) live in `users`.
    const domain = username.startsWith('svc-') ? 'service-users' : 'users';
    const { headers, data } = await this.http.post(
      KEYSTONE_URL,
      {
        auth: {
          identity: {
            methods: ['password'],
            password: { user: { domain: { name: domain }, name: username, password } },
          },
          scope: { project: { id: projectId } },
        },
      },
      { signal },
    );
    const token = headers['x-subject-token'];
    const parsed = tokenSchema.safeParse(data);
    if (typeof token !== 'string' || !token || !parsed.success) {
      throw new Error('VK Cloud: missing Keystone token');
    }
    const pid = this.credentials.pid ?? parsed.data.token.project?.name;
    if (!pid) throw new Error('VK Cloud: project PID is unknown, set it in the account');
    const endpoints = (type: string) => [
      ...new Set(
        parsed.data.token.catalog
          .filter((entry) => entry.type === type)
          .flatMap((entry) => entry.endpoints)
          .filter((endpoint) => endpoint.interface === 'public' && endpoint.region === REGION)
          .map((endpoint) => endpoint.url.replace(/\/+$/, '')),
      ),
    ];
    const compute = endpoints('compute');
    if (!compute.length) throw new Error('VK Cloud: no compute endpoint in the Keystone catalog');
    return { headers: { 'X-Auth-Token': token }, pid, compute, network: endpoints('network') };
  }

  private loadReport(signal: AbortSignal): Promise<ReportItem[]> {
    this.report ??= this.fetchReport(signal).catch((error) => {
      this.report = undefined;
      throw error;
    });
    return this.report;
  }

  private async fetchReport(signal: AbortSignal): Promise<ReportItem[]> {
    const { headers, pid } = await this.auth(signal);
    const { from, to } = this.paymentReconciliationWindow;
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const { data } = await this.http.get(
      `${BILLING_URL}/${encodeURIComponent(pid)}/reports/lite-granular`,
      {
        headers,
        // date_to is inclusive; the window ends before today.
        params: {
          date_from: day(from),
          date_to: day(new Date(to.getTime() - 86_400_000)),
          timezone: 'UTC',
        },
        signal,
      },
    );
    const parsed = reportSchema.safeParse(data);
    if (!parsed.success) throw new Error('VK Cloud: invalid usage report');
    return parsed.data.items;
  }

  private async servers(url: string, headers: object, signal: AbortSignal): Promise<Server[]> {
    const servers: Server[] = [];
    let marker: string | undefined;
    do {
      const { data } = await this.http.get(`${url}/servers/detail`, {
        headers,
        params: marker ? { limit: PAGE_SIZE, marker } : { limit: PAGE_SIZE },
        signal,
      });
      const parsed = serversPageSchema.safeParse(data);
      if (!parsed.success) throw new Error('VK Cloud: invalid server list');
      servers.push(...parsed.data.servers);
      const next = nextMarker(parsed.data.servers_links);
      marker = next && next !== marker ? next : undefined;
    } while (marker);
    return servers;
  }
}

function floatingIps(server: Server): string[] {
  return Object.values(server.addresses ?? {})
    .flat()
    .filter((a) => a['OS-EXT-IPS:type'] === 'floating')
    .map((a) => a.addr);
}

function serverMeta(server: Server): Record<string, unknown> {
  return {
    status: server.status,
    zone: server['OS-EXT-AZ:availability_zone'],
    flavor: server.flavor.original_name ?? server.flavor.id,
    ips: Object.values(server.addresses ?? {})
      .flat()
      .map((a) => a.addr),
  };
}

function serviceType(row: ReportItem): string {
  if (row.service_code?.startsWith('s3')) return 'storage';
  if (row.resource_type === 'compute') return 'vps';
  return 'other';
}

function resource(
  externalId: string,
  name: string,
  type: string,
  cost: Decimal | undefined,
  meta: Record<string, unknown>,
): ServiceData {
  // Billed hourly from the prepaid balance, like Selectel: a daily price keeps the service out of
  // upcoming charges and puts the account under balance runway.
  return {
    externalId,
    name,
    type,
    countryCode: 'RU',
    cost: (cost ?? new Decimal(0)).toDecimalPlaces(2),
    currency: 'RUB',
    period: 'daily',
    nextBilling: null,
    meta,
  };
}

function pathOf(url: string | undefined): string {
  try {
    return url ? new URL(url).pathname : '';
  } catch {
    return '';
  }
}
