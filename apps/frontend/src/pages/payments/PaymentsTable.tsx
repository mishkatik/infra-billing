import type { Payment, PaymentChargeGroup, Service } from '@infra/shared';
import { IconChevronDown, IconChevronRight, IconPencil, IconTrash } from '@tabler/icons-react';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { CardHeadRow } from '@/components/ink/CardHeadRow';
import { CountryFlag } from '@/components/CountryFlag';
import { EntityLabel } from '@/components/EntityLabel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  LOCATED_TYPES,
  ServiceTypeIcon,
  serviceTypeMarker,
  serviceTypeMarkerBg,
  serviceTypeModel,
} from '@/pages/services/ServiceTypeIcon';
import { providerFavicon } from '@/utils/favicon';
import { type AccountRef, accountDisplayName } from '@/utils/providerState';
import { formatDateShort, formatMoney, truncate } from '@/utils/format';

const SERVICE_NAME_MAX_LENGTH = 40;

interface PaymentsTableProps {
  payments: (Payment | PaymentChargeGroup)[];
  isLoading: boolean;
  total: number;
  accountOf: (accountUuid: string) => AccountRef | undefined;
  serviceOf: (uuid: string) => Service | undefined;
  onEdit: (payment: Payment) => void;
  onDelete: (uuid: string) => void;
}

type RowProps = Omit<PaymentsTableProps, 'payments' | 'isLoading' | 'total'>;

// Same lead as the services table (flag for located types, type icon otherwise); links to the
// service card through the ?selected= deep link.
function ServiceLabel({ service }: { service: Service }) {
  const name =
    service.name.length > SERVICE_NAME_MAX_LENGTH ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span>{truncate(service.name, SERVICE_NAME_MAX_LENGTH)}</span>
        </TooltipTrigger>
        <TooltipContent>{service.name}</TooltipContent>
      </Tooltip>
    ) : (
      <span>{service.name}</span>
    );
  return (
    <Link
      to={`/services?selected=${service.uuid}`}
      className={cn(
        'inline-flex items-center gap-1.5 hover:underline',
        !service.isActive && 'opacity-50',
      )}
    >
      <span className="inline-flex shrink-0">
        {LOCATED_TYPES.has(service.type) ? (
          <CountryFlag code={service.countryCode} />
        ) : (
          <ServiceTypeIcon
            type={service.type}
            model={serviceTypeModel(service.meta)}
            marker={serviceTypeMarker(service.meta)}
            markerBg={serviceTypeMarkerBg(service.meta)}
          />
        )}
      </span>
      {name}
    </Link>
  );
}

function ProviderCell({
  accountUuid,
  accountOf,
}: Pick<RowProps, 'accountOf'> & { accountUuid: string }) {
  const { t } = useTranslation();
  const ref = accountOf(accountUuid);
  const provider = ref?.provider;
  return (
    <TableCell>
      <EntityLabel
        name={ref ? accountDisplayName(ref.provider, ref.account, t('common.accountMain')) : ''}
        src={providerFavicon(provider)}
        iconName={provider?.iconName}
        iconBg={provider?.iconBg}
      />
    </TableCell>
  );
}

function ServiceCell({
  serviceUuid,
  serviceOf,
}: Pick<RowProps, 'serviceOf'> & { serviceUuid: string | null }) {
  const { t } = useTranslation();
  const service = serviceUuid ? serviceOf(serviceUuid) : undefined;
  return (
    <TableCell>
      {/* An attributed payment stays blank until the services list loads. */}
      {serviceUuid === null ? (
        <span className="text-ink-3">{t('common.none')}</span>
      ) : (
        service && <ServiceLabel service={service} />
      )}
    </TableCell>
  );
}

function PaymentRow({
  p,
  nested,
  accountOf,
  serviceOf,
  onEdit,
  onDelete,
}: RowProps & { p: Payment; nested?: boolean }) {
  const { t } = useTranslation();
  return (
    <TableRow className={cn(nested && 'bg-muted/40')}>
      <TableCell className={nested ? 'pl-12' : 'pl-6'}>{formatDateShort(p.paymentDate)}</TableCell>
      <ProviderCell accountUuid={p.accountUuid} accountOf={accountOf} />
      <ServiceCell serviceUuid={p.serviceUuid} serviceOf={serviceOf} />
      <TableCell>
        <Badge variant="secondary">
          {p.type === 'charge' ? t('payments.typeCharge') : t('payments.typeTopup')}
        </Badge>
      </TableCell>
      <TableCell className="text-right">
        {p.amountOverride === null ? (
          formatMoney(p.amount, p.currency)
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-1">
                <IconPencil className="size-3.5 text-ink-3" stroke={1.5} />
                {formatMoney(p.amountOverride, p.currency)}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t('payments.amountRecorded', {
                amount: formatMoney(p.amount, p.currency),
              })}
            </TooltipContent>
          </Tooltip>
        )}
      </TableCell>
      <TableCell className="text-[13px] text-ink-2">
        {p.externalId != null ? (
          <span title={p.externalId}>{t('payments.sourceAuto')}</span>
        ) : (
          t('payments.sourceManual')
        )}
      </TableCell>
      <TableCell className="text-ink-2">
        {p.description ? (
          <span className="block max-w-[280px] truncate" title={p.description}>
            {p.description}
          </span>
        ) : (
          <span className="text-ink-3">{t('common.none')}</span>
        )}
      </TableCell>
      <TableCell className="pr-6">
        <div className="flex justify-end gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-ink-3 hover:text-foreground"
            aria-label={t('payments.editAmountTitle')}
            onClick={() => onEdit(p)}
          >
            <IconPencil />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-ink-3 hover:bg-fail-bg hover:text-destructive"
            aria-label={t('common.delete')}
            onClick={() => onDelete(p.uuid)}
          >
            <IconTrash />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

// A month of daily charges of one service as one row; the chevron unfolds the charges themselves.
function GroupRows({ group, ...rest }: RowProps & { group: PaymentChargeGroup }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const Chevron = open ? IconChevronDown : IconChevronRight;
  return (
    <>
      <TableRow className="cursor-pointer" onClick={() => setOpen(!open)}>
        <TableCell className="pl-6">
          <button
            type="button"
            className="inline-flex items-center gap-1.5"
            aria-expanded={open}
            aria-label={t(open ? 'payments.collapseGroup' : 'payments.expandGroup')}
          >
            <Chevron className="-ml-1 size-4 text-ink-3" stroke={1.5} />
            {dayjs(`${group.month}-01`).format('MMMM YYYY')}
          </button>
        </TableCell>
        <ProviderCell accountUuid={group.accountUuid} accountOf={rest.accountOf} />
        <ServiceCell serviceUuid={group.serviceUuid} serviceOf={rest.serviceOf} />
        <TableCell>
          <Badge variant="secondary">{t('payments.typeCharge')}</Badge>
        </TableCell>
        <TableCell className="text-right">{formatMoney(group.amount, group.currency)}</TableCell>
        <TableCell />
        <TableCell className="text-ink-2">
          {t('payments.groupCount', { count: group.count })}
        </TableCell>
        <TableCell className="pr-6" />
      </TableRow>
      {open && group.items.map((p) => <PaymentRow key={p.uuid} p={p} nested {...rest} />)}
    </>
  );
}

export function PaymentsTable({ payments, isLoading, total, ...rest }: PaymentsTableProps) {
  const { t } = useTranslation();
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeadRow title={t('payments.title')} count={total} />
      <div className="overflow-x-auto">
        <Table className="min-w-[960px]">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-6">{t('payments.colDate')}</TableHead>
              <TableHead>{t('payments.colProvider')}</TableHead>
              <TableHead>{t('payments.colService')}</TableHead>
              <TableHead>{t('payments.colType')}</TableHead>
              <TableHead className="text-right">{t('payments.colAmount')}</TableHead>
              <TableHead>{t('payments.colSource')}</TableHead>
              <TableHead>{t('payments.colDescription')}</TableHead>
              <TableHead className="w-16 pr-6" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {payments.map((row) =>
              'count' in row ? (
                <GroupRows
                  key={`${row.accountUuid}:${row.serviceUuid}:${row.month}:${row.currency}`}
                  group={row}
                  {...rest}
                />
              ) : (
                <PaymentRow key={row.uuid} p={row} {...rest} />
              ),
            )}
            {!isLoading && total === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={8} className="py-6 text-center text-ink-2">
                  {t('payments.empty')}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}
