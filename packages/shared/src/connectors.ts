import { z } from 'zod';
import {
  PROVIDER_KINDS,
  type ProviderKind,
  providerKindSchema,
  providerKindSupportsPaymentImport,
} from './enums';

export const connectorFieldKeySchema = z.enum([
  'token',
  'baseUrl',
  'username',
  'password',
  'totpSecret',
  'accountId',
  'projectName',
  'panelId',
  'apiPassword',
  'secretKey',
  'email',
  'webPassword',
  'useCatalogNames',
]);
export type ConnectorFieldKey = z.infer<typeof connectorFieldKeySchema>;

export const connectorFieldKindSchema = z.enum([
  'secret',
  'text',
  'url',
  'email',
  'totp',
  'json',
  'boolean',
]);
export type ConnectorFieldKind = z.infer<typeof connectorFieldKindSchema>;

export const connectorFieldSchema = z.object({
  key: connectorFieldKeySchema.describe('Request field name in create/update account DTO'),
  kind: connectorFieldKindSchema.describe('Semantic input kind'),
  required: z.boolean().describe('Required when configuring credentials for this connector'),
  allowedValues: z
    .array(z.string())
    .describe('Restricted allowlist of values when applicable')
    .optional(),
});
export type ConnectorField = z.infer<typeof connectorFieldSchema>;

export const connectorMetadataSchema = z.object({
  kind: providerKindSchema.describe('Connector kind'),
  syncable: z.boolean().describe('Whether this kind supports automated API sync'),
  supportsPaymentImport: z
    .boolean()
    .describe('Whether this connector imports a payment / charge ledger'),
  defaultLoginUrl: z.string().url().describe('Well-known control panel URL').nullable(),
  fields: z
    .array(connectorFieldSchema)
    .describe('Credential and configuration fields accepted by this connector'),
});
export type ConnectorMetadata = z.infer<typeof connectorMetadataSchema>;

type ConnectorSpec = Omit<ConnectorMetadata, 'kind' | 'supportsPaymentImport'>;

const SINGLE_TOKEN: ConnectorField[] = [{ key: 'token', kind: 'secret', required: true }];
const DUAL_KEY: ConnectorField[] = [
  { key: 'token', kind: 'secret', required: true },
  { key: 'secretKey', kind: 'secret', required: true },
];
const PANEL_LOGIN_WITH_URL: ConnectorField[] = [
  { key: 'baseUrl', kind: 'url', required: true },
  { key: 'username', kind: 'text', required: true },
  { key: 'password', kind: 'secret', required: true },
  { key: 'totpSecret', kind: 'totp', required: false },
];
const EMAIL_PASSWORD_TOTP: ConnectorField[] = [
  { key: 'username', kind: 'text', required: true },
  { key: 'password', kind: 'secret', required: true },
  { key: 'totpSecret', kind: 'totp', required: false },
];

/**
 * Exhaustive connector metadata table keyed by ProviderKind. Keep in sync with
 * ProviderCredentialsService and ProviderCredentialFields.
 */
const CONNECTOR_SPECS: Record<ProviderKind, ConnectorSpec> = {
  timeweb: {
    syncable: true,
    defaultLoginUrl: 'https://timeweb.cloud/my',
    fields: SINGLE_TOKEN,
  },
  hetzner: {
    syncable: true,
    defaultLoginUrl: 'https://console.hetzner.com',
    fields: SINGLE_TOKEN,
  },
  hostkey: {
    syncable: true,
    defaultLoginUrl: 'https://invapi.hostkey.ru',
    fields: SINGLE_TOKEN,
  },
  netcup: {
    syncable: true,
    defaultLoginUrl: 'https://www.customercontrolpanel.de',
    fields: SINGLE_TOKEN,
  },
  hostbill: {
    syncable: true,
    defaultLoginUrl: null,
    fields: PANEL_LOGIN_WITH_URL,
  },
  billmgr: {
    syncable: true,
    defaultLoginUrl: null,
    fields: PANEL_LOGIN_WITH_URL,
  },
  selectel: {
    syncable: true,
    defaultLoginUrl: 'https://my.selectel.ru',
    fields: [
      { key: 'accountId', kind: 'text', required: true },
      { key: 'username', kind: 'text', required: true },
      { key: 'password', kind: 'secret', required: true },
      { key: 'projectName', kind: 'text', required: false },
    ],
  },
  '4vps': {
    syncable: true,
    defaultLoginUrl: 'https://4vps.su/dashboard',
    fields: [
      { key: 'token', kind: 'secret', required: true },
      { key: 'panelId', kind: 'text', required: false },
    ],
  },
  netlen: {
    syncable: true,
    defaultLoginUrl: 'https://www.netlen.com.tr/panel',
    fields: SINGLE_TOKEN,
  },
  beget: {
    syncable: true,
    defaultLoginUrl: 'https://cp.beget.com',
    fields: [
      { key: 'username', kind: 'text', required: true },
      { key: 'password', kind: 'secret', required: true },
      { key: 'totpSecret', kind: 'totp', required: false },
      { key: 'apiPassword', kind: 'secret', required: false },
    ],
  },
  porkbun: {
    syncable: true,
    defaultLoginUrl: 'https://porkbun.com/account',
    fields: DUAL_KEY,
  },
  spaceship: {
    syncable: true,
    defaultLoginUrl: 'https://www.spaceship.com/application/',
    fields: DUAL_KEY,
  },
  vultr: {
    syncable: true,
    defaultLoginUrl: 'https://console.vultr.com',
    fields: SINGLE_TOKEN,
  },
  linode: {
    syncable: true,
    defaultLoginUrl: 'https://cloud.linode.com',
    fields: SINGLE_TOKEN,
  },
  aeza: {
    syncable: true,
    defaultLoginUrl: 'https://my.aeza.net',
    fields: [
      { key: 'token', kind: 'secret', required: true },
      {
        key: 'baseUrl',
        kind: 'url',
        required: false,
        allowedValues: ['https://my.aeza.net', 'https://my.aeza.ru'],
      },
    ],
  },
  vdsina: {
    syncable: true,
    defaultLoginUrl: 'https://cp.vdsina.ru',
    fields: [
      { key: 'token', kind: 'secret', required: true },
      {
        key: 'baseUrl',
        kind: 'url',
        required: false,
        allowedValues: ['https://userapi.vdsina.ru', 'https://userapi.vdsina.com'],
      },
    ],
  },
  ruvds: {
    syncable: true,
    defaultLoginUrl: 'https://ruvds.com/my',
    fields: SINGLE_TOKEN,
  },
  cloudflare: {
    syncable: true,
    defaultLoginUrl: 'https://dash.cloudflare.com',
    fields: [
      { key: 'accountId', kind: 'text', required: true },
      { key: 'token', kind: 'secret', required: true },
    ],
  },
  stormwall: {
    syncable: true,
    defaultLoginUrl: 'https://users.stormwall.pro',
    fields: SINGLE_TOKEN,
  },
  netangels: {
    syncable: true,
    defaultLoginUrl: 'https://panel.netangels.ru',
    fields: SINGLE_TOKEN,
  },
  yandex: {
    syncable: true,
    defaultLoginUrl: 'https://console.yandex.cloud',
    fields: [{ key: 'token', kind: 'json', required: true }],
  },
  doubleservers: {
    syncable: true,
    defaultLoginUrl: 'https://doubleservers.com/dashboard',
    fields: EMAIL_PASSWORD_TOTP,
  },
  openrouter: {
    syncable: true,
    defaultLoginUrl: 'https://openrouter.ai',
    fields: [
      { key: 'token', kind: 'secret', required: true },
      { key: 'useCatalogNames', kind: 'boolean', required: false },
    ],
  },
  hostup: {
    syncable: true,
    defaultLoginUrl: 'https://cloud.hostup.se',
    fields: SINGLE_TOKEN,
  },
  hostvds: {
    syncable: true,
    defaultLoginUrl: 'https://hostvds.com/control',
    fields: [
      { key: 'username', kind: 'text', required: true },
      { key: 'password', kind: 'secret', required: true },
      {
        key: 'baseUrl',
        kind: 'url',
        required: false,
        allowedValues: ['https://hostvds.com', 'https://cloudcore.ru'],
      },
      { key: 'email', kind: 'email', required: false },
      { key: 'webPassword', kind: 'secret', required: false },
      { key: 'totpSecret', kind: 'totp', required: false },
    ],
  },
  datapacket: {
    syncable: true,
    defaultLoginUrl: 'https://app.datapacket.com',
    fields: SINGLE_TOKEN,
  },
  tubehosting: {
    syncable: true,
    defaultLoginUrl: 'https://cp.tube-hosting.com',
    fields: EMAIL_PASSWORD_TOTP,
  },
  gcore: {
    syncable: true,
    defaultLoginUrl: 'https://portal.gcore.com',
    fields: SINGLE_TOKEN,
  },
  nodehost: {
    syncable: true,
    defaultLoginUrl: 'https://nodehost.cc',
    fields: SINGLE_TOKEN,
  },
  ishosting: {
    syncable: true,
    defaultLoginUrl: 'https://my.ishosting.com',
    fields: SINGLE_TOKEN,
  },
  akenai: {
    syncable: true,
    defaultLoginUrl: 'https://my.akenai.host',
    fields: SINGLE_TOKEN,
  },
  aws: {
    syncable: true,
    defaultLoginUrl: 'https://console.aws.amazon.com/costmanagement',
    fields: DUAL_KEY,
  },
  googlecloud: {
    syncable: true,
    defaultLoginUrl: 'https://console.cloud.google.com/billing',
    fields: [
      { key: 'accountId', kind: 'text', required: true },
      { key: 'token', kind: 'json', required: true },
      { key: 'projectName', kind: 'text', required: false },
    ],
  },
  cloudru: {
    syncable: true,
    defaultLoginUrl: 'https://console.cloud.ru',
    fields: [
      { key: 'accountId', kind: 'text', required: true },
      { key: 'token', kind: 'secret', required: true },
      { key: 'secretKey', kind: 'secret', required: true },
      { key: 'projectName', kind: 'text', required: false },
    ],
  },
  vkcloud: {
    syncable: true,
    defaultLoginUrl: 'https://msk.cloud.vk.ru/app/',
    fields: [
      { key: 'username', kind: 'text', required: true },
      { key: 'password', kind: 'secret', required: true },
      { key: 'accountId', kind: 'text', required: true },
      { key: 'projectName', kind: 'text', required: false },
    ],
  },
  manual: {
    syncable: false,
    defaultLoginUrl: null,
    fields: [],
  },
};

export const CONNECTOR_METADATA: readonly ConnectorMetadata[] = PROVIDER_KINDS.map((kind) => ({
  kind,
  ...CONNECTOR_SPECS[kind],
  supportsPaymentImport: providerKindSupportsPaymentImport(kind),
}));

export function getConnectorMetadata(kind: ProviderKind): ConnectorMetadata {
  return {
    kind,
    ...CONNECTOR_SPECS[kind],
    supportsPaymentImport: providerKindSupportsPaymentImport(kind),
  };
}
