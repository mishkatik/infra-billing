// A "sync recovered" ping goes out only after an error alert was actually sent, once per alert,
// and a failure the next sync already fixed produces neither message.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { NotificationsService } = require('../dist/notifications/notifications.service.js');

const account = {
  label: null,
  provider: { name: 'Hetzner', loginUrl: null, _count: { accounts: 1 } },
};
const ago = (min) => new Date(Date.now() - min * 60_000);
const run = (status, finishedMin) => ({
  accountUuid: 'a1',
  status,
  error: status === 'error' ? 'HTTP 502' : null,
  finishedAt: ago(finishedMin),
  account,
});

function build(runs) {
  const sent = [];
  const log = []; // { key, at }
  const svc = new NotificationsService(
    { find: async () => ({ quietHoursEnabled: false, upcomingBillingDays: 3 }) },
    {
      listErrorsSince: async () =>
        runs.filter((r) => r.status === 'error').sort((a, b) => b.finishedAt - a.finishedAt),
      latestFinished: async (ids) =>
        ids.flatMap((id) => {
          const own = runs.filter((r) => r.accountUuid === id);
          return own.length ? [own.reduce((a, b) => (a.finishedAt > b.finishedAt ? a : b))] : [];
        }),
    },
    {
      wasSentSince: async (key, since) => log.some((e) => e.key === key && e.at >= since),
      lastSentByPrefix: async (prefix) => {
        const m = new Map();
        for (const e of log) if (e.key.startsWith(prefix)) m.set(e.key, e.at);
        return m;
      },
      record: async (key) => log.push({ key, at: new Date() }),
    },
    { summary: async () => ({ upcomingBillings: [], balanceRunway: [], overdueBillings: [] }) },
    { isEnabled: async () => true, send: async (html) => sent.push(html) > 0 },
    {},
  );
  return { svc, sent, runs, log };
}

test('error alert, then one recovery after a successful run', async () => {
  const { svc, sent, runs, log } = build([run('error', 30)]);
  assert.equal(await svc.checkAndNotify(), 1);
  assert.match(sent[0], /Ошибка синхронизации/);

  assert.equal(await svc.checkAndNotify(), 0); // still failing, throttled, nothing recovered

  log[0].at = ago(20); // alert was sent before the fix below
  runs.push(run('ok', 5));
  assert.equal(await svc.checkAndNotify(), 1);
  assert.match(sent[1], /Синхронизация восстановлена/);

  assert.equal(await svc.checkAndNotify(), 0); // once per alert
  assert.equal(sent.length, 2);
});

test('a failure fixed before any alert sends nothing', async () => {
  const { svc, sent } = build([run('error', 30), run('ok', 10)]);
  assert.equal(await svc.checkAndNotify(), 0);
  assert.equal(sent.length, 0);
});
