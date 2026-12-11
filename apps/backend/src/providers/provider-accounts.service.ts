import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import {
  DuplicatePayments,
  ProviderAccount as ProviderAccountDto,
  ProviderCredentialsReveal,
  RemoveDuplicatePaymentsResult,
  TestProviderCredentialsResult,
} from '@infra/shared';
import { withProxy } from '@connectors/common/http';
import { ConnectorFactory } from '@connectors/connector.factory';
import { PaymentsRepository } from '@repositories/payments/payments.repository';
import { ProviderAccountsRepository } from '@repositories/provider-accounts/provider-accounts.repository';
import { matchDuplicatePayments } from '@common/duplicate-payments';
import { mapPayment, mapProviderAccount } from '@common/mappers';
import { CryptoService } from '../crypto/crypto.service';
import { ProviderCredentialsService } from './provider-credentials.service';
import { labelTaken } from './provider-rules';
import { TestProviderCredentialsDto, UpdateProviderAccountDto } from './dto/provider-account.dto';

// Cap dry-run credential verification so a slow or hanging hoster API cannot tie up the handler.
const TEST_CREDENTIALS_TIMEOUT_MS = 20_000;

@Injectable()
export class ProviderAccountsService {
  constructor(
    private readonly accounts: ProviderAccountsRepository,
    private readonly credentials: ProviderCredentialsService,
    private readonly payments: PaymentsRepository,
    private readonly crypto: CryptoService,
    private readonly connectors: ConnectorFactory,
  ) {}

  async update(uuid: string, dto: UpdateProviderAccountDto): Promise<ProviderAccountDto> {
    const existing = await this.accounts.findByUuid(uuid);
    if (!existing) throw new NotFoundException('Account not found');
    const { kind } = existing.provider;
    const data: Prisma.ProviderAccountUpdateInput = {};
    if (dto.label !== undefined && dto.label !== existing.label) {
      const siblings = await this.accounts.listByProvider(existing.providerUuid);
      if (labelTaken(siblings, dto.label, uuid)) {
        throw new ConflictException('This provider already has an account with that label');
      }
      data.label = dto.label;
    }
    if (dto.isEnabled !== undefined) data.isEnabled = dto.isEnabled;
    if (dto.isPostpaid !== undefined) data.isPostpaid = dto.isPostpaid;
    if (dto.proxyUrl !== undefined) data.proxyUrl = dto.proxyUrl || null;
    if (dto.vaultUrl !== undefined) data.vaultUrl = dto.vaultUrl || null;
    // Merge onto existing credentials so a partial edit works, e.g. adding only a TOTP
    // secret to an existing BILLmanager account without re-entering the password.
    const creds = this.credentials.buildCredentials(kind, dto, existing.credentialsEnc);
    if (creds !== null) {
      if (dto.validateBeforeSave && kind !== 'manual') {
        const effectiveProxy =
          dto.proxyUrl !== undefined ? dto.proxyUrl || null : existing.proxyUrl;
        const check = await this.probeCredentials(kind, creds, effectiveProxy);
        if (!check.ok) {
          throw new BadRequestException(
            `Credential verification failed: ${check.error ?? 'provider rejected credentials'}`,
          );
        }
      }
      data.credentialsEnc = creds;
    }
    const a = await this.accounts.update(uuid, data);
    return mapProviderAccount(a, this.credentials.hints(kind, a.credentialsEnc));
  }

  /**
   * Dry-run verify stored or candidate credentials against the provider's connector without
   * persisting anything. Merges supplied fields onto stored credentials just like `update`.
   */
  async testCredentials(
    uuid: string,
    dto: TestProviderCredentialsDto,
  ): Promise<TestProviderCredentialsResult> {
    const existing = await this.accounts.findByUuid(uuid);
    if (!existing) throw new NotFoundException('Account not found');
    const { kind } = existing.provider;
    if (kind === 'manual') {
      throw new BadRequestException('Manual providers do not have API credentials to test');
    }
    const candidate =
      this.credentials.buildCredentials(kind, dto, existing.credentialsEnc) ??
      existing.credentialsEnc;
    if (!candidate) {
      throw new BadRequestException('No credentials configured for this account');
    }
    const effectiveProxy = dto.proxyUrl !== undefined ? dto.proxyUrl || null : existing.proxyUrl;
    return this.probeCredentials(kind, candidate, effectiveProxy);
  }

  private async probeCredentials(
    kind: string,
    credentialsEnc: Uint8Array,
    proxyUrl: string | null,
  ): Promise<TestProviderCredentialsResult> {
    const rawSecret = this.crypto.decrypt(credentialsEnc);
    const connector = this.connectors.create(kind, rawSecret);
    try {
      const account = await withProxy(proxyUrl, () =>
        connector.fetchAccount(AbortSignal.timeout(TEST_CREDENTIALS_TIMEOUT_MS)),
      );
      return {
        ok: true,
        balance: account.balance ? account.balance.toFixed(2) : null,
        currency: account.currency || null,
        error: null,
      };
    } catch (e) {
      return {
        ok: false,
        balance: null,
        currency: null,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** A provider always keeps at least one account; removing the last one means deleting it. */
  async remove(uuid: string): Promise<void> {
    const existing = await this.accounts.findByUuid(uuid);
    if (!existing) throw new NotFoundException('Account not found');
    if (!(await this.accounts.deleteUnlessLast(uuid, existing.providerUuid))) {
      throw new ConflictException('Cannot delete the only account; delete the provider instead');
    }
  }

  /** Manual payments of the account that an import has since brought in too. */
  async duplicatePayments(uuid: string): Promise<DuplicatePayments> {
    const pairs = await this.matchDuplicates(uuid);
    return {
      items: pairs.map((p) => ({ manual: mapPayment(p.manual), imported: mapPayment(p.imported) })),
    };
  }

  /**
   * Remove the chosen manual duplicates. Matching runs again, so only payments that still pair
   * with an imported one go, whatever uuids the client sends.
   */
  async removeDuplicatePayments(
    uuid: string,
    paymentUuids: string[],
  ): Promise<RemoveDuplicatePaymentsResult> {
    const chosen = new Set(paymentUuids);
    const duplicates = (await this.matchDuplicates(uuid))
      .map((p) => p.manual.uuid)
      .filter((id) => chosen.has(id));
    if (duplicates.length === 0) return { deleted: 0 };
    return { deleted: await this.payments.deleteManual(uuid, duplicates) };
  }

  private async matchDuplicates(uuid: string) {
    if (!(await this.accounts.findByUuid(uuid))) throw new NotFoundException('Account not found');
    const [manual, imported] = await Promise.all([
      this.payments.listForAccount(uuid, 'manual'),
      this.payments.listForAccount(uuid, 'imported'),
    ]);
    return matchDuplicatePayments(manual, imported);
  }

  /** Decrypt stored secrets for an explicit reveal (edit form eye toggle). */
  async revealCredentials(uuid: string): Promise<ProviderCredentialsReveal> {
    const existing = await this.accounts.findCredentials(uuid);
    if (!existing) throw new NotFoundException('Account not found');
    return this.credentials.reveal(existing.provider.kind, existing.credentialsEnc);
  }
}
