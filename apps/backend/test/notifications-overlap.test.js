// Two alert checks running at once must not send the same alert twice. When the quiet window
// ends on a whole hour, the hourly cron and the quiet-hours timeout fire a second apart; the
// throttle check and the log write are separate steps around a slow Telegram call, so the second
// run used to catch up with the first and duplicate everything from that point on.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { NotificationsService } = require('../dist/notifications/notifications.service.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const owner = { providerName: 'Selectel', accountLabel: null, providerLoginUrl: null };
const soon = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
const upcoming = (serviceUuid, name) => ({
  ...owner,
  serviceUuid,
  name,
  cost: '80.00',
  currency: 'USD',
  nextBillingAt: soon,
  daysUntil: 1,
  severity: 'warning',
  covered: true,
});

function build() {
  const sent = [];
  const log = new Map();
  const settings = {
    find: async () => ({ quietHoursEnabled: false, upcomingBillingDays: 3 }),
  };
  const syncRuns = { listErrorsSince: async () => [], latestFinished: async () => [] };
  const notificationLog = {
    wasSentSince: async (key) => log.has(key),
    lastSentByPrefix: async () => new Map(),
    record: async (key) => {
      log.set(key, new Date());
    },
  };
  const analytics = {
    summary: async () => ({
      upcomingBillings: [upcoming('s1', 'Website Protection'), upcoming('s2', 'Dedicated server')],
      balanceRunway: [
        {
          ...owner,
          accountUuid: 'a1',
          severity: 'critical',
          daysLeft: 3,
          hoursLeft: 76,
          burnPerDay: '500.00',
          balance: '1600.00',
          currency: 'RUB',
        },
      ],
      overdueBillings: [],
    }),
  };
  const telegram = {
    isEnabled: async () => true,
    send: async (html) => {
      await sleep(30);
      sent.push(html);
      return true;
    },
  };
  const svc = new NotificationsService(
    settings,
    syncRuns,
    notificationLog,
    analytics,
    telegram,
    {},
  );
  return { svc, sent };
}

test('overlapping checks send each alert once', async () => {
  const { svc, sent } = build();
  const first = svc.checkAndNotify();
  await sleep(10);
  const second = svc.checkAndNotify();
  await Promise.all([first, second]);
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent).size, 3);
});

test('a check after the previous one finished is throttled, not merged', async () => {
  const { svc, sent } = build();
  assert.equal(await svc.checkAndNotify(), 3);
  assert.equal(await svc.checkAndNotify(), 0);
  assert.equal(sent.length, 3);
});
