import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CollapsedPayments,
  CreatePayment,
  PaginatedPayments,
  Payment,
  PaymentType,
  UpdatePayment,
} from '@infra/shared';
import { api } from './client';
import { API_PATH, isoDateSchema, paymentTypeSchema, uuidSchema } from '@infra/shared';

export interface PaymentFilter {
  providerUuid?: string;
  serviceUuid?: string;
  type?: PaymentType;
  from?: string;
  to?: string;
}

/**
 * Validate a filter read back from localStorage with the same schemas the API enforces; malformed
 * fields are dropped. serviceUuid is never restored — the filter bar doesn't set it.
 */
export function parsePaymentFilter(raw: unknown): PaymentFilter | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const f: PaymentFilter = {};
  const provider = uuidSchema.safeParse(o.providerUuid);
  if (provider.success) f.providerUuid = provider.data;
  const type = paymentTypeSchema.safeParse(o.type);
  if (type.success) f.type = type.data;
  const from = isoDateSchema.safeParse(o.from);
  if (from.success) f.from = from.data;
  const to = isoDateSchema.safeParse(o.to);
  if (to.success) f.to = to.data;
  return f;
}

interface UsePaymentsOpts {
  page?: number;
  pageSize?: number;
  enabled?: boolean;
}

export function usePayments(filter: PaymentFilter = {}, opts: UsePaymentsOpts = {}) {
  const { page = 1, pageSize = 50, enabled = true } = opts;
  return useQuery({
    enabled,
    queryKey: ['payments', filter, page, pageSize],
    // Switching a filter or page keeps the current rows until the new ones arrive (no blank flash).
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await api.get<PaginatedPayments>(API_PATH.PAYMENTS.ROOT, {
          params: paymentParams(filter, page, pageSize),
        })
      ).data,
  });
}

/** Payments page rows: with `collapse`, daily charges come folded into monthly groups. */
export function usePaymentRows(
  filter: PaymentFilter,
  page: number,
  pageSize: number,
  collapse: boolean,
) {
  return useQuery({
    queryKey: ['payments', filter, page, pageSize, collapse],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const params = paymentParams(filter, page, pageSize);
      if (collapse) params.collapseCharges = 'true';
      return (await api.get<CollapsedPayments>(API_PATH.PAYMENTS.ROOT, { params })).data;
    },
  });
}

function paymentParams(filter: PaymentFilter, page: number, pageSize: number) {
  const params: Record<string, string> = { page: String(page), pageSize: String(pageSize) };
  if (filter.providerUuid) params.providerUuid = filter.providerUuid;
  if (filter.serviceUuid) params.serviceUuid = filter.serviceUuid;
  if (filter.type) params.type = filter.type;
  if (filter.from) params.from = filter.from;
  if (filter.to) params.to = filter.to;
  return params;
}

export function useCreatePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (dto: CreatePayment) =>
      (await api.post<Payment>(API_PATH.PAYMENTS.ROOT, dto)).data,
    // ['services'] too: paymentsCount on the services list depends on payments; ['analytics'] for
    // the paid-this-month figures.
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payments'] });
      qc.invalidateQueries({ queryKey: ['services'] });
      qc.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}

export function useUpdatePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ uuid, ...dto }: UpdatePayment & { uuid: string }) =>
      (await api.patch<Payment>(API_PATH.PAYMENTS.BY_ID(uuid), dto)).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payments'] });
      qc.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}

export function useDeletePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (uuid: string) => {
      await api.delete(API_PATH.PAYMENTS.BY_ID(uuid));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payments'] });
      qc.invalidateQueries({ queryKey: ['services'] });
      qc.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}
