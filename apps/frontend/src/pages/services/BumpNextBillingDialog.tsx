import type { Service } from '@infra/shared';
import { useRef } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatCost, formatDateShort } from '@/utils/format';
import { sumMoney } from '@/utils/money';

interface BumpNextBillingDialogProps {
  /** Services to renew; null when closed. Those without a billing date are skipped. */
  services: Service[] | null;
  /** ISO of the bumped date (one period step ahead). */
  nextDateOf: (s: Service) => string | undefined;
  isPending: boolean;
  onConfirm: (withPayment: boolean) => void;
  onClose: () => void;
}

export function BumpNextBillingDialog({
  services,
  nextDateOf,
  isPending,
  onConfirm,
  onClose,
}: BumpNextBillingDialogProps) {
  const { t } = useTranslation();
  // The parent nulls `services` on close while the dialog is still fading out; keep showing the
  // last one so the text doesn't vanish and the box doesn't shrink mid-animation.
  const last = useRef(services);
  if (services) last.current = services;
  const shown = last.current ?? [];
  const dated = shown.filter((s) => s.nextBillingAt);
  const skipped = shown.length - dated.length;
  const [single] = shown.length === 1 ? dated : [];
  const totals = [...new Set(dated.map((s) => s.currency))]
    .map((currency) =>
      formatCost(
        sumMoney(dated.filter((s) => s.currency === currency).map((s) => s.cost)),
        currency,
      ),
    )
    .join(' + ');

  return (
    <Dialog open={!!services} onOpenChange={(o) => !o && !isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('services.bumpTitle')}</DialogTitle>
          <DialogDescription>
            {single ? (
              <Trans
                i18nKey="services.bumpText"
                values={{
                  date: formatDateShort(nextDateOf(single)),
                  amount: formatCost(single.cost, single.currency),
                }}
                components={{ mono: <span className="text-foreground" /> }}
              />
            ) : (
              <Trans
                i18nKey="services.bulk.renewText"
                values={{ amount: totals }}
                components={{ mono: <span className="text-foreground" /> }}
              />
            )}
          </DialogDescription>
        </DialogHeader>
        {!single && (
          <ul className="max-h-64 overflow-y-auto rounded-lg bg-background px-4 py-1 text-sm">
            {dated.map((s) => (
              <li key={s.uuid} className="border-b border-hairline py-2 last:border-0">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate" title={s.name}>
                    {s.name}
                  </span>
                  <span className="shrink-0">{formatCost(s.cost, s.currency)}</span>
                </span>
                <span className="block text-[13px] text-ink-2">
                  {formatDateShort(s.nextBillingAt)} → {formatDateShort(nextDateOf(s))}
                </span>
              </li>
            ))}
          </ul>
        )}
        {skipped > 0 && (
          <p className="text-[13px] text-ink-2">
            {t('services.bulk.renewSkipped', { n: skipped })}
          </p>
        )}
        <DialogFooter className="flex-row flex-wrap gap-1.5 sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={isPending}>
            {t('common.cancel')}
          </Button>
          <Button variant="outline" onClick={() => onConfirm(false)} disabled={isPending}>
            {t('services.bumpOnly')}
          </Button>
          <Button onClick={() => onConfirm(true)} disabled={isPending}>
            {t('services.bumpWithPayment')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
