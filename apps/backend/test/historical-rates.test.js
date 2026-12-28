// Unit tests for the as-of-date rate index used to value past spend.
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const { HistoricalRates, utcDay } = require('../dist/currency/historical-rates.js');

const latest = new Map([
  ['RUB', new Decimal(1)],
  ['USD', new Decimal(78)],
  ['EUR', new Decimal(88)],
]);

// Sparse on purpose: CBR publishes Tue-Sat only, so gaps are the normal case.
const rows = [
  { code: 'USD', day: '2025-02-21', rate: new Decimal(90) },
  { code: 'USD', day: '2025-02-25', rate: new Decimal(89) },
  { code: 'USD', day: '2026-07-27', rate: new Decimal(78.02) },
  { code: 'EUR', day: '2025-09-15', rate: new Decimal(99) },
];
const hist = new HistoricalRates(rows, latest);

const on = (iso) => hist.ratesOn(new Date(iso));

test('picks the newest rate on or before the date', () => {
  assert.equal(on('2025-02-21T00:00:00Z').get('USD').toString(), '90');
  assert.equal(on('2025-02-24T12:00:00Z').get('USD').toString(), '90');
  assert.equal(on('2025-02-25T00:00:00Z').get('USD').toString(), '89');
  assert.equal(on('2026-01-01T00:00:00Z').get('USD').toString(), '89');
});

test('dates before the archive use the oldest known rate, not today rate', () => {
  assert.equal(on('2024-01-01T00:00:00Z').get('USD').toString(), '90');
});

test('a currency missing from the archive keeps today rate', () => {
  // GBP was never backfilled; it must not vanish from the map, or convert() would leave
  // the amount unconverted.
  const withGbp = new HistoricalRates(rows, new Map([...latest, ['GBP', new Decimal(103)]]));
  const map = withGbp.ratesOn(new Date('2025-06-01T00:00:00Z'));
  assert.equal(map.get('GBP').toString(), '103');
  assert.equal(map.get('RUB').toString(), '1');
});

test('each currency resolves independently', () => {
  const map = on('2025-10-01T00:00:00Z');
  assert.equal(map.get('USD').toString(), '89');
  assert.equal(map.get('EUR').toString(), '99');
});

test('lookups are cached per UTC day', () => {
  assert.equal(on('2025-03-01T01:00:00Z'), on('2025-03-01T23:00:00Z'));
  assert.notEqual(on('2025-03-01T01:00:00Z'), on('2025-03-02T01:00:00Z'));
});

test('utcDay uses UTC, not the local zone', () => {
  assert.equal(utcDay(new Date('2025-03-01T23:30:00Z')), '2025-03-01');
  assert.equal(utcDay(new Date('2025-03-01T00:30:00Z')), '2025-03-01');
});

test('an empty archive degrades to today rates', () => {
  const empty = new HistoricalRates([], latest);
  assert.equal(empty.isEmpty, true);
  assert.equal(empty.ratesOn(new Date('2025-02-21T00:00:00Z')).get('USD').toString(), '78');
});
