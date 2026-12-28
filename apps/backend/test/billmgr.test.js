// Unit tests for the BILLmanager connector mapping, shaped after a
// real response.
const test = require('node:test');
const assert = require('node:assert/strict');
const { BillmgrConnector } = require('../dist/connectors/billmgr/billmgr.connector.js');
const {
  mapBillmgrService,
  resolvePeriod,
} = require('../dist/connectors/billmgr/billmgr.mapper.js');
const { isCaptchaError } = require('../dist/connectors/billmgr/billmgr.parse.js');
const { totpCode } = require('../dist/connectors/common/totp.js');
const Decimal = require('decimal.js');

const AUTH = { doc: { auth: { $id: 'SESSION123' } } };
const WHOAMI = { doc: { user: { $balance: '50.25', $currency: '$', $realname: 'Test' } } };
const VDS = {
  doc: {
    elem: [
      {
        id: { $: '1003' },
        domain: { $: 'example.com' },
        intname: [{ $: 'VPS-1' }, { $: 'VPS-1' }],
        name: { $: 'PLAN-1 #1003 (192.0.2.10, example.com)' },
        pricelist: { $: 'PLAN-1' },
        item_cost: { $: '7.4900' },
        cost: { $: '7.49 $ / Month' },
        period: { $: '1' },
        expiredate: { $: '2026-07-16' },
        currency_str: { $: '$' },
        status: { $: '2' },
      },
    ],
  },
};
const EMPTY = { doc: {} };

// Shapes verified live. func=payment: пополнения (pfx/…) and refunds (return/…).
// The en install renders the credited state as "Credited" (not "Paid") — including refunds.
const PAYMENT = {
  doc: {
    elem: [
      {
        id: { $: '11' },
        number: { $: 'pfx/11' },
        paymethodamount_iso: { $: '100.00 $' },
        pay_date: { $: '2026-05-23' },
        status: { $: 'Credited' },
      },
      {
        id: { $: '12' },
        number: { $: 'return/12' },
        paymethodamount_iso: { $: '0.75 $' },
        pay_date: { $: '2026-05-29' },
        status: { $: 'Credited' },
      },
    ],
  },
};
// func=expense: списания за услуги, main_item = parent service id. Charges for several distinct
// services (1002 + its IPv4 add-on, 1003, 1001) — the connector must reset the sticky per-service
// filter so all of these come through, not just one service's rows.
const EXPENSE = {
  doc: {
    elem: [
      {
        id: { $: '21' },
        item: { $: '1002' },
        main_item: { $: '1002' },
        intname: { $: 'vds' },
        amount: { $: '45.25 $' },
        realdate: { $: '2026-06-06' },
        locale_name: { $: 'Telematic services #1002' },
      },
      {
        id: { $: '22' },
        item: { $: '1005' },
        main_item: { $: '1002' },
        intname: { $: 'ip' },
        amount: { $: '5.00 $' },
        realdate: { $: '2026-06-06' },
        locale_name: { $: 'Add-on IPv4' },
      },
      {
        id: { $: '23' },
        item: { $: '1003' },
        main_item: { $: '1003' },
        intname: { $: 'vds' },
        amount: { $: '7.49 $' },
        realdate: { $: '2026-06-05' },
        locale_name: { $: 'Telematic services #1003' },
      },
      {
        id: { $: '24' },
        item: { $: '1001' },
        main_item: { $: '1001' },
        intname: { $: 'vds' },
        amount: { $: '8.50 $' },
        realdate: { $: '2026-06-04' },
        locale_name: { $: 'Telematic services #1001' },
      },
    ],
  },
};

// Returns the connector plus a record of the HTTP calls it made, so tests can assert the sticky
// expense filter is reset (a real form POST, no out=json) and that listing doesn't loop.
function makeLedgerConnector() {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  const calls = { posts: [], gets: [] };
  conn.http = {
    post: async (_url, body) => {
      calls.posts.push(String(body ?? ''));
      return { data: AUTH };
    },
    get: async (_url, config) => {
      calls.gets.push(config.params);
      const f = config.params.func;
      if (f === 'whoami') return { data: WHOAMI };
      if (f === 'payment') return { data: PAYMENT };
      if (f === 'expense') return { data: EXPENSE };
      return { data: EMPTY };
    },
  };
  return { conn, calls };
}

function makeConnector() {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http = {
    post: async () => ({ data: AUTH }),
    get: async (_url, config) => {
      const f = config.params.func;
      if (f === 'whoami') return { data: WHOAMI };
      if (f === 'vds') return { data: VDS };
      return { data: EMPTY };
    },
  };
  return conn;
}

test('fetchAccount: balance + currency from whoami', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '50.25');
  assert.equal(acc.currency, 'USD'); // "$" -> USD
});

test('resolvePeriod: daily plan (autoprolong "день", negative period code) → daily', () => {
  // autoprolong is the reliable signal; numeric period "-50" alone would mis-map to monthly.
  const daily = resolvePeriod('-50', 'день', new Decimal('1'));
  assert.equal(daily.period, 'daily');
  assert.equal(daily.cost.toString(), '1');
  assert.equal(resolvePeriod('1', 'месяц', new Decimal('24')).period, 'monthly');
  assert.equal(resolvePeriod('12', 'год', new Decimal('100')).period, 'yearly');
});

test('fetchServices: maps vds item (intname, item_cost, period, currency)', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1); // only vds has elems
  const s = svcs[0];
  assert.equal(s.externalId, '1003');
  assert.equal(s.name, 'example.com'); // prefers domain name
  assert.equal(s.type, 'vps');
  assert.equal(s.cost.toString(), '7.49'); // uses clean item_cost
  assert.equal(s.currency, 'USD');
  assert.equal(s.period, 'monthly');
  assert.equal(s.nextBilling instanceof Date, true);
});

// Посуточные услуги (billdaily=on): expiredate — текстовая метка, а не дата; реальная дата — в
// real_expiredate. Регрессия: раньше получался Invalid Date, Prisma падала и валила весь синк.
const VDS_DAILY_ELEM = {
  id: { $: '2001' },
  domain: { $: 'daily.example.com' },
  name: { $: 'Старт #2001 (daily.example.com)' },
  pricelist: { $: 'Старт' },
  item_cost: { $: '350.0000' },
  cost: { $: '350.00 RUB / Месяц' },
  period: { $: '1' },
  costperiod: { $: '1' },
  billdaily: { $: 'on' },
  expiredate: { $: 'Ежедневное списание' },
  real_expiredate: { $: '2026-07-06' },
  currency_str: { $: 'RUB' },
  status: { $: '2' },
};

test('mapBillmgrService: daily billing — expiredate label falls back to real_expiredate', () => {
  const s = mapBillmgrService(VDS_DAILY_ELEM, 'vps');
  assert.equal(s.nextBilling instanceof Date, true);
  assert.equal(Number.isNaN(s.nextBilling.getTime()), false);
  assert.equal(s.nextBilling.toISOString().slice(0, 10), '2026-07-06');
  assert.equal(s.cost.toString(), '350');
  assert.equal(s.currency, 'RUB');
});

test('mapBillmgrService: no parseable date at all → nextBilling undefined, not Invalid Date', () => {
  const { real_expiredate: _omit, ...noRealDate } = VDS_DAILY_ELEM;
  const s = mapBillmgrService(noRealDate, 'vps');
  assert.equal(s.nextBilling, undefined);
});

// With 2FA enabled, func=auth returns a session, but it stays unconfirmed: whoami (and every
// data func) comes back as `doc.ok` (a redirect to the one-time-code form) with no `user`.
// We must surface a clear error, not a green
// sync with 0 services.
const TWOFA_AUTH = { doc: { $func: 'auth', auth: { $id: 'PENDING', $level: '16' } } };
const TWOFA_OK = { doc: { $func: 'whoami', ok: { $: '/billmgr?func=totp' } } };

function make2faConnector() {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http = {
    post: async () => ({ data: TWOFA_AUTH }),
    get: async () => ({ data: TWOFA_OK }), // any func redirects to the OTP form
  };
  return conn;
}

test('2FA: session is returned but unconfirmed (doc.ok) → fetchAccount throws a 2FA error', async () => {
  await assert.rejects(() => make2faConnector().fetchAccount(new AbortController().signal), /2FA/);
});

test('2FA: fetchServices also fails fast rather than returning 0 services silently', async () => {
  await assert.rejects(() => make2faConnector().fetchServices(new AbortController().signal), /2FA/);
});

// RFC 6238 Appendix B test vectors (SHA1, secret = ASCII "12345678901234567890"),
// truncated to our 6 digits. Proves our code generator is correct.
test('totpCode: matches RFC 6238 reference vectors', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 of "12345678901234567890"
  assert.equal(totpCode(secret, 59_000), '287082');
  assert.equal(totpCode(secret, 1111111109_000), '081804');
  assert.equal(totpCode(secret, 1234567890_000), '005924');
});

// With an OTP secret, ensureSession should generate the code, submit func=totp.confirm, and
// then see a real whoami payload — fetchAccount succeeds instead of throwing.
function makeOtpConnector() {
  const conn = new BillmgrConnector({
    baseUrl: 'https://x/billmgr',
    username: 'u',
    password: 'p',
    totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  });
  let confirmed = false;
  const NEW_SESSION = 'SESSION_AFTER_2FA';
  conn.http = {
    post: async (_url, body) => {
      if (String(body).includes('func=totp.confirm')) {
        assert.match(String(body), /qrcode=\d{6}/); // submits a 6-digit code
        assert.match(String(body), /sok=ok/);
        confirmed = true;
        // BILLmanager issues a fresh session id on successful confirmation.
        return { data: { doc: { auth: { $id: NEW_SESSION }, ok: { $: 'func=desktop' } } } };
      }
      return { data: AUTH }; // func=auth
    },
    get: async (_url, config) => {
      const f = config.params.func;
      if (confirmed) assert.equal(config.params.auth, NEW_SESSION); // must use the new session id
      if (f === 'whoami') return { data: confirmed ? WHOAMI : TWOFA_OK };
      if (f === 'vds') return { data: VDS };
      return { data: EMPTY };
    },
  };
  return conn;
}

test('OTP 2FA: with a TOTP secret, the session is confirmed and data is fetched', async () => {
  const conn = makeOtpConnector();
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '50.25');
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
});

// --- authinfo fallback ------------------------------------------------------
// Some hosters gate func=auth with BILLmanager's own CAPTCHA (200 + doc.error
// $type=captcha_verification_failed) while the documented stateless authinfo auth works from the
// same IP — the connector must fall back to authinfo for the whole run, and only on that error.
const CAPTCHA_AUTH = {
  doc: {
    $func: 'auth',
    error: { $type: 'captcha_verification_failed', msg: { $: 'Error passing captcha, try again' } },
  },
};

test('isCaptchaError: CAPTCHA shape, localized-msg-only shape; bad credentials never match', () => {
  assert.equal(isCaptchaError(CAPTCHA_AUTH.doc.error), true);
  assert.equal(
    isCaptchaError({ msg: { $: 'Ошибка прохождения капчи, попробуйте ещё раз' } }),
    true,
  );
  assert.equal(
    isCaptchaError({ $type: 'auth', msg: { $: 'Incorrect username or password' } }),
    false,
  );
  assert.equal(
    isCaptchaError({ $type: 'auth', msg: { $: 'Неверное имя пользователя или пароль' } }),
    false,
  );
  assert.equal(isCaptchaError(undefined), false);
  assert.equal(isCaptchaError('some string'), false);
});

// Serves data only to authinfo-authenticated GETs, like a panel whose func=auth is CAPTCHA-gated.
function makeCaptchaConnector() {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  const calls = { posts: [], gets: [] };
  conn.http = {
    post: async (_url, body) => {
      calls.posts.push(String(body ?? ''));
      return { data: CAPTCHA_AUTH };
    },
    get: async (_url, config) => {
      calls.gets.push(config.params);
      if (config.params.authinfo !== 'u:p') return { data: CAPTCHA_AUTH };
      const f = config.params.func;
      if (f === 'whoami') return { data: WHOAMI };
      if (f === 'vds') return { data: VDS };
      if (f === 'payment') return { data: PAYMENT };
      if (f === 'expense') return { data: EXPENSE };
      return { data: EMPTY };
    },
  };
  return { conn, calls };
}

test('captcha on func=auth → stateless authinfo fallback carries the whole run', async () => {
  const { conn, calls } = makeCaptchaConnector();
  const signal = new AbortController().signal;
  const acc = await conn.fetchAccount(signal);
  assert.equal(acc.balance.toString(), '50.25');
  const svcs = await conn.fetchServices(signal);
  assert.equal(svcs.length, 1);
  const items = await conn.fetchPayments(signal);
  assert.ok(items.length > 0);

  // one CAPTCHA-failed func=auth attempt, then the fallback is cached for the whole run
  assert.equal(calls.posts.filter((b) => b.includes('func=auth')).length, 1);
  // the probe doubles as fetchAccount's whoami — no second whoami request
  assert.equal(calls.gets.filter((p) => p.func === 'whoami').length, 1);
  // every GET rides authinfo and never a session id
  for (const p of calls.gets) {
    assert.equal(p.authinfo, 'u:p');
    assert.equal('auth' in p, false);
  }
  // sticky-filter resets carry authinfo in the form body and stay real submits (no out=json)
  const filterPosts = calls.posts.filter((b) => b.includes('.filter'));
  assert.ok(filterPosts.length >= 2, 'payment + expense filter resets were sent');
  for (const b of filterPosts) {
    assert.ok(b.includes('authinfo=u%3Ap'), 'filter reset must authenticate via authinfo');
    assert.ok(!b.includes('out=json'));
  }
});

test('captcha on func=auth and authinfo also rejected → combined error, no credentials in it', async () => {
  const conn = new BillmgrConnector({
    baseUrl: 'https://x/billmgr',
    username: 'owner@example.com',
    password: 'hunter2',
  });
  conn.http = {
    post: async () => ({ data: CAPTCHA_AUTH }),
    // Real shape for an IP outside the panel's API allowlist (verified live): the msg is
    // a generic "Authorization error", the actual cause lives in $object.
    get: async () => ({
      data: {
        doc: {
          error: {
            $type: 'auth',
            $object: 'forbidden_auth_method',
            msg: { $: 'Authorization error' },
          },
        },
      },
    }),
  };
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    (e) => {
      assert.match(e.message, /CAPTCHA/);
      assert.match(e.message, /Authorization error/);
      assert.match(e.message, /forbidden_auth_method/); // the $object code is the diagnostic part
      assert.match(e.message, /IP/); // points at the panel's API allowlist
      assert.ok(!e.message.includes('hunter2'), 'password leaked into the error');
      assert.ok(!e.message.includes('owner@example.com'), 'username leaked into the error');
      return true;
    },
  );
});

test('non-captcha auth error (bad credentials) → surfaces as-is, no authinfo attempted', async () => {
  const gets = [];
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http = {
    post: async () => ({
      data: { doc: { error: { $type: 'auth', msg: { $: 'Incorrect username or password' } } } },
    }),
    get: async (_url, config) => {
      gets.push(config.params);
      return { data: EMPTY };
    },
  };
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    /Incorrect username or password/,
  );
  assert.equal(gets.length, 0, 'bad credentials must not be re-tried via authinfo');
});

test('captcha fallback with 2FA pending → clear stateless-2FA error, TOTP secret cannot help', async () => {
  const conn = new BillmgrConnector({
    baseUrl: 'https://x/billmgr',
    username: 'u',
    password: 'hunter2',
    totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  });
  conn.http = {
    post: async () => ({ data: CAPTCHA_AUTH }),
    get: async () => ({ data: TWOFA_OK }), // authinfo probe redirects to the OTP form
  };
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    (e) => {
      assert.match(e.message, /2FA/);
      assert.ok(!e.message.includes('hunter2'));
      return true;
    },
  );
});

test('captcha fallback: a probe with neither user nor error fails plainly', async () => {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http = {
    post: async () => ({ data: CAPTCHA_AUTH }),
    get: async () => ({ data: EMPTY }),
  };
  await assert.rejects(() => conn.fetchAccount(new AbortController().signal), /no user/);
});

test('fetchPayments: topups + charges, refund negative, currency parsed, service linked', async () => {
  const { conn, calls } = makeLedgerConnector();
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.equal(items.length, 6); // 2 payments (topup + refund) + 4 charges
  const byId = Object.fromEntries(items.map((i) => [i.externalId, i]));

  const pay = byId['payment:11'];
  assert.equal(pay.type, 'topup');
  assert.equal(pay.amount.toString(), '100');
  assert.equal(pay.currency, 'USD'); // "$" → USD

  const refund = byId['payment:12'];
  assert.equal(refund.amount.toString(), '-0.75'); // "return/…" → negative

  const exp = byId['expense:21'];
  assert.equal(exp.type, 'charge');
  assert.equal(exp.amount.toString(), '45.25');
  assert.equal(exp.currency, 'USD');
  assert.equal(exp.serviceExternalId, '1002'); // main_item → parent service
  assert.equal(byId['expense:22'].serviceExternalId, '1002'); // IPv4 add-on → parent VDS
  assert.equal(byId['expense:23'].serviceExternalId, '1003'); // a different service, not collapsed to 1002

  // The core fix: charges spread across every service, not all attributed to one.
  const linked = [
    ...new Set(items.filter((i) => i.type === 'charge').map((i) => i.serviceExternalId)),
  ].sort();
  assert.deepEqual(linked, ['1001', '1002', '1003']);

  // The sticky per-service expense filter is reset before listing — a real form submit (no out=json),
  // otherwise BILLmanager just echoes the form and the filter stays put.
  const reset = calls.posts.find((b) => b.includes('func=expense.filter'));
  assert.ok(reset, 'expense filter reset POST was sent');
  assert.ok(!reset.includes('out=json'), 'filter reset must be a real form submit, not out=json');

  // Same for the payments list: a filter saved in the panel would silently hide top-ups.
  const payReset = calls.posts.find((b) => b.includes('func=payment.filter'));
  assert.ok(payReset, 'payment filter reset POST was sent');
  assert.ok(
    !payReset.includes('out=json'),
    'filter reset must be a real form submit, not out=json',
  );
  assert.ok(payReset.includes('createdate=nodate'), 'date preset reset to "nodate"');
  assert.ok(payReset.includes('restrictrefund=null'), 'refund restriction reset to "null"');

  // The expense list is fetched once (rows < page size) — no runaway pagination loop.
  assert.equal(calls.gets.filter((p) => p.func === 'expense').length, 1);
});

// func=payment lists every state; only credited top-ups are real money in. Status is a localized
// display name: «Зачислен» (ru) / "Credited" (en) — the en label MUST import (regression: a
// credited top-up was silently skipped because only "Paid" was whitelisted). Skip
// "Новый"/"Отменён"; refunds (return/…) stay regardless of status.
const PAYMENT_STATUSES = {
  doc: {
    elem: [
      {
        id: { $: '1' },
        number: { $: 'pfx/1' },
        paymethodamount_iso: { $: '100.00 руб.' },
        pay_date: { $: '2026-05-01' },
        status: { $: 'Зачислен' },
      },
      {
        id: { $: '2' },
        number: { $: 'pfx/2' },
        paymethodamount_iso: { $: '200.00 руб.' },
        pay_date: { $: '2026-05-02' },
        status: { $: 'Новый' },
      },
      {
        id: { $: '3' },
        number: { $: 'pfx/3' },
        paymethodamount_iso: { $: '300.00 руб.' },
        pay_date: { $: '2026-05-03' },
        status: { $: 'Отменён' },
      },
      {
        id: { $: '4' },
        number: { $: 'return/4' },
        paymethodamount_iso: { $: '5.00 руб.' },
        pay_date: { $: '2026-05-04' },
      },
      {
        id: { $: '15' },
        number: { $: 'pfx/15' },
        paymethodamount_iso: { $: '50.00 $' },
        pay_date: { $: '2026-07-10' },
        status: { $: 'Credited' },
      },
    ],
  },
};

function makeStatusConnector() {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http = {
    post: async () => ({ data: AUTH }),
    get: async (_url, config) => {
      const f = config.params.func;
      if (f === 'whoami') return { data: WHOAMI };
      if (f === 'payment') return { data: PAYMENT_STATUSES };
      return { data: EMPTY };
    },
  };
  return conn;
}

test('fetchPayments: imports only credited top-ups; skips «Новый»/«Отменён», keeps refunds', async () => {
  const items = await makeStatusConnector().fetchPayments(new AbortController().signal);
  const ids = items.map((i) => i.externalId).sort();
  // «Зачислен» (ru) + "Credited" (en) + refund; «Новый»/«Отменён» dropped
  assert.deepEqual(ids, ['payment:1', 'payment:15', 'payment:4']);
  assert.equal(items.find((i) => i.externalId === 'payment:4').amount.toString(), '-5'); // refund negative
  assert.equal(items.find((i) => i.externalId === 'payment:15').amount.toString(), '50');
});

// --- non-2xx classification -------------------------------------------------
// A non-2xx never comes from BILLmanager (it answers doc.error at HTTP 200), so these come from
// whatever fronts the panel. The interceptor is registered in the constructor, but the tests above
// replace conn.http wholesale — so exercise the pure helper directly.
const {
  billmgrHttpError,
  isCloudflareBlock,
} = require('../dist/connectors/billmgr/billmgr.connector.js');

const axiosError = (status, data, headers = {}) => ({
  isAxiosError: true,
  message: `Request failed with status code ${status}`,
  // config as axios really builds it: the plaintext password rides in data for func=auth, the
  // live session id in params.auth, and in fallback mode the credential pair in params.authinfo.
  // None of these may ever reach the message.
  config: {
    data: 'func=auth&username=owner@example.com&password=hunter2&out=json',
    params: { func: 'auth', auth: 'SESSION123', authinfo: 'owner@example.com:hunter2' },
  },
  response: { status, data, headers },
});

test('non-2xx: never leaks the password or the session id into the message', () => {
  const msg = billmgrHttpError(axiosError(403, '<html><title>Just a moment...</title>')).message;
  assert.ok(!msg.includes('hunter2'), 'password leaked into lastSyncError');
  assert.ok(!msg.includes('SESSION123'), 'session id leaked into lastSyncError');
  assert.ok(!msg.includes('owner@example.com'), 'username leaked into lastSyncError');
});

test('non-2xx: Cloudflare block is named, with the Ray ID from the header', () => {
  const e = axiosError(403, '<html><title>Just a moment...</title>', {
    'cf-ray': 'a0a0a0a0a0a0a0a0',
  });
  const msg = billmgrHttpError(e).message;
  assert.match(msg, /Cloudflare/);
  assert.match(msg, /allowlist|WAF/);
  assert.match(msg, /Ray ID a0a0a0a0a0a0a0a0/);
  // the block page itself is never echoed
  assert.ok(!msg.includes('<html>'));
});

test('non-2xx: the WAF block page is recognized too', () => {
  assert.match(
    billmgrHttpError(axiosError(403, 'Attention Required! | Cloudflare')).message,
    /Cloudflare/,
  );
});

test('non-2xx: a Cloudflare-branded origin error (521) is a downed panel, not a block', () => {
  const msg = billmgrHttpError(
    axiosError(521, '<html>Web server is down · Performance & security by Cloudflare</html>'),
  ).message;
  assert.match(msg, /HTTP 521/);
  assert.doesNotMatch(msg, /allowlist|WAF/); // must not send the owner to open a WAF ticket for an outage
});

test('non-2xx: a wrong baseUrl (nginx 404) reports the status, not a block', () => {
  const msg = billmgrHttpError(
    axiosError(404, '<html><head><title>404 Not Found</title></head></html>'),
  ).message;
  assert.match(msg, /HTTP 404/);
  assert.doesNotMatch(msg, /Cloudflare/);
});

test('non-2xx: a transport failure keeps axios’s own (credential-free) message', () => {
  const msg = billmgrHttpError({
    isAxiosError: true,
    message: 'connect ECONNREFUSED 10.0.0.1:443',
    config: { params: { func: 'whoami' } },
  }).message;
  assert.match(msg, /ECONNREFUSED/);
  assert.match(msg, /\(whoami\)/); // the func name is a safe scalar
});

// --- 2xx challenge gate -----------------------------------------------------
// Some hosters front BILLmanager with their own anti-bot gate: every path answers HTTP 200 with a
// CAPTCHA page (Cloudflare Turnstile widget), so the non-2xx classification never fires and auth
// used to die with a cryptic "session was not obtained". Page shape as served live.
const { isChallengePage } = require('../dist/connectors/billmgr/billmgr.connector.js');

const CHALLENGE_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>Security Check</title>' +
  '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' +
  '<body><div class="card"><h1 id="t">Security Check</h1>' +
  '<p id="d">Please verify you\'re human to continue.</p></div>';

test('isChallengePage: recognizes challenge pages, ignores real answers', () => {
  assert.equal(isChallengePage(CHALLENGE_HTML), true);
  assert.equal(isChallengePage('<html>Checking your browser... DDoS-Guard</html>'), true);
  assert.equal(isChallengePage('<html><title>Just a moment...</title></html>'), true);
  assert.equal(isChallengePage({ doc: {} }), false); // parsed JSON is never a challenge
  assert.equal(isChallengePage('<html><title>404 Not Found</title></html>'), false);
  assert.equal(isChallengePage(undefined), false);
});

// End-to-end through the real axios instance (custom adapter), so the response interceptor —
// where the detection lives — actually runs. The mocked-http pattern above would bypass it.
function makeAdapterConnector(data, headers = {}) {
  const conn = new BillmgrConnector({ baseUrl: 'https://x/billmgr', username: 'u', password: 'p' });
  conn.http.defaults.adapter = async (config) => ({
    status: 200,
    statusText: 'OK',
    data,
    headers,
    config,
  });
  return conn;
}

test('a 200 challenge page → named block error with the request id, not a cryptic auth failure', async () => {
  const conn = makeAdapterConnector(CHALLENGE_HTML, { 'x-request': 'b0b0b0b0b0b0b0b0' });
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    (e) => {
      assert.match(e.message, /anti-bot|CAPTCHA/);
      assert.match(e.message, /request id b0b0b0b0b0b0b0b0/);
      assert.ok(!e.message.includes('<'), 'the challenge page itself must not be echoed');
      return true;
    },
  );
});

test('a 200 web page without challenge markers → "check the base URL" hint', async () => {
  const conn = makeAdapterConnector('<html><title>Acme Hosting — cheap VPS</title></html>');
  await assert.rejects(() => conn.fetchAccount(new AbortController().signal), /base URL|\/billmgr/);
});

test('isCloudflareBlock: markers only count on a block status', () => {
  assert.equal(isCloudflareBlock(403, 'Just a moment...'), true);
  assert.equal(isCloudflareBlock(429, 'Error 1015'), true);
  assert.equal(isCloudflareBlock(200, 'Just a moment...'), false); // a 200 is the panel answering
  assert.equal(isCloudflareBlock(521, 'Just a moment...'), false); // origin down, not a block
  assert.equal(isCloudflareBlock(403, undefined), false);
  assert.equal(isCloudflareBlock(403, { doc: {} }), false); // non-string body
});

// Issue #70: bursts of funcs get 429, the same calls pass after a short pause.
async function withPanel(handler, fn) {
  const http = require('node:http');
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}/billmgr`);
  } finally {
    server.close();
  }
}

test('429: retried after Retry-After, the run carries on', async () => {
  let whoamiHits = 0;
  await withPanel(
    (req, res) => {
      const func = new URL(req.url, 'http://x').searchParams.get('func');
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') return res.end(JSON.stringify(AUTH));
      if (func === 'whoami' && ++whoamiHits <= 2) {
        res.writeHead(429, { 'retry-after': '0' });
        return res.end('Too Many Requests');
      }
      res.end(JSON.stringify(WHOAMI));
    },
    async (baseUrl) => {
      const conn = new BillmgrConnector({ baseUrl, username: 'u', password: 'p' });
      const acc = await conn.fetchAccount(new AbortController().signal);
      assert.equal(String(acc.balance), '50.25');
      assert.equal(whoamiHits, 3);
    },
  );
});

test('429: gives up after the retry budget with the plain status error', async () => {
  let hits = 0;
  await withPanel(
    (_req, res) => {
      hits += 1;
      res.writeHead(429, { 'retry-after': '0' });
      res.end('Too Many Requests');
    },
    async (baseUrl) => {
      const conn = new BillmgrConnector({ baseUrl, username: 'u', password: 'p' });
      await assert.rejects(conn.fetchAccount(new AbortController().signal), /HTTP 429/);
      assert.equal(hits, 4); // first try + 3 retries
    },
  );
});

test('rateLimitDelayMs: backoff, Retry-After cap, no retry for non-429 or a Cloudflare block', () => {
  const { rateLimitDelayMs } = require('../dist/connectors/billmgr/billmgr.connector.js');
  const { AxiosError } = require('axios');
  const err = (status, headers = {}, data = '') =>
    new AxiosError('x', 'ERR', {}, null, { status, headers, data });
  assert.equal(rateLimitDelayMs(err(429), 0), 1000);
  assert.equal(rateLimitDelayMs(err(429), 2), 4000);
  assert.equal(rateLimitDelayMs(err(429), 3), null);
  assert.equal(rateLimitDelayMs(err(429, { 'retry-after': '120' }), 0), 10000);
  assert.equal(rateLimitDelayMs(err(503), 0), null);
  assert.equal(rateLimitDelayMs(err(429, {}, 'Error 1015'), 0), null);
});
