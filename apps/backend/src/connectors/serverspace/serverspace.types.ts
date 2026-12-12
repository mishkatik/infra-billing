import { z } from 'zod';

/** Regional Serverspace sites: one API, separate accounts. Also the token allowlist. */
export const SERVERSPACE_BASE_URLS = [
  'https://api.serverspace.io',
  'https://api.serverspace.kz',
  'https://api.serverspace.ru',
  'https://api.serverspace.us',
  'https://api.serverspace.by',
  'https://api.serverspace.com.br',
  'https://api.serverspace.com.tr',
];

export interface ServerspaceCredentials {
  token: string;
  baseUrl?: string;
}

// Only the fields the connector reads (https://docs.serverspace.io). zod drops the rest — the
// server list also carries the root and application passwords, which must never reach `meta`.

export const serverspaceProjectSchema = z.object({
  project: z.object({ balance: z.number(), currency: z.string(), state: z.string().nullish() }),
});

export const serverspaceServicesSchema = z.object({
  services: z.array(z.object({ service: z.string() })),
});

export const serverspaceServerSchema = z.object({
  id: z.string(),
  name: z.string().nullish(),
  location_id: z.string().nullish(),
  cpu: z.number().nullish(),
  ram_mb: z.number().nullish(),
  state: z.string().nullish(),
  is_power_on: z.boolean().nullish(),
  created: z.string().nullish(),
  nics: z
    .array(z.object({ ip_address: z.string().nullish(), network_type: z.string().nullish() }))
    .nullish(),
});

export const serverspaceServersSchema = z.object({ servers: z.array(serverspaceServerSchema) });

export const serverspaceVmwareServersSchema = z.object({
  servers: z.array(
    z.object({
      id: z.number().transform(String),
      location_id: z.number().nullish(),
      name: z.string().nullish(),
      computer_name: z.string().nullish(),
      cpu: z.number().nullish(),
      ram_mb: z.number().nullish(),
      state: z.string().nullish(),
      is_power_on: z.boolean().nullish(),
      created: z.string().nullish(),
      nics: z
        .array(z.object({ ip: z.string().nullish(), is_primary: z.boolean().nullish() }))
        .nullish(),
    }),
  ),
});

export const serverspaceVmwareLocationsSchema = z.object({
  locations: z.array(z.object({ id: z.number(), tech_title: z.string().nullish() })),
});

export const serverspaceResourcesSchema = z.object({
  consumption: z.object({
    currency: z.string().nullish(),
    resources: z.array(
      z.object({
        service: z.string(),
        type: z.string(),
        id: z.string().nullish(),
        name: z.string().nullish(),
        total: z.number(),
      }),
    ),
  }),
});

export const serverspaceDaysSchema = z.object({
  consumption: z.object({
    currency: z.string(),
    days: z.array(z.object({ date: z.string(), total: z.number() })),
  }),
});

export type ServerspaceServer = z.infer<typeof serverspaceServerSchema>;
export type ServerspaceVmwareServer = z.infer<
  typeof serverspaceVmwareServersSchema
>['servers'][number];
export type ServerspaceResource = z.infer<
  typeof serverspaceResourcesSchema
>['consumption']['resources'][number];
export type ServerspaceDay = z.infer<typeof serverspaceDaysSchema>['consumption']['days'][number];
