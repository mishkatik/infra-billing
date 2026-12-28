// Unit tests for the quiet-hours window math.
const test = require('node:test');
const assert = require('node:assert/strict');
const { quietHoursRemainingMs } = require('../dist/notifications/quiet-hours.js');

const MIN = 60_000;
const win = (start, end, tz = 'Europe/Moscow', enabled = true) => ({
  quietHoursEnabled: enabled,
  quietHoursStart: start,
  quietHoursEnd: end,
  quietHoursTimezone: tz,
});

test('off when the switch is off', () => {
  assert.equal(quietHoursRemainingMs(win('00:00', '23:59', 'UTC', false), new Date()), 0);
});

test('start == end is an empty window', () => {
  assert.equal(
    quietHoursRemainingMs(win('09:00', '09:00', 'UTC'), new Date('2026-10-23T09:00:00Z')),
    0,
  );
});

test('window wrapping midnight, evaluated in the zone', () => {
  // 23:30 MSK = 20:30 UTC → 9h30m left until 09:00 MSK.
  assert.equal(
    quietHoursRemainingMs(win('22:00', '09:00'), new Date('2026-10-23T20:30:00Z')),
    570 * MIN,
  );
  // 02:00 MSK = 23:00 UTC of the previous day → 7h left.
  assert.equal(
    quietHoursRemainingMs(win('22:00', '09:00'), new Date('2026-10-22T23:00:00Z')),
    420 * MIN,
  );
  // 09:00 MSK sharp: the end is exclusive.
  assert.equal(quietHoursRemainingMs(win('22:00', '09:00'), new Date('2026-10-23T06:00:00Z')), 0);
  // 21:59 MSK: not yet.
  assert.equal(quietHoursRemainingMs(win('22:00', '09:00'), new Date('2026-10-23T18:59:00Z')), 0);
  // 22:00 MSK sharp: the start is inclusive.
  assert.equal(
    quietHoursRemainingMs(win('22:00', '09:00'), new Date('2026-10-23T19:00:00Z')),
    660 * MIN,
  );
});

test('same-day window', () => {
  const s = win('13:00', '15:00', 'UTC');
  assert.equal(quietHoursRemainingMs(s, new Date('2026-10-23T14:00:00Z')), 60 * MIN);
  assert.equal(quietHoursRemainingMs(s, new Date('2026-10-23T15:00:00Z')), 0);
  assert.equal(quietHoursRemainingMs(s, new Date('2026-10-23T12:59:59Z')), 0);
});

test('seconds into the current minute are subtracted', () => {
  const ms = quietHoursRemainingMs(
    win('13:00', '15:00', 'UTC'),
    new Date('2026-10-23T14:58:30.250Z'),
  );
  assert.equal(ms, 2 * MIN - 30_250);
});

test('half-hour offset zone', () => {
  // 23:00 IST = 17:30 UTC → 30 min left until 23:30 IST.
  const s = win('22:00', '23:30', 'Asia/Kolkata');
  assert.equal(quietHoursRemainingMs(s, new Date('2026-10-23T17:30:00Z')), 30 * MIN);
});

test('null zone falls back to UTC', () => {
  const s = win('13:00', '15:00', null);
  assert.equal(quietHoursRemainingMs(s, new Date('2026-10-23T14:00:00Z')), 60 * MIN);
});
