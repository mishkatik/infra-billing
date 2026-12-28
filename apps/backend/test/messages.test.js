// Unit tests for Telegram message helpers — provider deeplink building and templates.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  accountDisplayName,
  lowRunwayMessage,
  overdueBillingMessage,
  providerLink,
  sampleMessages,
  syncErrorMessage,
  unknownCoverageMessage,
} = require('../dist/notifications/messages.js');

test('providerLink wraps the bold name in an <a> for a valid http(s) URL', () => {
  assert.equal(
    providerLink('Acme', 'https://panel.acme.com'),
    '<a href="https://panel.acme.com/"><b>Acme</b></a>',
  );
});

test('providerLink falls back to plain bold when there is no URL', () => {
  assert.equal(providerLink('Acme', null), '<b>Acme</b>');
  assert.equal(providerLink('Acme', ''), '<b>Acme</b>');
  assert.equal(providerLink('Acme', undefined), '<b>Acme</b>');
});

test('providerLink rejects non-http(s) schemes (no href injected)', () => {
  assert.equal(providerLink('Acme', 'javascript:alert(1)'), '<b>Acme</b>');
  assert.equal(providerLink('Acme', 'not a url'), '<b>Acme</b>');
});

test('providerLink HTML-escapes the name and the href', () => {
  assert.equal(
    providerLink('A & B', 'https://x.com/?a=1&b=2'),
    '<a href="https://x.com/?a=1&amp;b=2"><b>A &amp; B</b></a>',
  );
});

test('unknownCoverageMessage asks to check coverage and claims no balance', () => {
  const msg = unknownCoverageMessage({
    serviceUuid: '00000000-0000-0000-0000-000000000000',
    name: 'demo-vps',
    providerName: 'Провайдер',
    providerLoginUrl: 'https://example.com',
    cost: '499.00',
    currency: 'EUR',
    daysUntil: 5,
  });
  assert.match(msg, /проверь покрытие/);
  assert.match(msg, /499\.00 EUR/);
  // No fabricated balance line — the panel doesn't know the balance.
  assert.doesNotMatch(msg, /Баланс:/);
});

test('overdueBillingMessage prints the missed date with a yesterday / N-days-ago label', () => {
  const base = {
    serviceUuid: '00000000-0000-0000-0000-000000000000',
    name: 'demo-vps',
    providerUuid: '00000000-0000-0000-0000-000000000000',
    providerName: 'Провайдер',
    accountUuid: '00000000-0000-0000-0000-000000000000',
    accountLabel: null,
    providerKind: 'manual',
    providerLoginUrl: null,
    providerFaviconLink: null,
    providerIconName: null,
    providerIconBg: null,
    type: 'vps',
    countryCode: 'RU',
    marker: null,
    markerBg: null,
    vendor: null,
    nextBillingAt: '2026-09-16T00:00:00.000Z',
    cost: '500.00',
    currency: 'RUB',
    costBase: '500.00',
    daysOverdue: 1,
  };
  assert.match(overdueBillingMessage(base), /<code>2026-09-16<\/code> \(вчера\)/);
  assert.match(overdueBillingMessage({ ...base, daysOverdue: 5 }), /\(5 дней назад\)/);
});

test('sampleMessages includes the unknown-coverage sample', () => {
  assert.ok(sampleMessages().some((m) => m.includes('Баланс неизвестен')));
});

test('accountDisplayName appends the label only when there is one', () => {
  assert.equal(accountDisplayName('Acme', 'second'), 'Acme · second');
  // '' = the original unlabelled account of a provider that has several.
  assert.equal(accountDisplayName('Acme', ''), 'Acme · основной');
  assert.equal(accountDisplayName('Acme', null), 'Acme');
  assert.equal(accountDisplayName('Acme'), 'Acme');
});

test('alerts name the account when analytics sets its label', () => {
  const runway = {
    providerName: 'Acme',
    accountLabel: 'second',
    providerLoginUrl: null,
    balance: '10.00',
    currency: 'USD',
    burnPerDay: '5.00',
    daysLeft: 2,
    hoursLeft: 48,
  };
  assert.match(lowRunwayMessage(runway), /<b>Acme · second<\/b>/);
  assert.match(lowRunwayMessage({ ...runway, accountLabel: null }), /<b>Acme<\/b>/);
  assert.match(syncErrorMessage('Acme', 'HTTP 401', null, 'second'), /<b>Acme · second<\/b>/);
  assert.match(syncErrorMessage('Acme', 'HTTP 401', null), /<b>Acme<\/b>/);
});

test('sampleMessages uses the account balance fields', () => {
  assert.ok(sampleMessages().some((m) => m.includes('Баланс: <code>120.00 RUB</code>')));
});

test('runway reads in hours under two days and in days after that', () => {
  const runway = {
    providerName: 'Selectel',
    accountLabel: null,
    providerLoginUrl: null,
    balance: '300.00',
    currency: 'RUB',
    burnPerDay: '400.00',
  };
  const say = (daysLeft, hoursLeft) => lowRunwayMessage({ ...runway, daysLeft, hoursLeft });
  assert.match(say(0, 0), /хватит ещё на меньше часа/);
  assert.match(say(0, 17), /хватит ещё на ~17 ч /);
  assert.match(say(1, 40), /хватит ещё на ~40 ч /);
  assert.match(say(2, 50), /хватит ещё на ~2 дня /);
});

test('runway at zero or below says the balance ran out', () => {
  const runway = {
    providerName: 'Yandex Cloud',
    accountLabel: null,
    providerLoginUrl: null,
    currency: 'RUB',
    burnPerDay: '250.00',
    daysLeft: 0,
    hoursLeft: 0,
  };
  for (const balance of ['-50.00', '0.00']) {
    const html = lowRunwayMessage({ ...runway, balance });
    assert.match(html, /<b>Баланс исчерпан<\/b>/);
    assert.doesNotMatch(html, /хватит ещё/);
  }
  assert.match(lowRunwayMessage({ ...runway, balance: '0.01' }), /хватит ещё на меньше часа/);
});
