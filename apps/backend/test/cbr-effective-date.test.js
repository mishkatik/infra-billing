// The CBR feed is published a day ahead: from ~11:30 MSK it carries the next day's rate, and
// the archive must be keyed by that effective date rather than the fetch date.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { CbrRateProvider } = require('../dist/currency/cbr.rate-provider.js');

const provider = new CbrRateProvider();

const stub = async (body) => {
  const orig = axios.get;
  axios.get = async () => ({ data: body });
  try {
    return await provider.fetchRates(new AbortController().signal);
  } finally {
    axios.get = orig;
  }
};

const FEED = {
  Date: '2026-07-29T11:30:00+03:00',
  Valute: {
    USD: { CharCode: 'USD', Nominal: 1, Value: 78.698 },
    JPY: { CharCode: 'JPY', Nominal: 100, Value: 47.6732 },
  },
};

test('effective day comes from the feed, not from the clock', async () => {
  const snap = await stub(FEED);
  // Fetched on the 28th, effective the 29th.
  assert.equal(snap.day, '2026-07-29');
});

test('the MSK timestamp is not shifted into the previous UTC day', async () => {
  const snap = await stub({ ...FEED, Date: '2026-01-01T11:30:00+03:00' });
  assert.equal(snap.day, '2026-01-01');
});

test('quotes are per-nominal and include the RUB base', async () => {
  const snap = await stub(FEED);
  const byCode = new Map(snap.quotes.map((q) => [q.code, q.perRub.toString()]));
  assert.equal(byCode.get('USD'), '78.698');
  assert.equal(byCode.get('JPY'), '0.476732'); // Nominal 100
  assert.equal(byCode.get('RUB'), '1');
});

test('a feed without a date falls back to today rather than throwing', async () => {
  const snap = await stub({ Valute: FEED.Valute });
  assert.match(snap.day, /^\d{4}-\d{2}-\d{2}$/);
});
