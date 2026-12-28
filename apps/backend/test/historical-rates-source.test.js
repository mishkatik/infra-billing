// getHistoricalRates() must respect rateSource — in manual mode a backfilled CBR archive
// must not shadow the owner's own rates.
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const { CurrencyService } = require('../dist/currency/currency.service.js');

const day = (s) => new Date(`${s}T00:00:00.000Z`);

// Archive holds a CBR-sourced USD series and a CMC-sourced USDT series.
const archive = [
  { code: 'USD', rateDate: day('2025-06-01'), rate: '90.00000000', source: 'cbr' },
  { code: 'USDT', rateDate: day('2025-06-01'), rate: '95.00000000', source: 'cmc' },
];

const build = (rateSource) =>
  new CurrencyService(
    { find: async () => ({ baseCurrency: 'RUB', rateSource }) },
    // Latest rates: the owner's manual USD rate is 100.
    {
      listByBaseDesc: async () => [
        { code: 'USD', base: 'RUB', rate: '100', source: 'manual', capturedAt: new Date() },
      ],
    },
    { listByBaseAsc: async () => archive },
    undefined,
    undefined,
    undefined,
    undefined,
  );

test('cbr mode applies the archived CBR rate to past dates', async () => {
  const svc = build('cbr');
  const hist = await svc.getHistoricalRates();
  assert.equal(hist.ratesOn(day('2025-06-15')).get('USD').toString(), '90');
});

test('manual mode ignores the CBR archive and keeps the manual rate', async () => {
  const svc = build('manual');
  const hist = await svc.getHistoricalRates();
  // Otherwise spend converts at CBR while service costs use the manual rate.
  assert.equal(hist.ratesOn(day('2025-06-15')).get('USD').toString(), '100');
});

test('manual mode still uses the USDT archive — it is priced outside rateSource', async () => {
  const svc = build('manual');
  const hist = await svc.getHistoricalRates();
  assert.equal(hist.ratesOn(day('2025-06-15')).get('USDT').toString(), '95');
});

test('a caller-supplied rate map avoids reloading the latest-rates table', async () => {
  let loads = 0;
  const svc = new CurrencyService(
    { find: async () => ({ baseCurrency: 'RUB', rateSource: 'cbr' }) },
    {
      listByBaseDesc: async () => {
        loads += 1;
        return [];
      },
    },
    { listByBaseAsc: async () => archive },
    undefined,
    undefined,
    undefined,
    undefined,
  );
  await svc.getHistoricalRates(new Map([['RUB', new Decimal(1)]]));
  assert.equal(loads, 0);
  await svc.getHistoricalRates();
  assert.equal(loads, 1);
});
