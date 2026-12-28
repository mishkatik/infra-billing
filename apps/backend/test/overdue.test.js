// Unit tests for the overdue-billing day math. Run against the compiled dist.
// Dates are built without a Z suffix (local-time parsing) so the startOf('day')
// arithmetic is deterministic in any dev-machine timezone, not just the UTC container.
// The cut is the calendar day: a charge dated today is still upcoming, not overdue.
const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const { overdueDays } = require('../dist/common/overdue.js');

const now = dayjs('2026-07-10 12:00:00');
const d = (s) => new Date(dayjs(s).valueOf());

test('past date yields whole calendar days overdue', () => {
  assert.equal(overdueDays(d('2026-07-05 09:00:00'), now), 5);
});

test('yesterday is 1 day overdue however late in that day it was dated', () => {
  assert.equal(overdueDays(d('2026-07-09 00:00:00'), now), 1);
  assert.equal(overdueDays(d('2026-07-09 23:59:00'), now), 1);
  assert.equal(overdueDays(d('2026-07-09 23:59:59.999'), now), 1);
});

test('a charge dated today is not overdue at any time of day (upcoming path, daysUntil 0)', () => {
  assert.equal(overdueDays(d('2026-07-10 00:00:00'), now), null);
  assert.equal(overdueDays(d('2026-07-10 08:00:00'), now), null);
  assert.equal(overdueDays(d('2026-07-10 18:00:00'), now), null);
});

test('midnight rollover: the first cron tick of the billing day does not flag it', () => {
  // The reported bug: hourly cron at 00:00:00.5 on the billing day itself.
  const due = d('2026-07-10 00:00:00');
  assert.equal(overdueDays(due, dayjs('2026-07-10 00:00:00.500')), null);
  assert.equal(overdueDays(due, dayjs('2026-07-10 23:59:59')), null);
  // ...and the first tick of the next day does, with a full day counted.
  assert.equal(overdueDays(due, dayjs('2026-07-11 00:00:00.500')), 1);
});

test('the evening before the billing day is not overdue either', () => {
  assert.equal(overdueDays(d('2026-07-10 00:00:00'), dayjs('2026-07-09 23:59:00')), null);
});

test('future dates are not overdue', () => {
  assert.equal(overdueDays(d('2026-07-12 00:00:00'), now), null);
});

test('undated service is excluded', () => {
  assert.equal(overdueDays(null, now), null);
});

test('never returns 0: result is null or a positive day count', () => {
  for (const s of ['2026-07-10 00:00:00', '2026-07-10 11:59:59', '2026-07-09 23:59:59']) {
    const r = overdueDays(d(s), now);
    assert.ok(r === null || r >= 1, `${s} -> ${r}`);
  }
});
