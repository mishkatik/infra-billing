// Parsing of the CBR XML_dynamic feed (windows-1251, comma decimals, per-record Nominal).
const test = require('node:test');
const assert = require('node:assert/strict');
const { CbrHistoryProvider } = require('../dist/currency/cbr-history.provider.js');

const provider = new CbrHistoryProvider();

// Encode as windows-1251 the way the real feed arrives.
const win1251 = (s) => {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c >= 0x410 && c <= 0x44f) out.push(c - 0x410 + 0xc0);
    else out.push(0x3f);
  }
  return Uint8Array.from(out);
};

const feed = (records) =>
  win1251(
    `<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01235" name="Foreign Currency Market Dynamic">${records}</ValCurs>`,
  ).buffer;

const stub = (body) => {
  const p = new CbrHistoryProvider();
  // Only the transport is faked; parsing is under test.
  const axios = require('axios');
  const orig = axios.get;
  axios.get = async () => ({ data: body });
  return { p, restore: () => (axios.get = orig) };
};

test('supports only currencies with a known CBR id', () => {
  assert.equal(provider.supports('USD'), true);
  assert.equal(provider.supports('TRY'), true);
  assert.equal(provider.supports('USDT'), false);
  assert.equal(provider.supports('RUB'), false);
});

test('parses dates, comma decimals and per-record Nominal', async () => {
  const { p, restore } = stub(
    feed(
      '<Record Date="03.06.2025" Id="R01235"><Nominal>1</Nominal><Value>79,1285</Value><VunitRate>79,1285</VunitRate></Record>' +
        '<Record Date="04.06.2025" Id="R01235"><Nominal>10</Nominal><Value>788,5490</Value><VunitRate>78,854900</VunitRate></Record>',
    ),
  );
  try {
    const q = await p.fetchRange('USD', new Date(), new Date(), new AbortController().signal);
    assert.equal(q.length, 2);
    assert.equal(q[0].day, '2025-06-03');
    assert.equal(q[0].rate.toString(), '79.1285');
    // Nominal is per-record; a hardcoded one yields 10x-wrong history.
    assert.equal(q[1].day, '2025-06-04');
    assert.equal(q[1].rate.toString(), '78.8549');
  } finally {
    restore();
  }
});

test('an empty range is not an error, just no quotes', async () => {
  const { p, restore } = stub(feed(''));
  try {
    const q = await p.fetchRange('USD', new Date(), new Date(), new AbortController().signal);
    assert.deepEqual(q, []);
  } finally {
    restore();
  }
});

test('the parameter-error body throws instead of looking like an empty range', async () => {
  // CBR answers every error with HTTP 200.
  const { p, restore } = stub(win1251('<ValCurs>Error in parameters</ValCurs>').buffer);
  try {
    await assert.rejects(
      () => p.fetchRange('USD', new Date(), new Date(), new AbortController().signal),
      /rejected the request/,
    );
  } finally {
    restore();
  }
});

test('an unknown currency yields no request and no quotes', async () => {
  const q = await provider.fetchRange('XXX', new Date(), new Date(), new AbortController().signal);
  assert.deepEqual(q, []);
});
