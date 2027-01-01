import { BadRequestException, Injectable } from '@nestjs/common';
import { ProviderAccount as ProviderAccountDto, ProviderCredentialsReveal } from '@infra/shared';
import {
  AEZA_BASE_URLS,
  AezaCredentials,
  normalizeAezaBaseUrl,
  parseAezaCredentials,
} from '@connectors/aeza/aeza.types';
import {
  OpenRouterCredentials,
  parseOpenRouterCredentials,
} from '@connectors/openrouter/openrouter.types';
import { cloudRuCredentialsSchema } from '@connectors/cloudru/cloudru.connector';
import { googleCloudCredentialsSchema } from '@connectors/googlecloud/googlecloud.types';
import { HOSTVDS_BRANDS } from '@connectors/hostvds/hostvds.types';
import {
  ISHOSTING_BASE_URLS,
  IshostingCredentials,
  normalizeIshostingBaseUrl,
  parseIshostingCredentials,
} from '@connectors/ishosting/ishosting.types';
import { vkCloudCredentialsSchema } from '@connectors/vkcloud/vkcloud.connector';
import { parseTubeHostingCredentials } from '@connectors/tubehosting/tubehosting.types';
import { VDSINA_BASE_URLS } from '@connectors/vdsina/vdsina.types';
import { SERVERSPACE_BASE_URLS } from '@connectors/serverspace/serverspace.types';
import type { YandexCredentials } from '../connectors/yandex/yandex.types';
import { CryptoService } from '../crypto/crypto.service';

/**
 * Everything that reads or writes an account's encrypted credentials blob. The layout of the blob
 * depends on the provider kind, so every method takes (kind, credentialsEnc).
 */
@Injectable()
export class ProviderCredentialsService {
  constructor(private readonly crypto: CryptoService) {}

  /** Non-secret hints + secret-presence flags for the edit form (never plaintext). */
  hints(kind: string, enc: Uint8Array | null): Partial<ProviderAccountDto> {
    return { ...this.nonSecretHints(kind, enc), ...this.secretPresence(kind, enc) };
  }

  private nonSecretHints(kind: string, enc: Uint8Array | null): Partial<ProviderAccountDto> {
    if (kind === 'selectel') {
      const c = this.decodeCredentials(enc);
      return {
        accountId: c.accountId ?? null,
        username: c.username ?? null,
        projectName: c.projectName ?? null,
      };
    }
    if (kind === '4vps') {
      const c = this.decodeCredentials(enc);
      return { panelId: c.panelId ?? null };
    }
    if (kind === 'vdsina' || kind === 'serverspace') {
      const c = this.decodeCredentials(enc);
      return { baseUrl: c.baseUrl ?? null };
    }
    if (kind === 'aeza') {
      return { baseUrl: this.decodeAezaCredentials(enc).baseUrl ?? null };
    }
    if (kind === 'ishosting') {
      return { baseUrl: this.decodeIshostingCredentials(enc).baseUrl ?? null };
    }
    if (kind === 'openrouter') {
      const c = this.decodeOpenRouterCredentials(enc);
      return {
        useCatalogNames: c.useCatalogNames !== false,
      };
    }
    if (kind === 'beget' || kind === 'doubleservers') {
      const c = this.decodeCredentials(enc);
      return { username: c.username ?? null };
    }
    if (kind === 'cloudflare' || kind === 'googlecloud' || kind === 'cloudru') {
      const c = this.decodeCredentials(enc);
      return {
        accountId: c.accountId ?? null,
        ...(kind === 'googlecloud' ? { projectName: c.projectName ?? null } : {}),
        // Cloud.ru keeps its Object Storage tenant in the generic project field of the form.
        ...(kind === 'cloudru' ? { projectName: c.tenantId ?? null } : {}),
      };
    }
    if (kind === 'hostbill' || kind === 'billmgr') {
      const c = this.decodeCredentials(enc);
      return { baseUrl: c.baseUrl ?? null, username: c.username ?? null };
    }
    if (kind === 'hostvds') {
      const c = this.decodeCredentials(enc);
      return { baseUrl: c.baseUrl ?? null, username: c.username ?? null, email: c.email ?? null };
    }
    if (kind === 'vkcloud') {
      // The form's generic account and project fields carry the OpenStack project ID and the PID.
      const c = this.decodeCredentials(enc);
      return {
        username: c.username ?? null,
        accountId: c.projectId ?? null,
        projectName: c.pid ?? null,
      };
    }
    return {};
  }

  private secretPresence(kind: string, enc: Uint8Array | null): Partial<ProviderAccountDto> {
    if (kind === 'manual' || !enc) {
      return {
        hasToken: false,
        hasPassword: false,
        hasTotpSecret: false,
        hasApiPassword: false,
        hasSecretKey: false,
        hasWebPassword: false,
      };
    }
    if (
      kind === 'timeweb' ||
      kind === 'ruvds' ||
      kind === 'hetzner' ||
      kind === 'hostkey' ||
      kind === 'netcup' ||
      kind === 'netlen' ||
      kind === 'vultr' ||
      kind === 'linode' ||
      kind === 'netangels' ||
      kind === 'stormwall' ||
      kind === 'hostup' ||
      kind === 'datapacket' ||
      kind === 'gcore' ||
      kind === 'nodehost' ||
      kind === 'akenai' ||
      kind === 'ultahost' ||
      kind === 'h2nexus' ||
      kind === 'senko' ||
      kind === '1cent' ||
      kind === 'gigahost'
    ) {
      return { hasToken: true };
    }
    if (kind === 'openrouter') {
      return { hasToken: Boolean(this.decodeOpenRouterCredentials(enc).token) };
    }
    if (kind === 'aeza') return { hasToken: Boolean(this.decodeAezaCredentials(enc).token) };
    if (kind === 'ishosting') {
      return { hasToken: Boolean(this.decodeIshostingCredentials(enc).token) };
    }
    const c = this.decodeCredentials(enc);
    if (kind === '4vps' || kind === 'vdsina' || kind === 'serverspace') {
      return { hasToken: Boolean(c.token) };
    }
    if (kind === 'cloudflare') return { hasToken: Boolean(c.apiToken) };
    if (kind === 'cloudru')
      return { hasToken: Boolean(c.token), hasSecretKey: Boolean(c.secretKey) };
    if (kind === 'googlecloud') return { hasToken: Boolean(c.token) };
    if (kind === 'porkbun') {
      return { hasToken: Boolean(c.apiKey), hasSecretKey: Boolean(c.secretApiKey) };
    }
    if (kind === 'spaceship') {
      return { hasToken: Boolean(c.apiKey), hasSecretKey: Boolean(c.apiSecret) };
    }
    if (kind === 'aws') {
      return { hasToken: Boolean(c.accessKeyId), hasSecretKey: Boolean(c.secretAccessKey) };
    }
    if (kind === 'yandex') {
      return { hasToken: Boolean(c.keyId && c.serviceAccountId && c.privateKey) };
    }
    if (kind === 'selectel' || kind === 'vkcloud') {
      return { hasPassword: Boolean(c.password) };
    }
    if (kind === 'hostvds') {
      return {
        hasPassword: Boolean(c.password),
        hasWebPassword: Boolean(c.webPassword),
        hasTotpSecret: Boolean(c.totpSecret),
      };
    }
    if (kind === 'billmgr' || kind === 'hostbill') {
      return { hasPassword: Boolean(c.password), hasTotpSecret: Boolean(c.totpSecret) };
    }
    if (kind === 'beget') {
      return {
        hasPassword: Boolean(c.password),
        hasTotpSecret: Boolean(c.totpSecret),
        hasApiPassword: Boolean(c.apiPassword),
      };
    }
    if (kind === 'tubehosting') return { hasToken: Boolean(this.tubeHostingApiKey(enc)) };
    if (kind === 'doubleservers') {
      return { hasPassword: Boolean(c.password), hasTotpSecret: Boolean(c.totpSecret) };
    }
    return { hasToken: true };
  }

  /** Decrypt stored secrets for an explicit reveal (edit form eye toggle). */
  reveal(kind: string, enc: Uint8Array | null): ProviderCredentialsReveal {
    if (!enc || kind === 'manual') return {};

    if (
      kind === 'timeweb' ||
      kind === 'ruvds' ||
      kind === 'hetzner' ||
      kind === 'hostkey' ||
      kind === 'netcup' ||
      kind === 'netlen' ||
      kind === 'vultr' ||
      kind === 'linode' ||
      kind === 'netangels' ||
      kind === 'stormwall' ||
      kind === 'hostup' ||
      kind === 'datapacket' ||
      kind === 'gcore' ||
      kind === 'nodehost' ||
      kind === 'akenai' ||
      kind === 'ultahost' ||
      kind === 'h2nexus' ||
      kind === 'senko' ||
      kind === '1cent' ||
      kind === 'gigahost'
    ) {
      const token = this.decryptRaw(enc);
      return token ? { token } : {};
    }

    if (kind === 'openrouter') {
      const token = this.decodeOpenRouterCredentials(enc).token;
      return token ? { token } : {};
    }

    if (kind === 'aeza') {
      const token = this.decodeAezaCredentials(enc).token;
      return token ? { token } : {};
    }

    if (kind === 'ishosting') {
      const token = this.decodeIshostingCredentials(enc).token;
      return token ? { token } : {};
    }

    const c = this.decodeCredentials(enc);
    if (kind === '4vps' || kind === 'vdsina' || kind === 'serverspace') {
      return c.token ? { token: c.token } : {};
    }
    if (kind === 'cloudru') {
      return {
        ...(c.token ? { token: c.token } : {}),
        ...(c.secretKey ? { secretKey: c.secretKey } : {}),
      };
    }
    if (kind === 'googlecloud') return c.token ? { token: c.token } : {};
    if (kind === 'cloudflare') {
      return c.apiToken ? { token: c.apiToken } : {};
    }
    if (kind === 'porkbun') {
      const out: ProviderCredentialsReveal = {};
      if (c.apiKey) out.token = c.apiKey;
      if (c.secretApiKey) out.secretKey = c.secretApiKey;
      return out;
    }
    if (kind === 'spaceship') {
      const out: ProviderCredentialsReveal = {};
      if (c.apiKey) out.token = c.apiKey;
      if (c.apiSecret) out.secretKey = c.apiSecret;
      return out;
    }
    if (kind === 'aws') {
      const out: ProviderCredentialsReveal = {};
      if (c.accessKeyId) out.token = c.accessKeyId;
      if (c.secretAccessKey) out.secretKey = c.secretAccessKey;
      return out;
    }
    if (kind === 'yandex') {
      if (!c.keyId || !c.serviceAccountId || !c.privateKey) return {};
      return {
        token: JSON.stringify(
          {
            id: c.keyId,
            service_account_id: c.serviceAccountId,
            private_key: c.privateKey,
          },
          null,
          2,
        ),
      };
    }
    if (kind === 'selectel' || kind === 'vkcloud') {
      return c.password ? { password: c.password } : {};
    }
    if (kind === 'hostvds') {
      const out: ProviderCredentialsReveal = {};
      if (c.password) out.password = c.password;
      if (c.webPassword) out.webPassword = c.webPassword;
      if (c.totpSecret) out.totpSecret = c.totpSecret;
      return out;
    }
    if (kind === 'billmgr' || kind === 'hostbill') {
      const out: ProviderCredentialsReveal = {};
      if (c.password) out.password = c.password;
      if (c.totpSecret) out.totpSecret = c.totpSecret;
      return out;
    }
    if (kind === 'beget') {
      const out: ProviderCredentialsReveal = {};
      if (c.password) out.password = c.password;
      if (c.totpSecret) out.totpSecret = c.totpSecret;
      if (c.apiPassword) out.apiPassword = c.apiPassword;
      return out;
    }
    if (kind === 'tubehosting') {
      const token = this.tubeHostingApiKey(enc);
      return token ? { token } : {};
    }
    if (kind === 'doubleservers') {
      const out: ProviderCredentialsReveal = {};
      if (c.password) out.password = c.password;
      if (c.totpSecret) out.totpSecret = c.totpSecret;
      return out;
    }
    const token = this.decryptRaw(enc);
    return token ? { token } : {};
  }

  // Encrypt creds for storage: timeweb/hetzner → raw token; hostbill/billmgr/selectel/4vps → JSON.
  // Merged onto existingEnc so a partial edit (e.g. only a TOTP secret) keeps the rest. Returns null
  // when nothing credential-related was supplied (update leaves creds intact).
  buildCredentials(
    kind: string,
    dto: {
      token?: string;
      baseUrl?: string;
      username?: string;
      password?: string;
      totpSecret?: string;
      accountId?: string;
      projectName?: string;
      panelId?: string;
      apiPassword?: string;
      secretKey?: string;
      email?: string;
      webPassword?: string;
      useCatalogNames?: boolean;
    },
    existingEnc?: Uint8Array | null,
  ): Uint8Array<ArrayBuffer> | null {
    if (kind === 'openrouter') {
      if (!dto.token && dto.useCatalogNames === undefined) {
        return null;
      }
      const base = this.decodeOpenRouterCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the OpenRouter Management API key');
      const creds: OpenRouterCredentials = {
        token,
        useCatalogNames:
          dto.useCatalogNames !== undefined ? dto.useCatalogNames : base.useCatalogNames !== false,
      };
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === '4vps') {
      // JSON { token, panelId? }; merge so a panel-id-only edit keeps the token.
      if (!dto.token && !dto.panelId) return null;
      const base = this.decodeCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the 4VPS API token');
      const creds: Record<string, string> = { token };
      const panelId = dto.panelId ?? base.panelId;
      if (panelId) creds.panelId = panelId;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'vdsina') {
      // JSON { token, baseUrl? }; merge so a base-url-only edit keeps the token. Two official
      // branches share one API; the base URL picks the branch and its billing currency
      // (.ru — RUB, .com — USD). Anything else would leak the token to a foreign host.
      if (!dto.token && !dto.baseUrl) return null;
      const base = this.decodeCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the VDSina API token');
      const creds: Record<string, string> = { token };
      const baseUrl = (dto.baseUrl ?? base.baseUrl)?.replace(/\/+$/, '');
      if (baseUrl && !VDSINA_BASE_URLS[baseUrl]) {
        throw new BadRequestException(
          'VDSina base URL must be https://userapi.vdsina.ru or https://userapi.vdsina.com',
        );
      }
      if (baseUrl) creds.baseUrl = baseUrl;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'serverspace') {
      // JSON { token, baseUrl? }; merge so a base-url-only edit keeps the key. The base URL picks
      // the regional site; anything else would leak the key to a foreign host.
      if (!dto.token && !dto.baseUrl) return null;
      const base = this.decodeCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the Serverspace API key');
      const creds: Record<string, string> = { token };
      const baseUrl = (dto.baseUrl ?? base.baseUrl)?.replace(/\/+$/, '');
      if (baseUrl && !SERVERSPACE_BASE_URLS.includes(baseUrl)) {
        throw new BadRequestException(
          `Serverspace base URL must be one of ${SERVERSPACE_BASE_URLS.join(', ')}`,
        );
      }
      if (baseUrl) creds.baseUrl = baseUrl;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'aeza') {
      // JSON { token, baseUrl? }; merge so a branch-only edit keeps the key. The .net and the
      // Russian .ru branches are separate accounts on an identical API — the base URL picks one,
      // and the allowlist keeps the key from reaching a foreign host.
      if (!dto.token && !dto.baseUrl) return null;
      const base = this.decodeAezaCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the Aeza API key');
      const creds: AezaCredentials = { token };
      const supplied = dto.baseUrl ?? base.baseUrl;
      if (supplied) {
        const baseUrl = normalizeAezaBaseUrl(supplied);
        if (!baseUrl) {
          throw new BadRequestException(`Aeza base URL must be ${AEZA_BASE_URLS.join(' or ')}`);
        }
        creds.baseUrl = baseUrl;
      }
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'ishosting') {
      // JSON { token, baseUrl? }; merge so a base-url-only edit keeps the token. The .com and .io
      // client areas are separate accounts on an identical API — the base URL picks one, and the
      // allowlist keeps the token from reaching a foreign host.
      if (!dto.token && !dto.baseUrl) return null;
      const base = this.decodeIshostingCredentials(existingEnc);
      const token = dto.token ?? base.token;
      if (!token) throw new BadRequestException('Provide the ishosting API token');
      const creds: IshostingCredentials = { token };
      const supplied = dto.baseUrl ?? base.baseUrl;
      if (supplied) {
        const baseUrl = normalizeIshostingBaseUrl(supplied);
        if (!baseUrl) {
          throw new BadRequestException(
            `ishosting base URL must be ${ISHOSTING_BASE_URLS.join(' or ')}`,
          );
        }
        creds.baseUrl = baseUrl;
      }
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'selectel') {
      // Keystone service user: JSON { accountId, username, password, projectName? }; merge edits.
      const supplied = dto.accountId || dto.username || dto.password || dto.projectName;
      if (!supplied) return null;
      const base = this.decodeCredentials(existingEnc);
      const accountId = dto.accountId ?? base.accountId;
      const username = dto.username ?? base.username;
      const password = dto.password ?? base.password;
      if (!accountId || !username || !password) {
        throw new BadRequestException('Provide the account number, username and password together');
      }
      const creds: Record<string, string> = { accountId, username, password };
      const projectName = dto.projectName ?? base.projectName;
      if (projectName) creds.projectName = projectName;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'vkcloud') {
      // Keystone user: JSON { username, password, projectId, pid? }; merge edits.
      if (!dto.username && !dto.password && !dto.accountId && !dto.projectName) return null;
      const base = this.decodeCredentials(existingEnc);
      const parsed = vkCloudCredentialsSchema.safeParse({
        username: dto.username ?? base.username,
        password: dto.password ?? base.password,
        projectId: dto.accountId ?? base.projectId,
        pid: dto.projectName ?? base.pid,
      });
      if (!parsed.success) {
        throw new BadRequestException('Provide the VK Cloud login, password and project ID');
      }
      return this.crypto.encrypt(JSON.stringify(parsed.data));
    }
    if (kind === 'hostvds') {
      // OpenStack user from the panel's API tab: JSON { username, password, baseUrl?, email?,
      // webPassword?, totpSecret? }; merge so a partial edit keeps the rest. Two brands share the
      // panel; the base URL picks one, and the allowlist keeps the passwords from reaching a
      // foreign host. The optional website sign-in adds the balance and the payment ledger.
      const supplied =
        dto.username ||
        dto.password ||
        dto.baseUrl ||
        dto.email ||
        dto.webPassword ||
        dto.totpSecret;
      if (!supplied) return null;
      const base = this.decodeCredentials(existingEnc);
      const username = dto.username ?? base.username;
      const password = dto.password ?? base.password;
      if (!username || !password) {
        throw new BadRequestException('Provide the HostVDS OpenStack login and password together');
      }
      const creds: Record<string, string> = { username, password };
      const email = dto.email ?? base.email;
      const webPassword = dto.webPassword ?? base.webPassword;
      if (Boolean(email) !== Boolean(webPassword)) {
        throw new BadRequestException('Provide the HostVDS website email and password together');
      }
      if (email && webPassword) Object.assign(creds, { email, webPassword });
      const totpSecret = dto.totpSecret ?? base.totpSecret;
      if (totpSecret && email) creds.totpSecret = totpSecret;
      const baseUrl = (dto.baseUrl ?? base.baseUrl)?.replace(/\/+$/, '');
      if (baseUrl && !HOSTVDS_BRANDS[baseUrl]) {
        throw new BadRequestException(
          `HostVDS base URL must be ${Object.keys(HOSTVDS_BRANDS).join(' or ')}`,
        );
      }
      if (baseUrl) creds.baseUrl = baseUrl;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'hostbill' || kind === 'billmgr') {
      const supportsTotp = kind === 'billmgr' || kind === 'hostbill';
      const supplied =
        dto.baseUrl || dto.username || dto.password || (supportsTotp && dto.totpSecret);
      if (!supplied) return null;

      const base = this.decodeCredentials(existingEnc);
      const baseUrl = dto.baseUrl ?? base.baseUrl;
      const username = dto.username ?? base.username;
      const password = dto.password ?? base.password;
      if (!baseUrl || !username || !password) {
        throw new BadRequestException('Provide baseUrl, username and password together');
      }
      const creds: Record<string, string> = { baseUrl, username, password };
      const totpSecret = supportsTotp ? (dto.totpSecret ?? base.totpSecret) : undefined;
      if (totpSecret) creds.totpSecret = totpSecret;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'beget') {
      // JSON { username (login), password, totpSecret?, apiPassword? }; merge so a partial edit
      // (e.g. adding only the API password) keeps the rest.
      const supplied = dto.username || dto.password || dto.totpSecret || dto.apiPassword;
      if (!supplied) return null;
      const base = this.decodeCredentials(existingEnc);
      const username = dto.username ?? base.username;
      const password = dto.password ?? base.password;
      if (!username || !password) {
        throw new BadRequestException('Provide the Beget account login and password together');
      }
      const creds: Record<string, string> = { username, password };
      const totpSecret = dto.totpSecret ?? base.totpSecret;
      if (totpSecret) creds.totpSecret = totpSecret;
      const apiPassword = dto.apiPassword ?? base.apiPassword;
      if (apiPassword) creds.apiPassword = apiPassword;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'doubleservers') {
      // JSON { username (email), password, totpSecret? }; merge so a partial edit works.
      const supplied = dto.username || dto.password || dto.totpSecret;
      if (!supplied) return null;
      const base = this.decodeCredentials(existingEnc);
      const username = dto.username ?? base.username;
      const password = dto.password ?? base.password;
      if (!username || !password) {
        throw new BadRequestException('Provide the Double Servers email and password together');
      }
      const creds: Record<string, string> = { username, password };
      const totpSecret = dto.totpSecret ?? base.totpSecret;
      if (totpSecret) creds.totpSecret = totpSecret;
      return this.crypto.encrypt(JSON.stringify(creds));
    }
    if (kind === 'cloudflare') {
      // JSON { accountId, apiToken }. `token` carries the API token. Merge so a partial edit works.
      if (!dto.accountId && !dto.token) return null;
      const base = this.decodeCredentials(existingEnc);
      const accountId = dto.accountId ?? base.accountId;
      const apiToken = dto.token ?? base.apiToken;
      if (!accountId || !apiToken) {
        throw new BadRequestException('Provide the Cloudflare account ID and API token together');
      }
      return this.crypto.encrypt(JSON.stringify({ accountId, apiToken }));
    }
    if (kind === 'porkbun') {
      // JSON { apiKey, secretApiKey }. `token` carries the API key. Merge so a partial edit works.
      if (!dto.token && !dto.secretKey) return null;
      const base = this.decodeCredentials(existingEnc);
      const apiKey = dto.token ?? base.apiKey;
      const secretApiKey = dto.secretKey ?? base.secretApiKey;
      if (!apiKey || !secretApiKey) {
        throw new BadRequestException('Provide both the Porkbun API key and secret key');
      }
      return this.crypto.encrypt(JSON.stringify({ apiKey, secretApiKey }));
    }
    if (kind === 'spaceship') {
      // JSON { apiKey, apiSecret }. `token` carries the API key. Merge so a partial edit works.
      if (!dto.token && !dto.secretKey) return null;
      const base = this.decodeCredentials(existingEnc);
      const apiKey = dto.token ?? base.apiKey;
      const apiSecret = dto.secretKey ?? base.apiSecret;
      if (!apiKey || !apiSecret) {
        throw new BadRequestException('Provide both the Spaceship API key and secret');
      }
      return this.crypto.encrypt(JSON.stringify({ apiKey, apiSecret }));
    }
    if (kind === 'cloudru') {
      if (existingEnc && !dto.accountId && !dto.token && !dto.secretKey && !dto.projectName) {
        return null;
      }
      const base = this.decodeCredentials(existingEnc);
      const parsed = cloudRuCredentialsSchema.safeParse({
        accountId: dto.accountId ?? base.accountId,
        token: dto.token ?? base.token,
        secretKey: dto.secretKey ?? base.secretKey,
        tenantId: dto.projectName ?? base.tenantId,
      });
      if (!parsed.success) {
        throw new BadRequestException('Provide the Cloud.ru agreement ID, key ID and key secret');
      }
      return this.crypto.encrypt(JSON.stringify(parsed.data));
    }
    if (kind === 'googlecloud') {
      if (!dto.accountId && !dto.token && !dto.projectName) return null;
      const base = this.decodeCredentials(existingEnc);
      const parsed = googleCloudCredentialsSchema.safeParse({
        accountId: dto.accountId ?? base.accountId,
        projectName: dto.projectName ?? base.projectName,
        token: dto.token ?? base.token,
      });
      if (!parsed.success) {
        throw new BadRequestException(
          'Provide a valid BigQuery billing export table and Google Cloud service account JSON key',
        );
      }
      return this.crypto.encrypt(
        JSON.stringify({
          accountId: parsed.data.accountId,
          projectName: parsed.data.projectName,
          token: JSON.stringify(parsed.data.token),
        }),
      );
    }
    if (kind === 'aws') {
      if (!dto.token && !dto.secretKey) return null;
      const base = this.decodeCredentials(existingEnc);
      const accessKeyId = dto.token ?? base.accessKeyId;
      const secretAccessKey = dto.secretKey ?? base.secretAccessKey;
      if (!accessKeyId || !secretAccessKey) {
        throw new BadRequestException('Provide both the AWS access key ID and secret access key');
      }
      return this.crypto.encrypt(JSON.stringify({ accessKeyId, secretAccessKey }));
    }
    if (kind === 'yandex') {
      // `token` carries the service-account authorized key (JSON); parse it into { keyId,
      // serviceAccountId, privateKey }. Scope (folders, billing account) is auto-resolved, never
      // stored. Nothing to merge — an edit without a new key leaves the stored one intact.
      if (!dto.token) return null;
      const key = this.parseYandexKey(dto.token);
      if (!key.keyId || !key.serviceAccountId || !key.privateKey) {
        throw new BadRequestException(
          'Provide the Yandex Cloud service account authorized key (JSON)',
        );
      }
      return this.crypto.encrypt(JSON.stringify(key));
    }
    if (kind !== 'manual' && dto.token) return this.crypto.encrypt(dto.token);
    return null;
  }

  /** Auth part of the Yandex credentials from a freshly entered authorized key (create flow). */
  yandexCredsFromKey(raw: string): YandexCredentials {
    const key = this.parseYandexKey(raw);
    if (!key.keyId || !key.serviceAccountId || !key.privateKey) {
      throw new BadRequestException(
        'Provide the Yandex Cloud service account authorized key (JSON)',
      );
    }
    return {
      keyId: key.keyId,
      serviceAccountId: key.serviceAccountId,
      privateKey: key.privateKey,
    };
  }

  /** Auth part of the Yandex credentials stored on an account (edit flow). */
  yandexCredsFromStored(enc: Uint8Array | null): YandexCredentials {
    const c = this.decodeCredentials(enc);
    if (!c.keyId || !c.serviceAccountId || !c.privateKey) {
      throw new BadRequestException('Stored Yandex credentials are incomplete');
    }
    return {
      keyId: c.keyId,
      serviceAccountId: c.serviceAccountId,
      privateKey: c.privateKey,
    };
  }

  /** Parse a Yandex Cloud authorized-key JSON into the fields we sign the JWT with. */
  private parseYandexKey(raw: string): {
    keyId?: string;
    serviceAccountId?: string;
    privateKey?: string;
  } {
    let obj: { id?: string; service_account_id?: string; private_key?: string };
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new BadRequestException('Yandex Cloud authorized key must be the JSON key file');
    }
    if (!obj.id || !obj.service_account_id || !obj.private_key) {
      throw new BadRequestException(
        'Yandex Cloud authorized key is missing id, service_account_id or private_key',
      );
    }
    return { keyId: obj.id, serviceAccountId: obj.service_account_id, privateKey: obj.private_key };
  }

  /** Decrypt the stored JSON credentials (hostbill/billmgr), or {} if none/unparseable. */
  private decodeCredentials(enc?: Uint8Array | null): Record<string, string> {
    if (!enc) return {};
    try {
      return JSON.parse(this.crypto.decrypt(enc)) as Record<string, string>;
    } catch {
      return {};
    }
  }

  /**
   * Aeza credentials: JSON { token, baseUrl? }, or the bare API key for providers saved before the
   * branch field existed — hence its own decoder instead of `decodeCredentials`.
   */
  private decodeAezaCredentials(enc?: Uint8Array | null): Partial<AezaCredentials> {
    if (!enc) return {};
    const raw = this.decryptRaw(enc);
    return raw ? parseAezaCredentials(raw) : {};
  }

  /**
   * ishosting credentials: JSON { token, baseUrl? }, or the bare API token for providers saved
   * before the base URL field existed.
   */
  private decodeIshostingCredentials(enc?: Uint8Array | null): Partial<IshostingCredentials> {
    if (!enc) return {};
    const raw = this.decryptRaw(enc);
    return raw ? parseIshostingCredentials(raw) : {};
  }

  private decodeOpenRouterCredentials(enc?: Uint8Array | null): Partial<OpenRouterCredentials> {
    if (!enc) return {};
    const raw = this.decryptRaw(enc);
    return raw ? parseOpenRouterCredentials(raw) : {};
  }

  /** The stored Tube-Hosting API key, or null for an account that still holds the panel login. */
  private tubeHostingApiKey(enc: Uint8Array): string | null {
    const raw = this.decryptRaw(enc);
    const creds = raw ? parseTubeHostingCredentials(raw) : null;
    return creds && 'apiKey' in creds ? creds.apiKey : null;
  }

  private decryptRaw(enc: Uint8Array): string | null {
    try {
      const raw = this.crypto.decrypt(enc);
      return raw || null;
    } catch {
      return null;
    }
  }
}
