import type { Period, Service } from '@infra/shared';
import dayjs, { type ManipulateType } from 'dayjs';

// Quick-bump advances by one full billing period; hourly/onetime fall back to a month.
const PERIOD_STEP: Partial<Record<Period, [number, ManipulateType]>> = {
  monthly: [1, 'month'],
  quarterly: [3, 'month'],
  yearly: [1, 'year'],
  weekly: [1, 'week'],
  daily: [1, 'day'],
};

/** Next billing date moved one period ahead, as midnight UTC. */
export function bumpedDate(s: Service): string | undefined {
  if (!s.nextBillingAt) return undefined;
  const [n, unit] = PERIOD_STEP[s.period] ?? [1, 'month'];
  // Slice the UTC date part before the math: dayjs(iso) parses in local time,
  // which shifts midnight-UTC dates by a day in negative-offset timezones.
  return dayjs(s.nextBillingAt.slice(0, 10)).add(n, unit).format('YYYY-MM-DD[T00:00:00.000Z]');
}

export interface BulkFailure {
  service: Service;
  error: unknown;
}

/** One request at a time; a failure doesn't stop the rest. */
export async function runForEach(
  targets: Service[],
  action: (s: Service) => Promise<unknown>,
): Promise<BulkFailure[]> {
  const failed: BulkFailure[] = [];
  for (const service of targets) {
    try {
      await action(service);
    } catch (error) {
      failed.push({ service, error });
    }
  }
  return failed;
}

/** What stays ticked after a run: everything it didn't touch, plus the services that failed. */
export function remainingSelection(
  selected: ReadonlySet<string>,
  targets: Service[],
  failed: BulkFailure[],
): Set<string> {
  const done = new Set(targets.map((s) => s.uuid));
  for (const f of failed) done.delete(f.service.uuid);
  return new Set([...selected].filter((uuid) => !done.has(uuid)));
}

/** Services a bulk on/off really changes: repeating "off" would pin a service against sync. */
export const needingSwitch = (services: Service[], isActive: boolean): Service[] =>
  services.filter((s) => s.isActive !== isActive);

/** One renewal of a service: the same service at its next date is a different one. */
export const renewalKey = (s: Service): string => `${s.uuid}:${s.nextBillingAt}`;

interface RenewSteps {
  /** Omitted when only the date moves. */
  pay?: (s: Service) => Promise<unknown>;
  moveDate: (s: Service, nextBillingAt: string) => Promise<unknown>;
  /** Renewals whose payment went through but whose date update failed: a retry must not pay twice. */
  paid: Set<string>;
}

/** Payment first: if it fails, nothing has changed for this service. */
export async function renewService(s: Service, { pay, moveDate, paid }: RenewSteps): Promise<void> {
  const next = bumpedDate(s);
  if (!next) return;
  const renewal = renewalKey(s);
  if (pay && !paid.has(renewal)) {
    await pay(s);
    paid.add(renewal);
  }
  await moveDate(s, next);
  paid.delete(renewal);
}
