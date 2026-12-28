import { DEFAULT_PROJECT_UUID, type Period, type Service, type ServiceType } from '@infra/shared';
import { IconPlus } from '@tabler/icons-react';
import dayjs from 'dayjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { apiErrorMessage } from '@/api/client';
import { useCreatePayment } from '@/api/payments';
import { useProjects } from '@/api/projects';
import { useProviders } from '@/api/providers';
import { useRates } from '@/api/rates';
import {
  parseServiceFilter,
  type ServiceFilter,
  useCreateService,
  useDeleteService,
  useServices,
  useUpdateService,
} from '@/api/services';
import { useSettings } from '@/api/settings';
import { PageHeader } from '@/components/PageHeader';
import { ProviderIcon } from '@/components/ProviderIcon';
import { ResetViewButton } from '@/components/ResetViewButton';
import { Button } from '@/components/ui/button';
import { useEnums } from '@/constants';
import { useDisclosure } from '@/hooks/useDisclosure';
import { isStaleUuid, usePersistedState } from '@/hooks/usePersistedState';
import { useSelectedParam } from '@/hooks/useSelectedParam';
import { sortRows, useTableSort } from '@/hooks/useTableSort';
import { useCountryOptions } from '@/utils/countries';
import { projectFavicon } from '@/utils/favicon';
import { trimMoney } from '@/utils/format';
import { buildRubMap } from '@/utils/money';
import { notifyError, notifySuccess } from '@/utils/notify';
import { accountDisplayName, buildAccountIndex } from '@/utils/providerState';
import { accountsOf, impliedAccount } from './AccountSelect';
import {
  bumpedDate,
  needingSwitch,
  remainingSelection,
  renewalKey,
  renewService,
  runForEach,
} from './bulkActions';
import { BumpNextBillingDialog } from './BumpNextBillingDialog';
import { ServiceDetailModal } from './ServiceDetailModal';
import { ServiceFormModal } from './ServiceFormModal';
import { LOCATED_TYPES } from './ServiceTypeIcon';
import { clientMetaFromForm, metaString, toIso, type SForm } from './serviceForm';
import { ServicesBulkBar } from './ServicesBulkBar';
import { ServicesActivityControl, ServicesFilterPopover } from './ServicesFilters';
import { SERVICE_SORT_KEYS, serviceSortAccessors } from './servicesSort';
import { ServicesTable } from './ServicesTable';

export function ServicesPage() {
  const { t, i18n } = useTranslation();
  const enums = useEnums();
  const countryOptions = useCountryOptions();
  const { data: providers } = useProviders();
  const { data: projects } = useProjects();
  const { data: rates } = useRates();
  const { data: settings } = useSettings();
  const [searchParams] = useSearchParams();
  // A dashboard or payments deep link (?selected=) must find its row, so that visit starts
  // unfiltered in memory only: the saved filter stays in storage and returns on the next mount —
  // unless a filter is changed here, in which case the on-screen filter is what gets saved.
  const [filter, setFilter] = usePersistedState<ServiceFilter>(
    'services-filter',
    parseServiceFilter,
    {},
    !searchParams.has('selected'),
  );
  // A saved filter may name a provider/project deleted since. Adjust during render (React restarts
  // before commit, as in PaymentsPage) so a blank Select over an empty table is never committed;
  // while the lists are still loading the saved value is kept.
  if (isStaleUuid(filter.providerUuid, providers))
    setFilter((f) => ({ ...f, providerUuid: undefined }));
  if (isStaleUuid(filter.projectUuid, projects))
    setFilter((f) => ({ ...f, projectUuid: undefined }));
  const { data: services, isLoading, isPlaceholderData } = useServices(filter);
  // While a new filter loads, `services` still holds the previous rows; deep-link handling below
  // must only act on the real result.
  const settledServices = isPlaceholderData ? undefined : services;
  // ?selected= can also arrive while this page is already mounted (the command palette): if the
  // current filter hides that service, drop the filter so the row loads and its detail opens.
  const selectedParam = searchParams.get('selected');
  if (
    selectedParam &&
    settledServices &&
    !settledServices.some((s) => s.uuid === selectedParam) &&
    Object.values(filter).some((v) => v !== undefined)
  )
    setFilter({});
  const create = useCreateService();
  const update = useUpdateService();
  const del = useDeleteService();
  const [createOpened, { open: openCreateModal, close: closeCreateModal }] = useDisclosure(false);
  const [detailUuid, setDetailUuid] = useState<string | null>(null);
  // Types created in a combobox this session, before (or besides) a saved service carries them.
  const [localTypes, setLocalTypes] = useState<string[]>([]);
  // Derived from the query so the detail modal always reflects the freshest list data.
  const selected = services?.find((s) => s.uuid === detailUuid) ?? null;

  const providerOptions = (providers ?? []).map((p) => ({ value: p.uuid, label: p.name }));
  const accountIndex = useMemo(() => buildAccountIndex(providers), [providers]);
  const accountOf = (uuid: string) => accountIndex.get(uuid);
  const mainLabel = t('common.accountMain');
  const accountName = (s: Service) => {
    const ref = accountOf(s.accountUuid);
    return ref ? accountDisplayName(ref.provider, ref.account, mainLabel) : null;
  };
  const projectOptions = (projects ?? []).map((p) => ({
    value: p.uuid,
    label: p.name,
    icon: (
      <ProviderIcon
        name={p.name}
        src={projectFavicon(p)}
        iconName={p.iconName}
        iconBg={p.iconBg}
        size={16}
      />
    ),
  }));
  const projectOf = (uuid: string) => projects?.find((p) => p.uuid === uuid);
  // Default a new service to the default project (or the first one).
  const defaultProjectUuid =
    projects?.find((p) => p.uuid === DEFAULT_PROJECT_UUID)?.uuid ?? projectOptions[0]?.value ?? '';

  const { sort, toggleSort, resetSort } = useTableSort('services-sort', SERVICE_SORT_KEYS);
  const sorted = sortRows(
    services,
    sort,
    serviceSortAccessors({
      rub: buildRubMap(rates),
      base: settings?.baseCurrency ?? 'RUB',
      accountName,
      projectOf,
      serviceTypeLabel: enums.serviceTypeLabel,
    }),
    i18n.language,
  );

  const form = useForm<SForm>({
    defaultValues: {
      providerUuid: '',
      accountUuid: '',
      projectUuid: '',
      name: '',
      description: '',
      type: 'vps',
      cost: '',
      currency: 'RUB',
      period: 'monthly',
      countryCode: '',
      vendor: '',
      marker: '',
      markerBg: '',
      nextBillingAt: '',
    },
    mode: 'onSubmit',
  });
  const formType = form.watch('type');

  const formTypeInUse = Boolean(createOpened || detailUuid);

  // Built-ins plus custom types still referenced by services / the open form / session creates.
  const typeOptions = useMemo(() => {
    const seen = new Set<string>(enums.serviceTypeOptions.map((o) => o.value));
    const extras: { value: string; label: string }[] = [];
    const add = (type: string) => {
      if (!type || seen.has(type)) return;
      seen.add(type);
      extras.push({ value: type, label: enums.serviceTypeLabel(type) });
    };
    for (const s of services ?? []) add(s.type);
    for (const type of localTypes) add(type);
    // A saved type filter must stay selectable even when no service carries it right now.
    if (filter.type) add(filter.type);
    if (formTypeInUse) add(formType.trim());
    return extras.length === 0
      ? enums.serviceTypeOptions
      : [...enums.serviceTypeOptions, ...extras];
  }, [enums, services, localTypes, filter.type, formType, formTypeInUse]);

  const rememberType = (type: string) => {
    const next = type.trim();
    if (!next) return;
    setLocalTypes((prev) => (prev.includes(next) ? prev : [...prev, next]));
  };

  // Drop session-only types once nothing uses them (last service deleted / form moved away).
  useEffect(() => {
    const used = new Set((services ?? []).map((s) => s.type));
    if (formTypeInUse) {
      const open = formType.trim();
      if (open) used.add(open);
    }
    setLocalTypes((prev) => {
      const next = prev.filter((t) => used.has(t));
      return next.length === prev.length ? prev : next;
    });
  }, [services, formType, formTypeInUse]);

  const openCreate = () => {
    form.reset({
      providerUuid: providerOptions[0]?.value ?? '',
      accountUuid: impliedAccount(accountsOf(providers, providerOptions[0]?.value ?? '')),
      projectUuid: defaultProjectUuid,
      name: '',
      description: '',
      type: 'vps',
      cost: '',
      currency: 'RUB',
      period: 'monthly',
      countryCode: '',
      vendor: '',
      marker: '',
      markerBg: '',
      nextBillingAt: '',
    });
    openCreateModal();
  };

  const openDetail = (s: Service) => {
    const meta = (s.meta ?? {}) as Record<string, unknown>;
    const model = metaString(meta, 'model');
    const vendorFromModel = model.split('/')[0]?.replace(/^~/, '').trim().toLowerCase() ?? '';
    form.reset({
      providerUuid: s.providerUuid,
      accountUuid: s.accountUuid,
      projectUuid: s.projectUuid,
      name: s.name,
      description: s.description ?? '',
      type: s.type,
      cost: s.cost,
      currency: s.currency,
      period: s.period,
      countryCode: s.countryCode ?? '',
      vendor: metaString(meta, 'vendor') || vendorFromModel,
      marker: metaString(meta, 'marker'),
      markerBg: metaString(meta, 'markerBg'),
      nextBillingAt: s.nextBillingAt ? dayjs(s.nextBillingAt).format('YYYY-MM-DD') : '',
    });
    setDetailUuid(s.uuid);
  };
  useSelectedParam(settledServices, openDetail);

  const submit = form.handleSubmit(async (v) => {
    const meta = clientMetaFromForm(v);
    const located = LOCATED_TYPES.has(v.type);
    const countryCode = located ? v.countryCode || null : undefined;
    try {
      if (selected) {
        await update.mutateAsync({
          uuid: selected.uuid,
          dto: {
            // Only a manual service can move between accounts; synced ones belong to their sync.
            ...(selected.isManaged ? {} : { accountUuid: v.accountUuid }),
            projectUuid: v.projectUuid,
            name: v.name,
            description: v.description.trim() || null,
            type: v.type as ServiceType,
            cost: trimMoney(v.cost),
            currency: v.currency,
            period: v.period as Period,
            ...(located ? { countryCode } : {}),
            nextBillingAt: toIso(v.nextBillingAt) ?? null,
            meta,
          },
        });
        setDetailUuid(null);
        notifySuccess(t('services.updatedToast'));
      } else {
        await create.mutateAsync({
          accountUuid: v.accountUuid,
          projectUuid: v.projectUuid,
          name: v.name,
          ...(v.description.trim() ? { description: v.description.trim() } : {}),
          type: v.type as ServiceType,
          cost: trimMoney(v.cost),
          currency: v.currency,
          period: v.period as Period,
          ...(located && countryCode ? { countryCode } : {}),
          nextBillingAt: toIso(v.nextBillingAt),
          isActive: true,
          meta,
        });
        closeCreateModal();
        notifySuccess(t('services.createdToast'));
      }
    } catch (e) {
      notifyError(apiErrorMessage(e));
    }
  });

  const doDelete = async (s: Service) => {
    if (!window.confirm(t('services.confirmDelete', { name: s.name }))) return;
    try {
      await del.mutateAsync(s.uuid);
      setDetailUuid(null);
      notifySuccess(t('common.deleted'));
    } catch (e) {
      notifyError(apiErrorMessage(e));
    }
  };

  // Instant enable/disable from the detail modal footer; the form deliberately does not
  // carry isActive, so a later Save can't revert this switch.
  const [togglingActive, setTogglingActive] = useState(false);
  const toggleActive = async (s: Service) => {
    setTogglingActive(true);
    try {
      await update.mutateAsync({ uuid: s.uuid, dto: { isActive: !s.isActive } });
      notifySuccess(t(s.isActive ? 'services.disabledToast' : 'services.enabledToast'));
    } catch (e) {
      notifyError(apiErrorMessage(e));
    } finally {
      setTogglingActive(false);
    }
  };

  const [selectedUuids, setSelectedUuids] = useState<Set<string>>(() => new Set());
  // Only rows on screen: a service hidden by the filter must not be changed unseen.
  const selectedRows = (sorted ?? []).filter((s) => selectedUuids.has(s.uuid));
  const [isBulkBusy, setIsBulkBusy] = useState(false);
  // A new filter starts a new selection: old ticks must not resurface when it is widened later.
  const changeFilter: typeof setFilter = (next) => {
    setSelectedUuids(new Set());
    setFilter(next);
  };

  // Only failed services stay ticked, ready for a retry.
  const runBulk = async (
    targets: Service[],
    action: (s: Service) => Promise<unknown>,
    successText: string,
  ) => {
    setIsBulkBusy(true);
    const failed = await runForEach(targets, action);
    setIsBulkBusy(false);
    setSelectedUuids((prev) => remainingSelection(prev, targets, failed));
    const [first] = failed;
    if (!first) notifySuccess(successText);
    else if (targets.length === 1) notifyError(apiErrorMessage(first.error));
    else
      notifyError(
        t('services.bulk.failed', {
          n: failed.length,
          name: first.service.name,
          error: apiErrorMessage(first.error),
        }),
      );
    return failed;
  };

  const setActiveSelected = async (isActive: boolean) => {
    const affected = needingSwitch(selectedRows, isActive);
    await runBulk(
      selectedRows,
      async (s) => {
        if (affected.includes(s)) await update.mutateAsync({ uuid: s.uuid, dto: { isActive } });
      },
      t(isActive ? 'services.bulk.enabledToast' : 'services.bulk.disabledToast', {
        n: affected.length,
      }),
    );
  };

  const deleteSelected = async () => {
    const n = selectedRows.length;
    const synced = selectedRows.filter((s) => s.isManaged).length;
    const text = [
      t('services.bulk.confirmDelete', { n }),
      ...(synced > 0 ? [t('services.bulk.confirmDeleteSynced', { n: synced })] : []),
      selectedRows.map((s) => s.name).join('\n'),
    ].join('\n\n');
    if (!window.confirm(text)) return;
    await runBulk(
      selectedRows,
      (s) => del.mutateAsync(s.uuid),
      t('services.bulk.deletedToast', { n }),
    );
  };

  const [bumpTargets, setBumpTargets] = useState<Service[] | null>(null);
  const createPayment = useCreatePayment();
  const paidRenewals = useRef(new Set<string>());
  const pay = (s: Service) =>
    createPayment.mutateAsync({
      accountUuid: s.accountUuid,
      serviceUuid: s.uuid,
      amount: s.cost,
      currency: s.currency,
      // Stored in the DB, so it is fixed in the UI language active at creation time.
      description: t('services.bumpDescription'),
      paymentDate: toIso(dayjs().format('YYYY-MM-DD'))!,
      // `topup`, not `charge`: analytics treats charges as per-service detail of a top-up and
      // skips them for providers that have top-ups — a manual renewal would vanish from spend.
      type: 'topup',
    });
  const doBump = async (withPayment: boolean) => {
    const targets = bumpTargets ?? [];
    const failed = await runBulk(
      targets,
      (s) =>
        renewService(s, {
          pay: withPayment ? pay : undefined,
          moveDate: ({ uuid }, nextBillingAt) =>
            update.mutateAsync({ uuid, dto: { nextBillingAt } }),
          paid: paidRenewals.current,
        }),
      targets.length === 1
        ? t(withPayment ? 'services.bumpChargedToast' : 'services.updatedToast')
        : t('services.bulk.renewedToast', {
            n: targets.filter((s) => s.nextBillingAt).length,
          }),
    );
    // The retry guard lives only as long as this page, so say which payments already exist.
    const paid = failed.filter((f) => paidRenewals.current.has(renewalKey(f.service)));
    if (paid.length > 0)
      notifyError(
        t('services.bulk.paidNotMoved', { names: paid.map((f) => f.service.name).join(', ') }),
      );
    setBumpTargets(null);
  };

  // The reset button doubles as the "view is not default" cue: a restored filter or sort is
  // otherwise easy to miss on a list that just looks short or oddly ordered.
  const viewActive = sort !== null || Object.values(filter).some((v) => v !== undefined);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('services.title')}
        controls={<ServicesActivityControl filter={filter} setFilter={changeFilter} />}
        actions={
          <>
            {viewActive && (
              <ResetViewButton
                onClick={() => {
                  changeFilter({});
                  resetSort();
                }}
              />
            )}
            <ServicesFilterPopover
              filter={filter}
              setFilter={changeFilter}
              providers={providers}
              projectOptions={projectOptions}
              typeOptions={typeOptions}
            />
            <Button size="sm" onClick={openCreate} disabled={providerOptions.length === 0}>
              <IconPlus className="size-4" />
              {t('common.add')}
            </Button>
          </>
        }
      />

      <ServicesTable
        services={sorted}
        isLoading={isLoading}
        accountOf={accountOf}
        projectOf={projectOf}
        serviceTypeLabel={enums.serviceTypeLabel}
        periodLabel={enums.periodLabel}
        sort={sort}
        onToggleSort={toggleSort}
        onRowClick={openDetail}
        onBumpNextBilling={(s) => setBumpTargets([s])}
        selectedUuids={selectedUuids}
        onSelectionChange={setSelectedUuids}
      />

      {selectedRows.length > 0 && (
        <ServicesBulkBar
          selected={selectedRows}
          isBusy={isBulkBusy}
          onRenew={() => setBumpTargets(selectedRows)}
          onSetActive={setActiveSelected}
          onDelete={deleteSelected}
          onClear={() => setSelectedUuids(new Set())}
        />
      )}

      <ServiceFormModal
        opened={createOpened}
        form={form}
        isPending={create.isPending}
        providers={providers}
        projectOptions={projectOptions}
        typeOptions={typeOptions}
        periodOptions={enums.periodOptions}
        currencyOptions={enums.currencyOptions}
        countryOptions={countryOptions}
        onTypeCreated={rememberType}
        onSubmit={submit}
        onClose={closeCreateModal}
      />

      <ServiceDetailModal
        service={selected}
        form={form}
        providers={providers}
        projectOptions={projectOptions}
        typeOptions={typeOptions}
        periodOptions={enums.periodOptions}
        currencyOptions={enums.currencyOptions}
        countryOptions={countryOptions}
        isSaving={update.isPending && !togglingActive}
        isToggling={togglingActive}
        onTypeCreated={rememberType}
        onSubmit={submit}
        onToggleActive={toggleActive}
        onDelete={doDelete}
        onClose={() => setDetailUuid(null)}
      />

      <BumpNextBillingDialog
        services={bumpTargets}
        nextDateOf={bumpedDate}
        isPending={isBulkBusy}
        onConfirm={doBump}
        onClose={() => setBumpTargets(null)}
      />
    </div>
  );
}
