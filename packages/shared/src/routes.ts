// Single source of truth for API route paths, shared by NestJS controllers and the frontend
// axios client, so the route structure stays in sync. Everything is mounted under API_PREFIX
// (backend: app.setGlobalPrefix; frontend: axios baseURL), so the paths below are prefix-relative.
//
//   Backend:  @Controller(API.PROVIDERS) + @Get(API_SUB.BY_ID) + @Param(ID_PARAM, …)
//   Frontend: API_PATH.PROVIDERS.BY_ID(uuid)  ->  "/providers/<uuid>"

export const API_PREFIX = 'api';

/** NestJS route param name + placeholder (must match between the route and @Param). */
export const ID_PARAM = 'uuid';
const ID = `:${ID_PARAM}`;

/** Controller base paths (the @Controller(...) argument). */
export const API = {
  HEALTH: 'health',
  BUILD_INFO: 'build-info',
  AUTH: 'auth',
  PROVIDERS: 'providers',
  PROVIDER_ACCOUNTS: 'provider-accounts',
  PROJECTS: 'projects',
  SERVICES: 'services',
  PAYMENTS: 'payments',
  ANALYTICS: 'analytics',
  RATES: 'rates',
  SETTINGS: 'settings',
  NOTIFICATIONS: 'notifications',
  TOKENS: 'tokens',
  // Model Context Protocol endpoint (JSON-RPC over POST, no frontend use).
  MCP: 'mcp',
} as const;

/** Method sub-paths within a controller (NestJS-style; `:uuid` for route params). */
export const API_SUB = {
  BY_ID: ID,
  // Proxied favicon of a provider / project (same sub-path on both controllers).
  FAVICON: `${ID}/favicon`,
  AUTH_LOGIN: 'login',
  AUTH_LOGOUT: 'logout',
  AUTH_ME: 'me',
  AUTH_SETUP: 'setup',
  AUTH_CONFIG: 'config',
  AUTH_PASSKEY_LOGIN_OPTIONS: 'passkey/login/options',
  AUTH_PASSKEY_LOGIN_VERIFY: 'passkey/login/verify',
  AUTH_PASSKEY_REGISTER_OPTIONS: 'passkey/register/options',
  AUTH_PASSKEY_REGISTER_VERIFY: 'passkey/register/verify',
  AUTH_PASSKEYS: 'passkeys',
  AUTH_PASSKEY_BY_ID: `passkeys/${ID}`,
  AUTH_TELEGRAM_LOGIN: 'telegram/login',
  // POST starts linking the owner's Telegram account, DELETE unlinks it.
  AUTH_TELEGRAM_LINK: 'telegram/link',
  AUTH_TELEGRAM_CALLBACK: 'telegram/callback',
  PROJECT_MOVE_ALL: `${ID}/move-all`,
  PROJECT_EMPTY: `${ID}/empty`,
  PROJECT_STATS: `${ID}/stats`,
  PROVIDER_CONNECTORS: 'connectors',
  PROVIDER_SYNC_ALL: 'sync-all',
  // Syncs every enabled account of the provider.
  PROVIDER_SYNC: `${ID}/sync`,
  PROVIDER_ACCOUNTS: `${ID}/accounts`,
  PROVIDER_MERGE: `${ID}/merge`,
  // Per-account routes (provider-accounts controller).
  ACCOUNT_SYNC: `${ID}/sync`,
  ACCOUNT_SYNC_RUNS: `${ID}/sync-runs`,
  ACCOUNT_BALANCE_HISTORY: `${ID}/balance-history`,
  ACCOUNT_SPEND: `${ID}/spend`,
  ACCOUNT_CREDENTIALS_REVEAL: `${ID}/credentials/reveal`,
  ACCOUNT_CREDENTIALS_TEST: `${ID}/credentials/test`,
  // Manual payments that an import has since brought in too: list, then remove the chosen ones.
  ACCOUNT_DUPLICATE_PAYMENTS: `${ID}/duplicate-payments`,
  ACCOUNT_DUPLICATE_PAYMENTS_REMOVE: `${ID}/duplicate-payments/remove`,
  // netcup OAuth2 device flow (in-panel token acquisition).
  PROVIDER_NETCUP_DEVICE_START: 'netcup/device/start',
  PROVIDER_NETCUP_DEVICE_POLL: 'netcup/device/poll',
  // Yandex Cloud folder / billing-account discovery for the form dropdowns.
  PROVIDER_YANDEX_DISCOVER: 'yandex/discover',
  ANALYTICS_SUMMARY: 'summary',
  ANALYTICS_FORECAST: 'forecast',
  RATES_REFRESH: 'refresh',
  RATES_BACKFILL: 'backfill',
  NOTIFICATIONS_CHECK: 'check',
  NOTIFICATIONS_TEST: 'test',
} as const;

const path = (controller: string, sub?: string): string =>
  sub ? `/${controller}/${sub}` : `/${controller}`;
const pathId = (controller: string, sub: string, uuid: string): string =>
  `/${controller}/${sub.replace(ID, uuid)}`;

/** Concrete, prefix-relative paths for the frontend client (functions for `:uuid` routes). */
export const API_PATH = {
  HEALTH: path(API.HEALTH),
  BUILD_INFO: path(API.BUILD_INFO),
  AUTH: {
    LOGIN: path(API.AUTH, API_SUB.AUTH_LOGIN),
    LOGOUT: path(API.AUTH, API_SUB.AUTH_LOGOUT),
    ME: path(API.AUTH, API_SUB.AUTH_ME),
    SETUP: path(API.AUTH, API_SUB.AUTH_SETUP),
    CONFIG: path(API.AUTH, API_SUB.AUTH_CONFIG),
    PASSKEY_LOGIN_OPTIONS: path(API.AUTH, API_SUB.AUTH_PASSKEY_LOGIN_OPTIONS),
    PASSKEY_LOGIN_VERIFY: path(API.AUTH, API_SUB.AUTH_PASSKEY_LOGIN_VERIFY),
    PASSKEY_REGISTER_OPTIONS: path(API.AUTH, API_SUB.AUTH_PASSKEY_REGISTER_OPTIONS),
    PASSKEY_REGISTER_VERIFY: path(API.AUTH, API_SUB.AUTH_PASSKEY_REGISTER_VERIFY),
    PASSKEYS: path(API.AUTH, API_SUB.AUTH_PASSKEYS),
    PASSKEY_BY_ID: (uuid: string) => pathId(API.AUTH, API_SUB.AUTH_PASSKEY_BY_ID, uuid),
    TELEGRAM_LOGIN: path(API.AUTH, API_SUB.AUTH_TELEGRAM_LOGIN),
    TELEGRAM_LINK: path(API.AUTH, API_SUB.AUTH_TELEGRAM_LINK),
    TELEGRAM_CALLBACK: path(API.AUTH, API_SUB.AUTH_TELEGRAM_CALLBACK),
  },
  PROVIDERS: {
    ROOT: path(API.PROVIDERS),
    CONNECTORS: path(API.PROVIDERS, API_SUB.PROVIDER_CONNECTORS),
    BY_ID: (uuid: string) => pathId(API.PROVIDERS, API_SUB.BY_ID, uuid),
    FAVICON: (uuid: string) => pathId(API.PROVIDERS, API_SUB.FAVICON, uuid),
    SYNC_ALL: path(API.PROVIDERS, API_SUB.PROVIDER_SYNC_ALL),
    SYNC: (uuid: string) => pathId(API.PROVIDERS, API_SUB.PROVIDER_SYNC, uuid),
    ACCOUNTS: (uuid: string) => pathId(API.PROVIDERS, API_SUB.PROVIDER_ACCOUNTS, uuid),
    MERGE: (uuid: string) => pathId(API.PROVIDERS, API_SUB.PROVIDER_MERGE, uuid),
    NETCUP_DEVICE_START: path(API.PROVIDERS, API_SUB.PROVIDER_NETCUP_DEVICE_START),
    NETCUP_DEVICE_POLL: path(API.PROVIDERS, API_SUB.PROVIDER_NETCUP_DEVICE_POLL),
    YANDEX_DISCOVER: path(API.PROVIDERS, API_SUB.PROVIDER_YANDEX_DISCOVER),
  },
  PROVIDER_ACCOUNTS: {
    BY_ID: (uuid: string) => pathId(API.PROVIDER_ACCOUNTS, API_SUB.BY_ID, uuid),
    SYNC: (uuid: string) => pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_SYNC, uuid),
    SYNC_RUNS: (uuid: string) => pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_SYNC_RUNS, uuid),
    BALANCE_HISTORY: (uuid: string) =>
      pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_BALANCE_HISTORY, uuid),
    SPEND: (uuid: string) => pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_SPEND, uuid),
    CREDENTIALS_REVEAL: (uuid: string) =>
      pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_CREDENTIALS_REVEAL, uuid),
    CREDENTIALS_TEST: (uuid: string) =>
      pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_CREDENTIALS_TEST, uuid),
    DUPLICATE_PAYMENTS: (uuid: string) =>
      pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_DUPLICATE_PAYMENTS, uuid),
    DUPLICATE_PAYMENTS_REMOVE: (uuid: string) =>
      pathId(API.PROVIDER_ACCOUNTS, API_SUB.ACCOUNT_DUPLICATE_PAYMENTS_REMOVE, uuid),
  },
  PROJECTS: {
    ROOT: path(API.PROJECTS),
    BY_ID: (uuid: string) => pathId(API.PROJECTS, API_SUB.BY_ID, uuid),
    FAVICON: (uuid: string) => pathId(API.PROJECTS, API_SUB.FAVICON, uuid),
    MOVE_ALL: (uuid: string) => pathId(API.PROJECTS, API_SUB.PROJECT_MOVE_ALL, uuid),
    EMPTY: (uuid: string) => pathId(API.PROJECTS, API_SUB.PROJECT_EMPTY, uuid),
    STATS: (uuid: string) => pathId(API.PROJECTS, API_SUB.PROJECT_STATS, uuid),
  },
  SERVICES: {
    ROOT: path(API.SERVICES),
    BY_ID: (uuid: string) => pathId(API.SERVICES, API_SUB.BY_ID, uuid),
  },
  PAYMENTS: {
    ROOT: path(API.PAYMENTS),
    BY_ID: (uuid: string) => pathId(API.PAYMENTS, API_SUB.BY_ID, uuid),
  },
  ANALYTICS: {
    SUMMARY: path(API.ANALYTICS, API_SUB.ANALYTICS_SUMMARY),
    FORECAST: path(API.ANALYTICS, API_SUB.ANALYTICS_FORECAST),
  },
  RATES: {
    ROOT: path(API.RATES),
    REFRESH: path(API.RATES, API_SUB.RATES_REFRESH),
    BACKFILL: path(API.RATES, API_SUB.RATES_BACKFILL),
  },
  SETTINGS: path(API.SETTINGS),
  NOTIFICATIONS: {
    CHECK: path(API.NOTIFICATIONS, API_SUB.NOTIFICATIONS_CHECK),
    TEST: path(API.NOTIFICATIONS, API_SUB.NOTIFICATIONS_TEST),
  },
  TOKENS: {
    ROOT: path(API.TOKENS),
    BY_ID: (uuid: string) => pathId(API.TOKENS, API_SUB.BY_ID, uuid),
  },
} as const;

/**
 * Absolute path of the Telegram OIDC callback (the redirect URI is `<panel origin>` + this). The
 * owner registers it in BotFather, so backend and settings page must build it from the same place.
 */
export const TELEGRAM_CALLBACK_PATH = `/${API_PREFIX}${API_PATH.AUTH.TELEGRAM_CALLBACK}`;
