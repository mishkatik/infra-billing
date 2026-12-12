import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression, SchedulerRegistry } from '@nestjs/schedule';
import dayjs from 'dayjs';
import { NotificationLogRepository } from '@repositories/notification-log/notification-log.repository';
import { SettingsRepository } from '@repositories/settings/settings.repository';
import { SyncRunsRepository } from '@repositories/sync-runs/sync-runs.repository';
import { AnalyticsService } from '../analytics/analytics.service';
import {
  isDepleted,
  lowBalanceMessage,
  lowRunwayMessage,
  overdueBillingMessage,
  sampleMessages,
  syncErrorMessage,
  syncRecoveredMessage,
  unknownCoverageMessage,
  upcomingBillingMessage,
} from './messages';
import { quietHoursRemainingMs } from './quiet-hours';
import { TelegramService } from './telegram.service';

const THROTTLE_HOURS = 24;
const DEFAULT_UPCOMING_BILLING_DAYS = 3; // fallback only, until the Settings row exists
// Longer than the worst quiet-hours hold, so a recovery is still announced after the night.
const RECOVERY_LOOKBACK_DAYS = 7;
const QUIET_HOURS_TIMEOUT_NAME = 'notifications-quiet-hours';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private inFlight: Promise<number> | null = null;

  constructor(
    private readonly settings: SettingsRepository,
    private readonly syncRuns: SyncRunsRepository,
    private readonly notificationLog: NotificationLogRepository,
    private readonly analytics: AnalyticsService,
    private readonly telegram: TelegramService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  /**
   * Evaluate alert conditions and send (throttled) Telegram messages. Returns count sent.
   * Overlapping calls share one run: the throttle check and the log write sit on either side of
   * the Telegram call, so two runs at once (the hourly cron and the quiet-hours timeout both fire
   * when the window ends on a whole hour) would each pass the check and send everything twice.
   */
  checkAndNotify(): Promise<number> {
    this.inFlight ??= this.runChecks().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runChecks(): Promise<number> {
    if (!(await this.telegram.isEnabled())) return 0;

    const settings = await this.settings.find();
    const quietMs = settings ? quietHoursRemainingMs(settings) : 0;
    if (quietMs > 0) {
      this.deferUntilQuietEnds(quietMs);
      return 0;
    }
    const upcomingDays = settings?.upcomingBillingDays ?? DEFAULT_UPCOMING_BILLING_DAYS;
    const summary = await this.analytics.summary();
    let sent = 0;

    // 1) Critical upcoming charges (same definition as the dashboard plate). covered=false →
    //    the balance won't cover it; covered=null → the panel can't see a balance (manual kind /
    //    no balance API) — honest "go check the cabinet" alert instead of a fake balance claim.
    for (const ub of summary.upcomingBillings) {
      if (ub.severity !== 'critical') continue;
      const unknown = ub.covered === null;
      const html = unknown ? unknownCoverageMessage(ub) : lowBalanceMessage(ub);
      const key = unknown ? `unknown-coverage:${ub.serviceUuid}` : `low-balance:${ub.serviceUuid}`;
      if (await this.maybeSend(key, html)) sent += 1;
    }

    // 1b) Low runway: a prepaid account whose balance is estimated to drain
    //     within ~3 days (severity "critical": same threshold as the dashboard runway card).
    //     Running out is news even right after a "running low" alert, hence its own key.
    for (const r of summary.balanceRunway) {
      if (r.severity !== 'critical') continue;
      const html = lowRunwayMessage(r);
      const key = isDepleted(r) ? `runway-depleted:${r.accountUuid}` : `runway:${r.accountUuid}`;
      if (await this.maybeSend(key, html)) sent += 1;
    }

    // 1c) Overdue: the billing date already passed. Dedup key has no date part, so like the
    //     low-balance alert it repeats daily (24h throttle) until paid or the date moves forward.
    for (const ob of summary.overdueBillings) {
      const html = overdueBillingMessage(ob);
      if (await this.maybeSend(`overdue:${ob.serviceUuid}`, html)) sent += 1;
    }

    // 2) Upcoming billings within N days.
    const horizon = dayjs().add(upcomingDays, 'day');
    for (const ub of summary.upcomingBillings) {
      if (dayjs(ub.nextBillingAt).isAfter(horizon)) continue;
      const day = dayjs(ub.nextBillingAt).format('YYYY-MM-DD');
      const html = upcomingBillingMessage(ub, day);
      if (await this.maybeSend(`upcoming:${ub.serviceUuid}:${day}`, html)) sent += 1;
    }

    // 3) Sync errors in the last 24h (one per account). An account whose newest run already
    //    succeeded is skipped: a blip the next sync fixed isn't worth an alert plus a recovery.
    const since = dayjs().subtract(THROTTLE_HOURS, 'hour').toDate();
    const errorRuns = await this.syncRuns.listErrorsSince(since);
    const errorAccounts = [...new Set(errorRuns.map((r) => r.accountUuid))];
    const latestByAccount = new Map(
      (await this.syncRuns.latestFinished(errorAccounts)).map((r) => [r.accountUuid, r]),
    );
    const seenAccounts = new Set<string>();
    for (const run of errorRuns) {
      if (seenAccounts.has(run.accountUuid)) continue;
      seenAccounts.add(run.accountUuid);
      if (latestByAccount.get(run.accountUuid)?.status === 'ok') continue;
      const { provider, label } = run.account;
      const html = syncErrorMessage(
        provider.name,
        run.error ?? 'unknown error',
        provider.loginUrl,
        provider._count.accounts > 1 ? (label ?? '') : null,
      );
      if (await this.maybeSend(`sync-error:${run.accountUuid}`, html)) sent += 1;
    }

    // 3b) Recovery: only for accounts we actually alerted about, once per alert, after a run
    //     finished OK later than that alert. Not throttled by maybeSend — a second failure a few
    //     hours later deserves its own "back to normal".
    sent += await this.notifyRecoveredSyncs();

    if (sent > 0) this.logger.log(`Notifications sent: ${sent}`);
    return sent;
  }

  private async notifyRecoveredSyncs(): Promise<number> {
    const since = dayjs().subtract(RECOVERY_LOOKBACK_DAYS, 'day').toDate();
    const alerted = await this.notificationLog.lastSentByPrefix('sync-error:', since);
    if (alerted.size === 0) return 0;
    const accounts = [...alerted.keys()].map((k) => k.slice('sync-error:'.length));
    let sent = 0;
    for (const run of await this.syncRuns.latestFinished(accounts)) {
      const alertedAt = alerted.get(`sync-error:${run.accountUuid}`)!;
      if (run.status !== 'ok' || run.finishedAt! <= alertedAt) continue;
      const key = `sync-recovered:${run.accountUuid}`;
      if (await this.notificationLog.wasSentSince(key, alertedAt)) continue;
      const { provider, label } = run.account;
      const html = syncRecoveredMessage(
        provider.name,
        provider.loginUrl,
        provider._count.accounts > 1 ? (label ?? '') : null,
      );
      if (await this.telegram.send(html)) {
        await this.notificationLog.record(key);
        sent += 1;
      }
    }
    return sent;
  }

  /** Send one sample of every notification type to preview formats. Ignores throttling. */
  async sendSamples(): Promise<number> {
    let sent = 0;
    for (const html of sampleMessages()) {
      if (await this.telegram.send(html)) sent += 1;
    }
    return sent;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async scheduled(): Promise<void> {
    try {
      await this.checkAndNotify();
    } catch (e) {
      this.logger.error('Notification check failed', e instanceof Error ? e.stack : String(e));
    }
  }

  /**
   * Re-run the checks right when the quiet window closes instead of on the next hourly tick.
   * If the window was moved meanwhile, that run lands inside it again and re-arms itself.
   */
  private deferUntilQuietEnds(ms: number): void {
    if (this.scheduler.doesExist('timeout', QUIET_HOURS_TIMEOUT_NAME)) {
      this.scheduler.deleteTimeout(QUIET_HOURS_TIMEOUT_NAME);
    }
    // A second past the boundary, so the local clock already reads the end minute.
    const timeout = setTimeout(() => {
      this.scheduler.deleteTimeout(QUIET_HOURS_TIMEOUT_NAME);
      void this.scheduled();
    }, ms + 1000);
    this.scheduler.addTimeout(QUIET_HOURS_TIMEOUT_NAME, timeout);
    this.logger.debug(`Quiet hours: notifications held for ${Math.ceil(ms / 60_000)} min`);
  }

  /** Send only if the same dedup key hasn't been sent within THROTTLE_HOURS. */
  private async maybeSend(dedupKey: string, html: string): Promise<boolean> {
    const since = dayjs().subtract(THROTTLE_HOURS, 'hour').toDate();
    if (await this.notificationLog.wasSentSince(dedupKey, since)) return false;
    const ok = await this.telegram.send(html);
    if (ok) await this.notificationLog.record(dedupKey);
    return ok;
  }
}
