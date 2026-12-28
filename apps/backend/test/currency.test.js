// Unit tests for currency conversion via RUB.
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const { CurrencyService } = require('../dist/currency/currency.service.js');

// convert() is pure given a rates map — construct with no deps.
const svc = new CurrencyService(undefined, undefined, undefined);
const rates = new Map([
  ['RUB', new Decimal(1)],
  ['USD', new Decimal(90)],
  ['EUR', new Decimal(100)],
]);

test('convert through RUB', () => {
  assert.equal(svc.convert(new Decimal(100), 'USD', 'RUB', rates).toString(), '9000');
  assert.equal(svc.convert(new Decimal(9000), 'RUB', 'USD', rates).toString(), '100');
  assert.equal(svc.convert(new Decimal(100), 'USD', 'EUR', rates).toString(), '90');
  assert.equal(svc.convert(new Decimal(50), 'RUB', 'RUB', rates).toString(), '50');
});

test('convert with a missing rate falls back to the original amount', () => {
  assert.equal(svc.convert(new Decimal(10), 'GBP', 'RUB', rates).toString(), '10');
});
