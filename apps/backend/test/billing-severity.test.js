// Truth table for the charge-coverage severity ladder. Run against the compiled dist.
// The upcoming window spans daysUntil 0..14 (isBefore(now+14d) on instants, whole-day diff).
const test = require('node:test');
const assert = require('node:assert/strict');
const { chargeSeverity } = require('../dist/common/billing-severity.js');

test('insufficient balance within 7 days is critical', () => {
  assert.equal(chargeSeverity(false, 0, false), 'critical');
  assert.equal(chargeSeverity(false, 7, false), 'critical');
});

test('insufficient balance beyond 7 days downgrades to warning', () => {
  assert.equal(chargeSeverity(false, 8, false), 'warning');
  assert.equal(chargeSeverity(false, 14, false), 'warning');
});

test('unknown coverage within 7 days is critical for non-postpaid', () => {
  assert.equal(chargeSeverity(null, 0, false), 'critical');
  assert.equal(chargeSeverity(null, 5, false), 'critical');
  assert.equal(chargeSeverity(null, 7, false), 'critical');
});

test('unknown + imminent: critical wins over the ≤3-day warning', () => {
  assert.equal(chargeSeverity(null, 3, false), 'critical');
});

test('unknown coverage 8-14 days out stays ok', () => {
  assert.equal(chargeSeverity(null, 8, false), 'ok');
  assert.equal(chargeSeverity(null, 14, false), 'ok');
});

test('postpaid never goes critical on unknown coverage', () => {
  assert.equal(chargeSeverity(null, 5, true), 'ok');
  assert.equal(chargeSeverity(null, 7, true), 'ok');
  assert.equal(chargeSeverity(null, 8, true), 'ok');
  assert.equal(chargeSeverity(null, 2, true), 'warning'); // date proximity still warns
});

test('covered charge follows date proximity only', () => {
  assert.equal(chargeSeverity(true, 0, false), 'warning');
  assert.equal(chargeSeverity(true, 3, false), 'warning');
  assert.equal(chargeSeverity(true, 4, false), 'ok');
});

// Unreachable today (postpaid providers never get covered=false), but pins the intended
// precedence: a known shortfall beats the postpaid mute if hasPrepaid ever changes.
test('explicit shortfall stays critical even for postpaid', () => {
  assert.equal(chargeSeverity(false, 5, true), 'critical');
});
