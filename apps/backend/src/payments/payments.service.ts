import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CollapsedPayments, PaginatedPayments, Payment as PaymentDto } from '@infra/shared';
import { PaymentsRepository } from '@repositories/payments/payments.repository';
import { ProviderAccountsRepository } from '@repositories/provider-accounts/provider-accounts.repository';
import { ServicesRepository } from '@repositories/services/services.repository';
import { collapseCharges } from '@common/charge-groups';
import { mapPayment } from '@common/mappers';
import { resolveAccountOwner } from '../services/account-owner';
import { CreatePaymentDto, PaymentQueryDto, UpdatePaymentDto } from './dto/payment.dto';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly payments: PaymentsRepository,
    private readonly accounts: ProviderAccountsRepository,
    private readonly services: ServicesRepository,
  ) {}

  async list(query: PaymentQueryDto): Promise<PaginatedPayments | CollapsedPayments> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    if (query.collapseCharges) {
      // shortcut: groups are built in memory over every matching row (~2k in practice); move the
      // grouping into SQL if the ledger grows to hundreds of thousands of rows.
      const rows = collapseCharges(await this.payments.listFiltered(query));
      return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
    }
    const { rows, total } = await this.payments.listPaginated(query, page, pageSize);
    return { items: rows.map(mapPayment), total };
  }

  async create(dto: CreatePaymentDto): Promise<PaymentDto> {
    const owner = await resolveAccountOwner(this.accounts, dto);
    if (dto.serviceUuid) await this.ensureService(dto.serviceUuid);
    const p = await this.payments.create({
      ...owner,
      serviceUuid: dto.serviceUuid ?? null,
      amount: dto.amount,
      currency: dto.currency,
      description: dto.description ?? null,
      paymentDate: new Date(dto.paymentDate),
      type: dto.type ?? 'topup',
    });
    return mapPayment(p);
  }

  async update(uuid: string, dto: UpdatePaymentDto): Promise<PaymentDto> {
    const found = await this.payments.findExternalId(uuid);
    if (!found) throw new NotFoundException('Payment not found');
    // Sync rewrites the description of imported payments, so an edit there would not stick.
    if (dto.description !== undefined && found.externalId !== null) {
      throw new BadRequestException('Only manual payments have an editable description');
    }
    const description = dto.description === undefined ? undefined : dto.description?.trim() || null;
    return mapPayment(
      await this.payments.update(uuid, { amountOverride: dto.amountOverride, description }),
    );
  }

  async remove(uuid: string): Promise<void> {
    if (!(await this.payments.exists(uuid))) throw new NotFoundException('Payment not found');
    await this.payments.delete(uuid);
  }

  private async ensureService(uuid: string): Promise<void> {
    if (!(await this.services.exists(uuid))) throw new NotFoundException('Service not found');
  }
}
