// Unit tests for the shared connector currency normalizer (deduped from HostBill + BILLmanager).
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCurrency } = require('../dist/connectors/common/currency.js');

test('normalizeCurrency: ISO codes pass through unchanged', () => {
  assert.equal(normalizeCurrency('USD'), 'USD');
  assert.equal(normalizeCurrency('EUR'), 'EUR');
  assert.equal(normalizeCurrency('RUB'), 'RUB');
});

test('normalizeCurrency: localized labels map to ISO', () => {
  assert.equal(normalizeCurrency('$'), 'USD');
  assert.equal(normalizeCurrency('руб.'), 'RUB'); // strips the dot
  assert.equal(normalizeCurrency('€'), 'EUR');
  assert.equal(normalizeCurrency('£'), 'GBP'); // added in the dedup
  assert.equal(normalizeCurrency('₸'), 'KZT');
  assert.equal(normalizeCurrency('₴'), 'UAH');
  assert.equal(normalizeCurrency('₺'), 'TRY'); // Turkish lira symbol (HostBill balance/cost)
  assert.equal(normalizeCurrency('TL'), 'TRY'); // legacy lira code
  assert.equal(normalizeCurrency('TRY', 'USD'), 'TRY'); // ISO passes through despite USD fallback
});

test('normalizeCurrency: unknown label falls back (default RUB, override per provider)', () => {
  assert.equal(normalizeCurrency('???'), 'RUB'); // default
  assert.equal(normalizeCurrency('???', 'USD'), 'USD'); // HostBill default
  assert.equal(normalizeCurrency(undefined, 'USD'), 'USD');
});
