import Decimal from 'decimal.js';
import { PaymentData, ServiceData } from '../connector.interface';
import {
  ServerspaceDay,
  ServerspaceResource,
  ServerspaceServer,
  ServerspaceVmwareServer,
} from './serverspace.types';

// vStack location ids (`GET /locations`).
const COUNTRY_BY_LOCATION: Record<string, string> = {
  am2: 'NL',
  am2hp: 'NL',
  br: 'BR',
  ca: 'CA',
  ds1: 'RU',
  ix1: 'RU',
  kz: 'KZ',
  kzg3: 'KZ',
  nj3: 'US',
  uae: 'AE',
  uz: 'UZ',
};

// VMware locations are numeric; `tech_title` is a site plus a country or city (KtKz, MinskBy).
const COUNTRY_BY_TITLE_SUFFIX: Record<string, string> = {
  Msk: 'RU',
  By: 'BY',
  Kz: 'KZ',
  Uae: 'AE',
  Uz: 'UZ',
};

function vmwareCountry(title: string | null | undefined): string | undefined {
  const suffix = /[A-Z][a-z]+$/.exec(title ?? '')?.[0];
  return suffix ? COUNTRY_BY_TITLE_SUFFIX[suffix] : undefined;
}

// One-off purchases: they are part of the daily charges but not a running service.
const ONE_OFF_TYPES = new Set(['manual_billing', 'ssl_certificate', 'llm_credits', 'llm_package']);

// Listed by their own endpoints; a consumption row without a live server is a deleted one.
const SERVER_TYPES = new Set(['vstack_server', 'vmware_server']);

const SERVICE_TYPE: Record<string, string> = {
  object_storage: 'storage',
  cdn: 'cdn',
  llm: 'llm',
};

/** Charges of one full day, by resource. */
export type DailyCosts = Map<string, { resource: ServerspaceResource; total: Decimal }>;

export function dailyCosts(resources: ServerspaceResource[]): DailyCosts {
  const costs: DailyCosts = new Map();
  for (const resource of resources) {
    const key = `${resource.type}:${resource.id ?? resource.name ?? ''}`;
    const total = (costs.get(key)?.total ?? new Decimal(0)).plus(String(resource.total));
    costs.set(key, { resource, total });
  }
  return costs;
}

/** The API has no price list per server: the price is what the resource was charged for a day. */
function price(cost: Decimal | undefined, currency: string) {
  return { cost, currency, period: 'daily' };
}

export function mapServerspaceServer(
  s: ServerspaceServer,
  costs: DailyCosts,
  currency: string,
): ServiceData {
  const ip = s.nics?.find((n) => n.network_type !== 'Isolated' && n.ip_address)?.ip_address;
  return {
    externalId: s.id,
    name: s.name || ip || s.id,
    type: 'vps',
    countryCode: COUNTRY_BY_LOCATION[s.location_id ?? ''],
    ...price(costs.get(`vstack_server:${s.id}`)?.total, currency),
    meta: {
      ip,
      location: s.location_id,
      cpu: s.cpu,
      ramMb: s.ram_mb,
      status: s.state,
      powerOn: s.is_power_on,
      created: s.created,
    },
  };
}

export function mapServerspaceVmwareServer(
  s: ServerspaceVmwareServer,
  costs: DailyCosts,
  currency: string,
  locationTitles: Map<number, string | null | undefined>,
): ServiceData {
  const ip = (s.nics?.find((n) => n.is_primary) ?? s.nics?.[0])?.ip;
  return {
    externalId: `vmware:${s.id}`,
    name: s.name || s.computer_name || ip || `vmware-${s.id}`,
    type: 'vps',
    countryCode: vmwareCountry(locationTitles.get(s.location_id ?? -1)),
    ...price(costs.get(`vmware_server:${s.id}`)?.total, currency),
    meta: {
      ip,
      cpu: s.cpu,
      ramMb: s.ram_mb,
      status: s.state,
      powerOn: s.is_power_on,
      created: s.created,
    },
  };
}

/** Everything else that was charged that day: gateways, public networks, clusters, storage, CDN. */
export function mapServerspaceResources(costs: DailyCosts, currency: string): ServiceData[] {
  return [...costs]
    .filter(
      ([, { resource, total }]) =>
        total.gt(0) && !SERVER_TYPES.has(resource.type) && !ONE_OFF_TYPES.has(resource.type),
    )
    .map(([key, { resource, total }]) => ({
      externalId: key,
      name: resource.name || resource.type,
      type: SERVICE_TYPE[resource.service] ?? 'other',
      ...price(total, currency),
      meta: { service: resource.service, resourceType: resource.type },
    }));
}

/** One charge per complete day: the API exposes consumption, not payments. */
export function mapServerspaceDays(days: ServerspaceDay[], currency: string): PaymentData[] {
  return days
    .filter((d) => d.total > 0)
    .map((d) => ({
      externalId: `day:${d.date}`,
      type: 'charge',
      amount: new Decimal(String(d.total)),
      currency,
      date: new Date(`${d.date}T00:00:00Z`),
      description: 'Serverspace consumption',
    }));
}
