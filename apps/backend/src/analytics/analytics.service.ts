import { Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import dayjs from 'dayjs';
import {
  AccountSpend,
  AnalyticsSummary,
  BalancePoint,
  ForecastPoint,
  Period,
  ProjectStats,
} from '@infra/shared';
import { BalanceSnapshotsRepository } from '@repositories/balance-snapshots/balance-snapshots.repository';
import { PaymentsRepository } from '@repositories/payments/payments.repository';
import { ProjectsRepository } from '@repositories/projects/projects.repository';
import { ProviderAccountsRepository } from '@repositories/provider-accounts/provider-accounts.repository';
import { ProvidersRepository } from '@repositories/providers/providers.repository';
import { ServicesRepository } from '@repositories/services/services.repository';
import { SettingsRepository } from '@repositories/settings/settings.repository';
import { CurrencyService } from '../currency/currency.service';
import { chargeSeverity } from '@common/billing-severity';
import { isMeteredPeriod, monthlyCost, periodStep } from '@common/money';
import { overdueDays } from '@common/overdue';
import {
  burnFromMonthlyCost,
  burnFromSnapshots,
  daysOfRunway,
  hoursOfRunway,
} from '@common/runway';
import { accountSpend, spendWindow } from '@common/spend';

const ZERO = () => new Decimal(0);
const SPEND_DAYS = 30; // the account spend window, complete UTC days

interface Agg {
  monthly: Decimal;
  count: number;
}

function metaString(meta: unknown, key: string): string | null {
  if (!meta || typeof meta !== 'object') return null;
  const v = (meta as Record<string, unknown>)[key];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function serviceBadgeFields(s: { type: string; countryCode: string | null; meta: unknown }) {
  return {
    type: s.type,
    countryCode: s.countryCode ?? null,
    marker: metaString(s.meta, 'marker'),
    markerBg: metaString(s.meta, 'markerBg'),
    vendor: metaString(s.meta, 'vendor') ?? metaString(s.meta, 'model'),
  };
}

type AccountWithProvider = Awaited<ReturnType<ProviderAccountsRepository['listAll']>>[number];

interface TariffService {
  accountUuid: string;
  cost: { toString(): string };
  currency: string;
  period: string;
  createdAt: Date;
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly providersRepo: ProvidersRepository,
    private readonly accountsRepo: ProviderAccountsRepository,
    private readonly projectsRepo: ProjectsRepository,
    private readonly servicesRepo: ServicesRepository,
    private readonly paymentsRepo: PaymentsRepository,
    private readonly snapshotsRepo: BalanceSnapshotsRepository,
    private readonly settingsRepo: SettingsRepository,
    private readonly currency: CurrencyService,
  ) {}

  async summary(): Promise<AnalyticsSummary> {
    const { baseCurrency } = await this.currency.getEffectiveSettings();
    const rates = await this.currency.getRubRates();
    // Past spend uses the rate of its payment date; everything else uses today's.
    const history = await this.currency.getHistoricalRates(rates);

    const [providers, accounts, projects, services, payments] = await Promise.all([
      this.providersRepo.listAll(),
      this.accountsRepo.listAll(),
      this.projectsRepo.listAll(),
      this.servicesRepo.listActive(),
      this.paymentsRepo.listAll(),
    ]);
    // Balance, coverage, runway and top-ups are per account: each account at a hoster has its own
    // balance and ledger. Spend and monthly cost still roll up per provider.
    const accountByUuid = new Map(accounts.map((a) => [a.uuid, a]));
    const owner = ownerFieldsFactory(accounts);

    let monthlyTotal = ZERO();
    const byProvider = new Map<string, Agg>();
    const byProject = new Map<string, Agg>();
    const byCountry = new Map<string, Agg>();
    const byType = new Map<string, Agg>();
    const byCurrency = new Map<string, { original: Decimal; base: Decimal; count: number }>();

    for (const s of services) {
      const monthlyOrig = monthlyCost(new Decimal(s.cost.toString()), s.period as Period);
      const monthlyBase = this.currency.convert(monthlyOrig, s.currency, baseCurrency, rates);
      monthlyTotal = monthlyTotal.add(monthlyBase);
      bump(byProvider, s.providerUuid, monthlyBase);
      bump(byProject, s.projectUuid, monthlyBase);
      bump(byCountry, s.countryCode ?? 'XX', monthlyBase);
      bump(byType, s.type, monthlyBase);
      const c = byCurrency.get(s.currency) ?? { original: ZERO(), base: ZERO(), count: 0 };
      c.original = c.original.add(monthlyOrig);
      c.base = c.base.add(monthlyBase);
      c.count += 1;
      byCurrency.set(s.currency, c);
    }

    const now = dayjs();
    const monthStart = now.startOf('month');
    const monthEnd = now.endOf('month');
    let currentMonthPayments = ZERO();
    let totalSpent = ZERO();
    const spentByProvider = new Map<string, Decimal>();
    // Accounts that expose top-ups (BILLmanager, Timeweb…): their spend is the top-ups, and their
    // `charge` rows are just per-service detail. Consumption-only accounts (Yandex, Selectel) have
    // no top-ups, so their charges ARE the spend and can be counted without double-counting.
    const accountsWithTopups = new Set(
      payments.filter((p) => p.type !== 'charge').map((p) => p.accountUuid),
    );
    for (const p of payments) {
      if (p.type === 'charge' && accountsWithTopups.has(p.accountUuid)) continue;
      const base = this.currency.convert(
        new Decimal((p.amountOverride ?? p.amount).toString()),
        p.currency,
        baseCurrency,
        history.ratesOn(p.paymentDate),
      );
      totalSpent = totalSpent.add(base);
      spentByProvider.set(
        p.providerUuid,
        (spentByProvider.get(p.providerUuid) ?? ZERO()).add(base),
      );
      const pd = dayjs(p.paymentDate);
      if (!pd.isBefore(monthStart) && !pd.isAfter(monthEnd)) {
        currentMonthPayments = currentMonthPayments.add(base);
      }
    }

    const horizon = now.add(14, 'day');
    const today = now.startOf('day');
    // Services billing today or within 14 days, sorted soonest-first. The lower bound is "not
    // overdue" by calendar day (see overdueDays): a charge dated today is upcoming with daysUntil 0
    // because the day is still ahead and can still be paid. Metered (daily/hourly) services are
    // skipped: their "next billing" is just the paid-until date sliding forward every day, not a
    // charge to prepare for — otherwise every such service would be "upcoming" every single day.
    const upcomingSorted = services
      .filter(
        (s) =>
          s.nextBillingAt &&
          !isMeteredPeriod(s.period as Period) &&
          overdueDays(s.nextBillingAt, now) == null &&
          dayjs(s.nextBillingAt).isBefore(horizon),
      )
      .map((s) => ({
        s,
        date: dayjs(s.nextBillingAt!),
        costBase: this.currency.convert(
          new Decimal(s.cost.toString()),
          s.currency,
          baseCurrency,
          rates,
        ),
      }))
      .sort((a, b) => a.date.valueOf() - b.date.valueOf());

    // Running balance per account (base currency); charges deplete it in date order, so once an
    // account's funds run out the later charges in the window are flagged uncovered.
    // A parallel map in the account's own currency drives the top-up suggestion amount.
    const runningBalance = new Map<string, Decimal | null>();
    const runningBalanceNative = new Map<string, Decimal | null>();
    for (const a of accounts) {
      const hasPrepaid = a.balance != null && a.balanceCurrency && !a.isPostpaid;
      runningBalance.set(
        a.uuid,
        hasPrepaid
          ? this.currency.convert(
              new Decimal(a.balance!.toString()),
              a.balanceCurrency!,
              baseCurrency,
              rates,
            )
          : null,
      );
      runningBalanceNative.set(a.uuid, hasPrepaid ? new Decimal(a.balance!.toString()) : null);
    }

    const upcomingBillings = upcomingSorted.map(({ s, date, costBase }) => {
      const bal = runningBalance.get(s.accountUuid) ?? null;
      const account = accountByUuid.get(s.accountUuid);
      let covered: boolean | null;
      if (bal == null) {
        covered = null; // account has no balance API → unknown
      } else {
        covered = bal.gte(costBase);
        runningBalance.set(s.accountUuid, bal.sub(costBase));
        const native = runningBalanceNative.get(s.accountUuid);
        if (native != null && account?.balanceCurrency) {
          const costNative = this.currency.convert(
            new Decimal(s.cost.toString()),
            s.currency,
            account.balanceCurrency,
            rates,
          );
          runningBalanceNative.set(s.accountUuid, native.sub(costNative));
        }
      }
      const daysUntil = Math.max(0, date.startOf('day').diff(today, 'day'));
      const severity = chargeSeverity(covered, daysUntil, account?.isPostpaid ?? false);
      return {
        serviceUuid: s.uuid,
        name: s.name,
        ...owner(s),
        ...serviceBadgeFields(s),
        nextBillingAt: s.nextBillingAt!.toISOString(),
        cost: new Decimal(s.cost.toString()).toFixed(2),
        currency: s.currency,
        costBase: costBase.toFixed(2),
        daysUntil,
        accountBalance: account?.balance != null ? account.balance.toFixed(2) : null,
        accountBalanceCurrency: account?.balanceCurrency ?? null,
        covered,
        severity,
      };
    });

    // Top-up = shortfall after simulating upcoming charges. Only for accounts that already have
    // a critical line — matches the dashboard critical banner. Unknown-coverage criticals carry
    // no native balance, so the null guard below keeps them out of top-up suggestions.
    const criticalAccountUuids = new Set(
      upcomingBillings.filter((b) => b.severity === 'critical').map((b) => b.accountUuid),
    );
    const balanceTopUps: AnalyticsSummary['balanceTopUps'] = [];
    for (const a of accounts) {
      if (!criticalAccountUuids.has(a.uuid) || !a.balanceCurrency) continue;
      const native = runningBalanceNative.get(a.uuid);
      if (native == null || native.gte(0)) continue;
      balanceTopUps.push({
        ...owner(a),
        amount: native.abs().toFixed(2),
        currency: a.balanceCurrency,
      });
    }
    balanceTopUps.sort((a, b) => new Decimal(b.amount).cmp(new Decimal(a.amount)));

    // Dated charges whose billing day is already behind us (yesterday or earlier): pay-or-fix
    // reminders, most overdue first. Metered services can't be overdue — the paid-until date
    // passing at night merely means the next sync hasn't refreshed it yet, and a real shortfall
    // surfaces as the account's runway.
    const overdueBillings: AnalyticsSummary['overdueBillings'] = [];
    for (const s of services) {
      if (isMeteredPeriod(s.period as Period)) continue;
      const daysOverdue = overdueDays(s.nextBillingAt, now);
      if (daysOverdue == null) continue;
      overdueBillings.push({
        serviceUuid: s.uuid,
        name: s.name,
        ...owner(s),
        ...serviceBadgeFields(s),
        nextBillingAt: s.nextBillingAt!.toISOString(),
        cost: new Decimal(s.cost.toString()).toFixed(2),
        currency: s.currency,
        costBase: this.currency
          .convert(new Decimal(s.cost.toString()), s.currency, baseCurrency, rates)
          .toFixed(2),
        daysOverdue,
      });
    }
    overdueBillings.sort((a, b) => b.daysOverdue - a.daysOverdue);

    // A dated renewal has its own coverage alert, but doesn't stop metered services on the
    // same account from draining the balance before that renewal.
    const datedServices = services.filter(
      (s) => s.nextBillingAt != null && !isMeteredPeriod(s.period as Period),
    );
    const datedAccountUuids = new Set(datedServices.map((s) => s.accountUuid));
    const meteredAccountUuids = new Set(
      services.filter((s) => isMeteredPeriod(s.period as Period)).map((s) => s.accountUuid),
    );
    const datedServiceUuids = new Set(datedServices.map((s) => s.uuid));
    const runwayWindowStart = now.subtract(30, 'day').toDate();
    // Matches the 3-day critical horizon: recent spend predicts the next few days best.
    const runwayRecentStart = now.subtract(3, 'day').toDate();
    const datedChargesByAccount = new Map<string, Date[]>();
    for (const p of payments) {
      if (
        p.type !== 'charge' ||
        !p.serviceUuid ||
        !datedServiceUuids.has(p.serviceUuid) ||
        p.paymentDate < runwayWindowStart
      )
        continue;
      const dates = datedChargesByAccount.get(p.accountUuid);
      if (dates) dates.push(p.paymentDate);
      else datedChargesByAccount.set(p.accountUuid, [p.paymentDate]);
    }
    const snapshots = await this.snapshotsRepo.listSince(runwayWindowStart);
    const snapsByAccount = new Map<string, typeof snapshots>();
    for (const snap of snapshots) {
      const list = snapsByAccount.get(snap.accountUuid);
      if (list) list.push(snap);
      else snapsByAccount.set(snap.accountUuid, [snap]);
    }

    const balanceRunway: AnalyticsSummary['balanceRunway'] = [];
    for (const a of accounts) {
      if (a.balance == null || !a.balanceCurrency) continue;
      if (a.isPostpaid) continue; // invoice-billed → balance isn't prepaid funds
      const hasDated = datedAccountUuids.has(a.uuid);
      if (hasDated && !meteredAccountUuids.has(a.uuid)) continue;
      const balance = new Decimal(a.balance.toString());

      // Primary: actual decline measured from snapshots (in the account's balance currency).
      const points = (snapsByAccount.get(a.uuid) ?? [])
        .filter((snap) => snap.currency === a.balanceCurrency)
        .map((snap) => ({
          balance: new Decimal(snap.balance.toString()),
          capturedAt: snap.capturedAt,
        }));
      // Burn from the last few days first: a 30-day average keeps alerting for weeks after
      // usage was cut down. The full window is only the fallback for sparse recent history.
      const datedCharges = datedChargesByAccount.get(a.uuid);
      let burn =
        burnFromSnapshots(
          points.filter((p) => p.capturedAt >= runwayRecentStart),
          { datedCharges },
        ) ?? burnFromSnapshots(points, { datedCharges });
      let basis: 'snapshots' | 'services' = 'snapshots';
      if (burn == null) {
        // On mixed accounts only the metered tariffs represent ongoing drain.
        let monthly = ZERO();
        for (const s of services) {
          if (s.accountUuid !== a.uuid || (hasDated && !isMeteredPeriod(s.period as Period)))
            continue;
          monthly = monthly.add(
            this.currency.convert(
              monthlyCost(new Decimal(s.cost.toString()), s.period as Period),
              s.currency,
              a.balanceCurrency,
              rates,
            ),
          );
        }
        burn = burnFromMonthlyCost(monthly);
        basis = 'services';
      }
      if (burn == null) continue; // no measurable spend → can't estimate

      const daysLeft = daysOfRunway(balance, burn);
      const hoursLeft = hoursOfRunway(balance, burn);
      let severity: 'critical' | 'warning' | 'ok';
      if (daysLeft <= 3) severity = 'critical';
      else if (daysLeft <= 7) severity = 'warning';
      else severity = 'ok';
      if (severity === 'ok') continue; // > 7 days of runway → not surfaced

      balanceRunway.push({
        ...owner(a),
        balance: balance.toFixed(2),
        currency: a.balanceCurrency,
        burnPerDay: burn.toFixed(2),
        daysLeft,
        hoursLeft,
        depletionAt: now.add(hoursLeft, 'hour').toISOString(),
        basis,
        severity,
      });
    }
    balanceRunway.sort((a, b) => a.hoursLeft - b.hoursLeft);

    return {
      baseCurrency,
      monthlyTotal: monthlyTotal.toFixed(2),
      yearlyProjection: monthlyTotal.mul(12).toFixed(2),
      currentMonthPayments: currentMonthPayments.toFixed(2),
      totalSpent: totalSpent.toFixed(2),
      byProvider: providers.map((p) => ({
        providerUuid: p.uuid,
        name: p.name,
        monthlyCost: (byProvider.get(p.uuid)?.monthly ?? ZERO()).toFixed(2),
        spent: (spentByProvider.get(p.uuid) ?? ZERO()).toFixed(2),
        balances: balancesOf(accounts.filter((a) => a.providerUuid === p.uuid)),
        servicesCount: byProvider.get(p.uuid)?.count ?? 0,
      })),
      byProject: projects.map((p) => ({
        projectUuid: p.uuid,
        name: p.name,
        monthlyCost: (byProject.get(p.uuid)?.monthly ?? ZERO()).toFixed(2),
        servicesCount: byProject.get(p.uuid)?.count ?? 0,
      })),
      byCountry: [...byCountry].map(([countryCode, v]) => ({
        countryCode,
        monthlyCost: v.monthly.toFixed(2),
        servicesCount: v.count,
      })),
      byType: [...byType].map(([type, v]) => ({
        type,
        monthlyCost: v.monthly.toFixed(2),
        servicesCount: v.count,
      })),
      byCurrency: [...byCurrency].map(([currency, v]) => ({
        currency,
        monthlyCostOriginal: v.original.toFixed(2),
        monthlyCostBase: v.base.toFixed(2),
        servicesCount: v.count,
      })),
      upcomingBillings,
      overdueBillings,
      balanceRunway,
      balanceTopUps,
    };
  }

  /** Cost statistics for a single project (active services only), in the base currency. */
  async projectStats(projectUuid: string): Promise<ProjectStats> {
    const project = await this.projectsRepo.findByUuid(projectUuid);
    if (!project) throw new NotFoundException('Project not found');

    const { baseCurrency } = await this.currency.getEffectiveSettings();
    const rates = await this.currency.getRubRates();
    const [providers, services] = await Promise.all([
      this.providersRepo.listAll(),
      this.servicesRepo.listActiveByProject(projectUuid),
    ]);
    const providerName = new Map(providers.map((p) => [p.uuid, p.name]));

    let monthlyTotal = ZERO();
    const byProvider = new Map<string, Agg>();
    const byCountry = new Map<string, Agg>();
    const byType = new Map<string, Agg>();
    for (const s of services) {
      const monthlyBase = this.currency.convert(
        monthlyCost(new Decimal(s.cost.toString()), s.period as Period),
        s.currency,
        baseCurrency,
        rates,
      );
      monthlyTotal = monthlyTotal.add(monthlyBase);
      bump(byProvider, s.providerUuid, monthlyBase);
      bump(byCountry, s.countryCode ?? 'XX', monthlyBase);
      bump(byType, s.type, monthlyBase);
    }

    return {
      projectUuid: project.uuid,
      name: project.name,
      baseCurrency,
      monthlyTotal: monthlyTotal.toFixed(2),
      yearlyProjection: monthlyTotal.mul(12).toFixed(2),
      servicesCount: services.length,
      byType: [...byType].map(([type, v]) => ({
        type,
        monthlyCost: v.monthly.toFixed(2),
        servicesCount: v.count,
      })),
      byCountry: [...byCountry].map(([countryCode, v]) => ({
        countryCode,
        monthlyCost: v.monthly.toFixed(2),
        servicesCount: v.count,
      })),
      byProvider: [...byProvider].map(([providerUuid, v]) => ({
        providerUuid,
        name: providerName.get(providerUuid) ?? '',
        monthlyCost: v.monthly.toFixed(2),
        servicesCount: v.count,
      })),
    };
  }

  async forecast(months: number, monthsBack: number): Promise<ForecastPoint[]> {
    const { baseCurrency } = await this.currency.getEffectiveSettings();
    const rates = await this.currency.getRubRates();
    const history = await this.currency.getHistoricalRates(rates);
    const settings = await this.settingsRepo.ensure();
    const backfill = settings.forecastTariffBackfill;
    const respectCreatedAt = backfill && settings.forecastTariffBackfillRespectCreatedAt;
    const backdateFromPayments =
      respectCreatedAt && settings.forecastTariffBackfillBackdateFromPayments;
    const force = backfill && settings.forecastTariffBackfillForce;

    const current = dayjs().startOf('month');
    const currentKey = current.format('YYYY-MM');
    const windowStart = current.subtract(monthsBack, 'month');
    const totalMonths = monthsBack + 1 + months; // past + current + future

    const monthsList: string[] = [];
    const actualBuckets = new Map<string, Decimal>();
    const estimatedBuckets = new Map<string, Decimal>();
    const projBuckets = new Map<string, Decimal>();
    for (let i = 0; i < totalMonths; i += 1) {
      const key = windowStart.add(i, 'month').format('YYYY-MM');
      monthsList.push(key);
      actualBuckets.set(key, ZERO());
      estimatedBuckets.set(key, ZERO());
      projBuckets.set(key, ZERO());
    }

    // Actuals: top-ups + manual payments, plus charges for consumption-only accounts (no top-ups).
    // Same definition as currentMonthPayments/totalSpent in summary() — keeps "Actual" consistent
    // with the KPI card. Skipped entirely in force mode (tariff fill overwrites actual below).
    const needTariffs = backfill || force;
    const needBackdate = needTariffs && respectCreatedAt && backdateFromPayments;
    const [payments, topupAccountUuids, activeServices, earliestPayments] = await Promise.all([
      force
        ? Promise.resolve([] as Awaited<ReturnType<PaymentsRepository['listSince']>>)
        : this.paymentsRepo.listSince(windowStart.toDate()),
      force ? Promise.resolve([] as string[]) : this.paymentsRepo.accountUuidsWithTopups(),
      this.servicesRepo.listActive(),
      needBackdate
        ? this.paymentsRepo.earliestPaymentDateByAccount()
        : Promise.resolve(new Map<string, Date>()),
    ]);
    const accountsWithTopups = new Set(topupAccountUuids);
    for (const p of payments) {
      if (p.type === 'charge' && accountsWithTopups.has(p.accountUuid)) continue;
      const key = dayjs(p.paymentDate).format('YYYY-MM');
      if (!actualBuckets.has(key) || key > currentKey) continue; // future-dated payments ignored
      // Same rate date as totalSpent — otherwise the KPI card and the chart disagree.
      const base = this.currency.convert(
        new Decimal((p.amountOverride ?? p.amount).toString()),
        p.currency,
        baseCurrency,
        history.ratesOn(p.paymentDate),
      );
      actualBuckets.set(key, actualBuckets.get(key)!.add(base));
    }

    if (needTariffs) {
      // Portfolio monthly cost (same basis as the Monthly expenses KPI) for every past month.
      // Optional createdAt gate, optionally backdated to the account's first payment (per account,
      // so an account merged in later isn't backdated to another account's older history).
      const earliestPaymentMonth = new Map<string, string>();
      for (const [accountUuid, date] of earliestPayments) {
        earliestPaymentMonth.set(accountUuid, dayjs(date).format('YYYY-MM'));
      }
      for (const key of monthsList) {
        if (key > currentKey) continue;
        const amount = tariffForMonth(
          activeServices,
          key,
          (amount, currency) => this.currency.convert(amount, currency, baseCurrency, rates),
          {
            respectCreatedAt,
            backdateFromPayments,
            earliestPaymentMonth,
          },
        );
        estimatedBuckets.set(key, amount);
        if (force) actualBuckets.set(key, amount);
      }
    }

    // Projection: recurring services billed strictly in the future (current month shows actuals only).
    const projStart = current.add(1, 'month');
    const projEnd = current.add(months + 1, 'month');
    for (const s of activeServices) {
      if (s.nextBillingAt) continue;
      // No billing date (usage-billed clouds, monthly invoices) doesn't mean free: such a service
      // still costs its normalized monthly amount in every future month.
      const monthly = this.currency.convert(
        monthlyCost(new Decimal(s.cost.toString()), s.period as Period),
        s.currency,
        baseCurrency,
        rates,
      );
      if (monthly.lte(0)) continue;
      for (const key of monthsList) {
        if (key > currentKey) projBuckets.set(key, projBuckets.get(key)!.add(monthly));
      }
    }
    for (const s of activeServices) {
      if (!s.nextBillingAt) continue;
      const charge = this.currency.convert(
        new Decimal(s.cost.toString()),
        s.currency,
        baseCurrency,
        rates,
      );
      const step = periodStep(s.period);
      let d = dayjs(s.nextBillingAt!);
      if (!step) {
        const key = d.format('YYYY-MM');
        if (projBuckets.has(key) && !d.isBefore(projStart)) {
          projBuckets.set(key, projBuckets.get(key)!.add(charge));
        }
        continue;
      }
      let guard = 0;
      while (d.isBefore(projStart) && guard < 5000) {
        d = d.add(step.n, step.u);
        guard += 1;
      }
      guard = 0;
      while (d.isBefore(projEnd) && guard < 5000) {
        const key = d.format('YYYY-MM');
        if (projBuckets.has(key)) projBuckets.set(key, projBuckets.get(key)!.add(charge));
        d = d.add(step.n, step.u);
        guard += 1;
      }
    }

    return monthsList.map((m) => ({
      month: m,
      actual: actualBuckets.get(m)!.toFixed(2),
      estimated: estimatedBuckets.get(m)!.toFixed(2),
      projected: projBuckets.get(m)!.toFixed(2),
    }));
  }

  async balanceHistory(accountUuid: string, from?: Date, to?: Date): Promise<BalancePoint[]> {
    const rows = await this.snapshotsRepo.listForAccount(accountUuid, from, to);
    return rows.map((r) => ({
      balance: r.balance.toFixed(2),
      currency: r.currency,
      capturedAt: r.capturedAt.toISOString(),
    }));
  }

  /** Daily spend of one account over the last 30 complete UTC days. */
  async accountSpend(accountUuid: string): Promise<AccountSpend> {
    const account = await this.accountsRepo.findByUuid(accountUuid);
    if (!account) throw new NotFoundException('Account not found');
    const now = new Date();
    const { start, end } = spendWindow(now, SPEND_DAYS);
    const [charges, firstChargeAt, snapshots, anchor] = await Promise.all([
      this.paymentsRepo.chargesForAccount(accountUuid, start, end),
      this.paymentsRepo.firstChargeAt(accountUuid),
      this.snapshotsRepo.listForAccount(accountUuid, start),
      this.snapshotsRepo.lastBefore(accountUuid, start),
    ]);
    const result = accountSpend({
      charges: charges.map((c) => ({
        amount: new Decimal(c.amount.toString()),
        currency: c.currency,
        paymentDate: c.paymentDate,
      })),
      firstChargeAt,
      snapshots: (anchor ? [anchor, ...snapshots] : snapshots).map((s) => ({
        balance: new Decimal(s.balance.toString()),
        currency: s.currency,
        capturedAt: s.capturedAt,
      })),
      balanceCurrency: account.balanceCurrency,
      useSnapshots: !account.isPostpaid,
      days: SPEND_DAYS,
      now,
    });
    return {
      ...result,
      days: result.days.map((d) => ({ ...d, amount: d.amount?.toFixed(2) ?? null })),
      last7d: result.last7d?.toFixed(2) ?? null,
      last30d: result.last30d?.toFixed(2) ?? null,
      perDay: result.perDay?.toFixed(2) ?? null,
    };
  }
}

/**
 * Builds the provider/account columns shared by upcoming, overdue, top-up and runway rows. The
 * account label is only filled when its provider has several accounts: with one there is nothing
 * to tell apart.
 */
function ownerFieldsFactory(accounts: AccountWithProvider[]) {
  const byUuid = new Map(accounts.map((a) => [a.uuid, a]));
  const perProvider = new Map<string, number>();
  for (const a of accounts)
    perProvider.set(a.providerUuid, (perProvider.get(a.providerUuid) ?? 0) + 1);
  // Accepts an account row itself, or a service row pointing at one.
  return (row: { uuid: string; providerUuid: string; accountUuid?: string }) => {
    const accountUuid = row.accountUuid ?? row.uuid;
    const a = byUuid.get(accountUuid);
    const p = a?.provider;
    return {
      providerUuid: row.providerUuid,
      providerName: p?.name ?? '',
      accountUuid,
      // '' marks the original unlabelled account among several, so clients can name it "main".
      accountLabel: a && (perProvider.get(a.providerUuid) ?? 0) > 1 ? (a.label ?? '') : null,
      providerKind: p?.kind ?? 'manual',
      providerLoginUrl: p?.loginUrl ?? null,
      providerFaviconLink: p?.faviconLink ?? null,
      providerIconName: p?.iconName ?? null,
      providerIconBg: p?.iconBg ?? null,
    };
  };
}

/** Known account balances summed per currency (in first-seen order). */
function balancesOf(
  accounts: { balance: { toString(): string } | null; balanceCurrency: string | null }[],
): { amount: string; currency: string }[] {
  const sums = new Map<string, Decimal>();
  for (const a of accounts) {
    if (a.balance == null || !a.balanceCurrency) continue;
    const cur = sums.get(a.balanceCurrency) ?? ZERO();
    sums.set(a.balanceCurrency, cur.add(new Decimal(a.balance.toString())));
  }
  return [...sums].map(([currency, amount]) => ({ amount: amount.toFixed(2), currency }));
}

function bump(map: Map<string, Agg>, key: string, amount: Decimal): void {
  const cur = map.get(key) ?? { monthly: new Decimal(0), count: 0 };
  cur.monthly = cur.monthly.add(amount);
  cur.count += 1;
  map.set(key, cur);
}

/** Sum monthly-normalized tariffs of the current active services. */
function tariffForMonth(
  services: TariffService[],
  monthKey: string,
  toBase: (amount: Decimal, currency: string) => Decimal,
  opts: {
    respectCreatedAt: boolean;
    backdateFromPayments: boolean;
    earliestPaymentMonth: Map<string, string>;
  },
): Decimal {
  let total = ZERO();
  for (const s of services) {
    if (opts.respectCreatedAt) {
      let startKey = dayjs(s.createdAt).format('YYYY-MM');
      if (opts.backdateFromPayments) {
        const payKey = opts.earliestPaymentMonth.get(s.accountUuid);
        if (payKey && payKey < startKey) startKey = payKey;
      }
      if (startKey > monthKey) continue;
    }
    total = total.add(
      toBase(monthlyCost(new Decimal(s.cost.toString()), s.period as Period), s.currency),
    );
  }
  return total;
}
