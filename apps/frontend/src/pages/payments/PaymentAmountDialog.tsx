import { moneySchema, type Payment } from '@infra/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatMoney, trimMoney } from '@/utils/format';

interface PaymentAmountDialogProps {
  payment: Payment | null;
  isPending: boolean;
  onSave: (amountOverride: string | null) => void;
  onClose: () => void;
}

export function PaymentAmountDialog({
  payment,
  isPending,
  onSave,
  onClose,
}: PaymentAmountDialogProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [error, setError] = useState(false);
  // Keep the last payment while the dialog fades out after the parent nulls it.
  const last = useRef(payment);
  if (payment && payment !== last.current) {
    last.current = payment;
    setValue(payment.amountOverride ?? payment.amount);
    setError(false);
  }
  const shown = last.current;

  const save = () => {
    const amount = trimMoney(value.replace(',', '.'));
    if (!moneySchema.safeParse(amount).success) {
      setError(true);
      return;
    }
    // Typing the recorded amount back is the same as dropping the override.
    onSave(shown && amount === trimMoney(shown.amount) ? null : amount);
  };

  return (
    <Dialog open={!!payment} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('payments.editAmountTitle')}</DialogTitle>
            <DialogDescription>
              {shown &&
                t('payments.editAmountText', {
                  amount: formatMoney(shown.amount, shown.currency),
                })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Input
              autoFocus
              inputMode="decimal"
              aria-label={t('payments.fieldAmount')}
              aria-invalid={error}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(false);
              }}
            />
            {error && <p className="text-xs text-destructive">{t('validation.amountFormat')}</p>}
          </div>
          <DialogFooter className="flex-row flex-wrap gap-1.5 sm:justify-end">
            {shown?.amountOverride != null && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto"
                disabled={isPending}
                onClick={() => onSave(null)}
              >
                {t('payments.restoreAmount')}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose} disabled={isPending}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={isPending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
