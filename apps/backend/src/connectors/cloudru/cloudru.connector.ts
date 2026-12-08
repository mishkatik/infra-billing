import { createHash, createHmac } from 'node:crypto';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';

export const cloudRuCredentialsSchema = z.object({
  accountId: z.string().trim().min(1),
  token: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
  // Object Storage tenant: the API has no way to look it up, the console shows it.
  tenantId: z.string().trim().min(1).optional(),
});

type CloudRuCredentials = z.infer<typeof cloudRuCredentialsSchema>;

const CONSUMPTION_DAYS = 60;
const COST_DAYS = 30;
const PAGE_LIMIT = 100;
const S3_HOST = 's3.cloud.ru';
const S3_REGION = 'ru-central-1';

const pageSchema = z.object({
  consumptions: z.array(
    z.intersection(
      z.object({ id: z.string().optional(), encode_id: z.string().optional() }),
      z.discriminatedUnion('is_delete', [
        z.object({ is_delete: z.literal(true) }),
        z.object({
          is_delete: z.literal(false).optional(),
          usedate: z.iso.datetime({ offset: true }),
          servname: z.string().min(1),
          amount_nds: z.number(),
          resource_id: z.string().optional(),
        }),
      ]),
    ),
  ),
  next_page_token: z.string().optional(),
});

type Consumption = Extract<z.infer<typeof pageSchema>['consumptions'][number], { usedate: string }>;

const named = z.object({ id: z.string(), name: z.string().optional() }).loose();
const vmSchema = named.extend({
  state: z.string().optional(),
  availability_zone: z.object({ name: z.string().optional() }).loose().optional(),
  flavor: z
    .object({ name: z.string().optional(), cpu: z.number().optional(), ram: z.number().optional() })
    .loose()
    .optional(),
  interfaces: z
    .array(
      z
        .object({
          ip_address: z.string().optional(),
          floating_ip: z.object({ ip_address: z.string().optional() }).loose().nullish(),
        })
        .loose(),
    )
    .nullish(),
});
const diskSchema = named.extend({
  size: z.number().optional(),
  disk_type: z.object({ name: z.string().optional() }).loose().nullish(),
  vms: z.array(z.object({ id: z.string() }).loose()).nullish(),
});
const floatingIpSchema = named.extend({
  ip_address: z.string().optional(),
  vm: z.object({ id: z.string() }).loose().nullish(),
});

type Vm = z.infer<typeof vmSchema>;
type Project = { id: string; name: string };

export class CloudRuConnector implements Connector {
  private readonly http = createHttp({ timeout: REQUEST_TIMEOUT_MS, maxRedirects: 0 });
  private readonly credentials: CloudRuCredentials;
  private accessToken?: Promise<string>;
  private consumption?: Promise<Consumption[]>;
  readonly paymentReconciliationWindow: { from: Date; to: Date };

  constructor(credentials: unknown) {
    const parsed = cloudRuCredentialsSchema.safeParse(credentials);
    if (!parsed.success) throw new Error('Cloud.ru: incomplete credentials');
    this.credentials = parsed.data;

    const to = new Date();
    to.setUTCHours(0, 0, 0, 0);
    const from = new Date(to);
    from.setUTCDate(from.getUTCDate() - CONSUMPTION_DAYS);
    this.paymentReconciliationWindow = { from, to };
  }

  kind(): string {
    return 'cloudru';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    const { data } = await this.http.get(
      `https://billing.api.cloud.ru/v1/agreement/${encodeURIComponent(this.credentials.accountId)}`,
      { headers: await this.auth(signal), signal },
    );
    const balance = z.object({ balance: z.string().regex(/^-?\d+(\.\d+)?$/) }).safeParse(data);
    if (!balance.success) throw new Error('Cloud.ru: invalid balance response');
    return { balance: new Decimal(balance.data.balance), currency: 'RUB' };
  }

  async fetchServices(signal: AbortSignal): Promise<ServiceData[]> {
    const headers = await this.auth(signal);
    const projects = await this.projects(headers, signal);
    const cost = monthlyCostByResource(
      await this.loadConsumption(signal),
      this.paymentReconciliationWindow.to,
    );
    const services: ServiceData[] = [];

    for (const project of projects) {
      const list = <T extends z.ZodType>(path: string, schema: T) =>
        this.computeList(path, project.id, schema, headers, signal);
      const [vms, disks, floatingIps] = await Promise.all([
        list('vms', vmSchema),
        list('disks', diskSchema),
        list('floating-ips', floatingIpSchema),
      ]);
      // Disks and public IPs are billed separately but live and die with their VM, so their
      // cost goes to the VM; only detached ones stay services of their own.
      const extra = new Map<string, Decimal>();
      const addTo = (vmId: string, resourceId: string) =>
        extra.set(vmId, (extra.get(vmId) ?? new Decimal(0)).plus(cost.get(resourceId) ?? 0));
      const vmIds = new Set(vms.map((vm) => vm.id));
      for (const disk of disks) {
        const vmId = disk.vms?.find((vm) => vmIds.has(vm.id))?.id;
        if (vmId) addTo(vmId, disk.id);
        else
          services.push(
            resource(disk.id, disk.name || disk.id, 'other', cost.get(disk.id), {
              project: project.name,
              kind: 'disk',
              sizeGb: disk.size,
              diskType: disk.disk_type?.name,
            }),
          );
      }
      for (const ip of floatingIps) {
        if (ip.vm?.id && vmIds.has(ip.vm.id)) addTo(ip.vm.id, ip.id);
        else
          services.push(
            resource(ip.id, ip.ip_address || ip.name || ip.id, 'other', cost.get(ip.id), {
              project: project.name,
              kind: 'floating-ip',
            }),
          );
      }
      for (const vm of vms) {
        const own = cost.get(vm.id) ?? new Decimal(0);
        services.push(
          resource(
            vm.id,
            vm.name || vm.id,
            'vps',
            own.plus(extra.get(vm.id) ?? 0),
            vmMeta(vm, project),
          ),
        );
      }
    }

    const { tenantId } = this.credentials;
    if (tenantId) {
      for (const bucket of await this.buckets(tenantId, signal)) {
        // Consumption reports a bucket as "<tenant>.<bucket>".
        const id = `${tenantId}.${bucket}`;
        services.push(resource(id, bucket, 'storage', cost.get(id), { tenantId }));
      }
    }
    return services;
  }

  async fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const { from, to } = this.paymentReconciliationWindow;
    const totals = new Map<string, PaymentData>();
    for (const row of await this.loadConsumption(signal)) {
      // Bill by the calendar day Cloud.ru reports, not its UTC shift (+03:00 midnight is the day before in UTC).
      const date = new Date(`${row.usedate.slice(0, 10)}T00:00:00Z`);
      if (date < from || date >= to) continue;

      // Sum before rounding to kopecks. Individual metering rows can cost less than a kopeck.
      const key = JSON.stringify([date.toISOString(), row.servname]);
      const payment = totals.get(key);
      if (payment) {
        payment.amount = payment.amount.plus(row.amount_nds);
      } else {
        const hash = createHash('sha256').update(key).digest('hex');
        totals.set(key, {
          externalId: `cloudru:charge:${hash}`,
          type: 'charge',
          amount: new Decimal(row.amount_nds),
          currency: 'RUB',
          date,
          description: row.servname,
        });
      }
    }
    return [...totals.values()].filter((payment) => !payment.amount.toDecimalPlaces(2).isZero());
  }

  private async auth(signal: AbortSignal): Promise<{ Authorization: string }> {
    this.accessToken ??= this.http
      .post<{ access_token?: string }>(
        'https://iam.api.cloud.ru/api/v1/auth/token',
        { keyId: this.credentials.token, secret: this.credentials.secretKey },
        { signal },
      )
      .then(({ data }) => {
        if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
          throw new Error('Cloud.ru: missing IAM access token');
        }
        return data.access_token;
      })
      .catch((error) => {
        this.accessToken = undefined;
        throw error;
      });
    return { Authorization: `Bearer ${await this.accessToken}` };
  }

  private loadConsumption(signal: AbortSignal): Promise<Consumption[]> {
    this.consumption ??= this.fetchConsumption(signal).catch((error) => {
      this.consumption = undefined;
      throw error;
    });
    return this.consumption;
  }

  private async fetchConsumption(signal: AbortSignal): Promise<Consumption[]> {
    const headers = await this.auth(signal);
    const { from, to } = this.paymentReconciliationWindow;
    const records = new Map<string, z.infer<typeof pageSchema>['consumptions'][number]>();
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const { data } = await this.http.get('https://organization.api.cloud.ru/v2/consumption', {
        headers,
        params: {
          agreement_id: this.credentials.accountId,
          start_date: from.toISOString(),
          end_date: to.toISOString(),
          'page_filter.page_size': 5000,
          'page_filter.page_token': pageToken,
        },
        signal,
      });
      const parsed = pageSchema.safeParse(data);
      if (!parsed.success) throw new Error('Cloud.ru: invalid consumption response');

      for (const row of parsed.data.consumptions) {
        const id = row.id || row.encode_id;
        if (!id) throw new Error('Cloud.ru: missing consumption ID');
        if (!records.get(id)?.is_delete) records.set(id, row);
      }

      pageToken = parsed.data.next_page_token;
      if (pageToken) {
        if (seenTokens.has(pageToken)) throw new Error('Cloud.ru: repeated pagination token');
        seenTokens.add(pageToken);
      }
    } while (pageToken);
    return [...records.values()].filter((row): row is Consumption => !row.is_delete);
  }

  private async projects(headers: object, signal: AbortSignal): Promise<Project[]> {
    const schema = z.object({
      projects: z.array(z.object({ id: z.string(), name: z.string() }).loose()),
      next_page_token: z.string().optional(),
    });
    const projects: Project[] = [];
    let pageToken: string | undefined;
    do {
      const { data } = await this.http.get('https://organization.api.cloud.ru/v3/projects', {
        headers,
        params: { page_token: pageToken || undefined },
        signal,
      });
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new Error('Cloud.ru: invalid project list');
      projects.push(...parsed.data.projects.map(({ id, name }) => ({ id, name })));
      pageToken = parsed.data.next_page_token;
    } while (pageToken);
    return projects;
  }

  private async computeList<T extends z.ZodType>(
    path: string,
    projectId: string,
    item: T,
    headers: object,
    signal: AbortSignal,
  ): Promise<z.infer<T>[]> {
    const schema = z.object({ items: z.array(item), total: z.number() });
    const items: z.infer<T>[] = [];
    for (let offset = 0; ; offset += PAGE_LIMIT) {
      const { data } = await this.http.get(`https://compute.api.cloud.ru/api/v1/${path}`, {
        headers,
        params: { project_id: projectId, limit: PAGE_LIMIT, offset },
        signal,
      });
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new Error(`Cloud.ru: invalid ${path} list`);
      items.push(...parsed.data.items);
      if (!parsed.data.items.length || items.length >= parsed.data.total) return items;
    }
  }

  /** S3 ListBuckets, signed with the same access key: Object Storage takes "<tenant>:<key id>". */
  private async buckets(tenantId: string, signal: AbortSignal): Promise<string[]> {
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const day = amzDate.slice(0, 8);
    const payloadHash = createHash('sha256').update('').digest('hex');
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonical = `GET\n/\n\nhost:${S3_HOST}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n\n${signedHeaders}\n${payloadHash}`;
    const scope = `${day}/${S3_REGION}/s3/aws4_request`;
    const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${createHash('sha256').update(canonical).digest('hex')}`;
    const hmac = (key: string | Buffer, data: string) =>
      createHmac('sha256', key).update(data).digest();
    const key = hmac(
      hmac(hmac(hmac(`AWS4${this.credentials.secretKey}`, day), S3_REGION), 's3'),
      'aws4_request',
    );
    const signature = createHmac('sha256', key).update(toSign).digest('hex');

    const { status, data } = await this.http.get<string>(`https://${S3_HOST}/`, {
      headers: {
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        Authorization: `AWS4-HMAC-SHA256 Credential=${tenantId}:${this.credentials.token}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      responseType: 'text',
      validateStatus: () => true,
      signal,
    });
    if (status !== 200) {
      const code = /<Code>([^<]+)<\/Code>/.exec(data)?.[1] ?? `HTTP ${status}`;
      throw new Error(`Cloud.ru Object Storage: ${code}`);
    }
    return [...data.matchAll(/<Bucket>[\s\S]*?<Name>([^<]+)<\/Name>/g)].map((m) => m[1]);
  }
}

function resource(
  externalId: string,
  name: string,
  type: string,
  cost: Decimal | undefined,
  meta: Record<string, unknown>,
): ServiceData {
  // Usage-billed from the prepaid balance: there is no dated charge to wait for.
  return {
    externalId,
    name,
    type,
    countryCode: 'RU',
    cost: (cost ?? new Decimal(0)).toDecimalPlaces(2),
    currency: 'RUB',
    period: 'monthly',
    nextBilling: null,
    meta,
  };
}

function vmMeta(vm: Vm, project: Project): Record<string, unknown> {
  const ips = (vm.interfaces ?? []).flatMap((i) => [i.floating_ip?.ip_address, i.ip_address]);
  return {
    project: project.name,
    state: vm.state,
    zone: vm.availability_zone?.name,
    flavor: vm.flavor?.name,
    cpu: vm.flavor?.cpu,
    ramGb: vm.flavor?.ram,
    ips: ips.filter(Boolean),
  };
}

/**
 * Monthly cost of each resource: its average billed day over the last COST_DAYS, times 30.
 * Days a resource ran only part of (created, deleted) pull the average down slightly.
 */
export function monthlyCostByResource(rows: Consumption[], to: Date): Map<string, Decimal> {
  const since = new Date(to.getTime() - COST_DAYS * 86_400_000).toISOString().slice(0, 10);
  const sums = new Map<string, { amount: Decimal; days: Set<string> }>();
  for (const row of rows) {
    const day = row.usedate.slice(0, 10);
    if (!row.resource_id || day < since) continue;
    const sum = sums.get(row.resource_id) ?? { amount: new Decimal(0), days: new Set<string>() };
    sum.amount = sum.amount.plus(row.amount_nds);
    sum.days.add(day);
    sums.set(row.resource_id, sum);
  }
  return new Map([...sums].map(([id, { amount, days }]) => [id, amount.div(days.size).times(30)]));
}
