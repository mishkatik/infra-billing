import { IconKey, IconUserCircle } from '@tabler/icons-react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { FormSection } from '@/components/FormSection';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ProviderCredentialFields } from './ProviderCredentialFields';
import {
  type AccountFormValues,
  type StoredSecretFlags,
  validateAccountLabel,
  validateProxyUrl,
  validateVaultUrl,
} from './providerForm';

interface ProviderAccountFieldsProps {
  form: UseFormReturn<AccountFormValues>;
  kind: string;
  /** `hidden` for a provider's first account, `optional` for the unlabelled original. */
  labelMode: 'hidden' | 'optional' | 'required';
  /** Labels of the provider's other accounts, for the uniqueness check. */
  otherLabels?: (string | null)[];
  accountUuid?: string;
  storedSecrets?: StoredSecretFlags;
}

// One account's settings: label, postpaid flag and the credentials for the provider kind.
export function ProviderAccountFields({
  form,
  kind,
  labelMode,
  otherLabels = [],
  accountUuid,
  storedSecrets,
}: ProviderAccountFieldsProps) {
  const { t } = useTranslation();
  const labelError = form.formState.errors.label;
  const proxyError = form.formState.errors.proxyUrl;
  const vaultError = form.formState.errors.vaultUrl;
  return (
    <>
      <FormSection icon={IconUserCircle} title={t('providers.account.section')}>
        {labelMode !== 'hidden' && (
          <div className="space-y-2">
            <Label htmlFor="account-label">
              {t('providers.account.label')}
              {labelMode === 'required' && <span className="text-ink-3"> *</span>}
            </Label>
            <p className="text-xs text-muted-foreground">{t('providers.account.labelDesc')}</p>
            <Input
              id="account-label"
              placeholder={labelMode === 'optional' ? t('common.accountMain') : undefined}
              aria-invalid={labelError ? true : undefined}
              {...form.register('label', {
                validate: (v) =>
                  validateAccountLabel(v, t, { required: labelMode === 'required', otherLabels }),
              })}
            />
            {labelError && <p className="text-xs text-destructive">{labelError.message}</p>}
          </div>
        )}
        <Controller
          control={form.control}
          name="isPostpaid"
          render={({ field }) => (
            <div className="flex items-start gap-2">
              <Checkbox
                id="account-postpaid"
                checked={field.value}
                onCheckedChange={(c) => field.onChange(c === true)}
                className="mt-0.5"
              />
              <div className="space-y-1">
                <Label htmlFor="account-postpaid">{t('providers.field.isPostpaid')}</Label>
                <p className="text-xs text-muted-foreground">
                  {t('providers.field.isPostpaidDesc')}
                </p>
              </div>
            </div>
          )}
        />
        <div className="space-y-2">
          <Label htmlFor="account-vault-url">{t('providers.field.vaultUrl')}</Label>
          <p className="text-xs text-muted-foreground">{t('providers.field.vaultUrlDesc')}</p>
          <Input
            id="account-vault-url"
            placeholder={t('providers.field.vaultUrlPlaceholder')}
            aria-invalid={vaultError ? true : undefined}
            {...form.register('vaultUrl', { validate: (v) => validateVaultUrl(v, t) })}
          />
          {vaultError && <p className="text-xs text-destructive">{vaultError.message}</p>}
        </div>
      </FormSection>

      {/* Manual providers have no credentials — skip the empty section shell. */}
      {kind !== 'manual' && (
        <FormSection icon={IconKey} title={t('providers.section.credentials')}>
          {/* Keyed by account and kind: switching remounts the inputs, so a reveal still in
              flight for another account can never resolve into this form. */}
          <ProviderCredentialFields
            key={`${accountUuid ?? 'new'}:${kind}`}
            form={form}
            kind={kind}
            accountUuid={accountUuid}
            storedSecrets={storedSecrets}
          />
          <div className="space-y-2">
            <Label htmlFor="account-proxy">{t('providers.field.proxyUrl')}</Label>
            <p className="text-xs text-muted-foreground">{t('providers.field.proxyUrlDesc')}</p>
            <Input
              id="account-proxy"
              placeholder={t('providers.field.proxyUrlPlaceholder')}
              aria-invalid={proxyError ? true : undefined}
              {...form.register('proxyUrl', { validate: (v) => validateProxyUrl(v, t) })}
            />
            {proxyError && <p className="text-xs text-destructive">{proxyError.message}</p>}
          </div>
        </FormSection>
      )}
    </>
  );
}
