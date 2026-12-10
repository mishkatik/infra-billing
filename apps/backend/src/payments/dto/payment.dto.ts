import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  createPaymentSchema,
  paginatedPaymentsSchema,
  paymentSchema,
  paymentTypeSchema,
  updatePaymentSchema,
  uuidSchema,
} from '@infra/shared';

export class CreatePaymentDto extends createZodDto(createPaymentSchema) {}

export class UpdatePaymentDto extends createZodDto(updatePaymentSchema) {}

export class PaymentDto extends createZodDto(paymentSchema) {}

export class PaginatedPaymentsDto extends createZodDto(paginatedPaymentsSchema) {}

// Parse ISO date/datetime query strings into Date while keeping JSON Schema input type as string.
const queryDateSchema = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date')
  .transform((v) => new Date(v));

export const paymentQuerySchema = z.object({
  providerUuid: uuidSchema.optional().describe('Only payments to this provider'),
  accountUuid: uuidSchema.optional().describe('Only payments on this account'),
  serviceUuid: uuidSchema.optional().describe('Only payments for this service'),
  type: paymentTypeSchema.optional().describe('Only top-ups (topup) or only charges (charge)'),
  from: queryDateSchema.optional().describe('Payment date on or after (ISO 8601)'),
  to: queryDateSchema.optional().describe('Payment date on or before (ISO 8601)'),
  collapseCharges: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true')
    .describe(
      'Fold 3+ charges of one service in one UTC month into a group row (count, amount, items)',
    ),
  page: z.coerce.number().int().min(1).default(1).describe('Page number, from 1'),
  pageSize: z.coerce.number().int().min(1).max(200).default(50).describe('Page size'),
});
export class PaymentQueryDto extends createZodDto(paymentQuerySchema) {}
