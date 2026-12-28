import type { Service } from '@infra/shared';
import {
  IconBan,
  IconCalendarPlus,
  IconLoader2,
  IconPlayerPlay,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

interface ServicesBulkBarProps {
  selected: Service[];
  isBusy: boolean;
  onRenew: () => void;
  onSetActive: (isActive: boolean) => void;
  onDelete: () => void;
  onClear: () => void;
}

/** Actions for the ticked services; sticks to the bottom of the viewport under a long table. */
export function ServicesBulkBar({
  selected,
  isBusy,
  onRenew,
  onSetActive,
  onDelete,
  onClear,
}: ServicesBulkBarProps) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t('services.bulk.label')}
      className="sticky bottom-4 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1.5 rounded-xl bg-popover p-2 pl-4 shadow-md"
    >
      <span aria-live="polite" className="mr-2 flex items-center gap-2 text-sm text-ink-2">
        {t('services.bulk.selected', { n: selected.length })}
        {isBusy && <IconLoader2 className="size-4 animate-spin" />}
      </span>
      <Button
        size="sm"
        onClick={onRenew}
        disabled={isBusy || !selected.some((s) => s.nextBillingAt)}
      >
        <IconCalendarPlus className="size-4" />
        {t('services.bulk.renew')}
      </Button>
      {selected.some((s) => !s.isActive) && (
        <Button variant="ghost" size="sm" onClick={() => onSetActive(true)} disabled={isBusy}>
          <IconPlayerPlay className="size-4" />
          {t('services.detail.enable')}
        </Button>
      )}
      {selected.some((s) => s.isActive) && (
        <Button variant="ghost" size="sm" onClick={() => onSetActive(false)} disabled={isBusy}>
          <IconBan className="size-4" />
          {t('services.detail.disable')}
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={onDelete} disabled={isBusy}>
        <IconTrash className="size-4" />
        {t('common.delete')}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onClear}
        disabled={isBusy}
        aria-label={t('services.bulk.clear')}
      >
        <IconX className="size-4" />
      </Button>
    </section>
  );
}
