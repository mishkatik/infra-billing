// Telegram OIDC sign-in: id_token verification, code exchange, the encrypted flow cookie and the
// callback's result mapping. Keys are generated locally; JWKS and /token are served by swapping
// the service's axios instance.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { CryptoService } = require('../dist/crypto/crypto.service.js');
const { AuthConfigService } = require('../dist/auth/auth-config.service.js');
const { TelegramOidcService, TelegramFlowError } = require('../dist/auth/telegram-oidc.service.js');

const ISSUER = 'https://oauth.telegram.org';
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
const TOKEN_URL = `${ISSUER}/token`;
const CLIENT_ID = '7000000001';
const ORIGIN = 'https://panel.example.com';
const CALLBACK = `${ORIGIN}/api/auth/telegram/callback`;

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const rsaJwk = {
  ...rsa.publicKey.export({ format: 'jwk' }),
  kid: 'rsa1',
  alg: 'RS256',
  use: 'sig',
};
const ecJwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec1', alg: 'ES256', use: 'sig' };

const crypto = new CryptoService({ encryptionKey: randomBytes(32).toString('base64') });

function claims(extra = {}) {
  return { id: 123456789, name: 'Owner', preferred_username: 'owner', nonce: 'n-1', ...extra };
}

// Options set to undefined are left out (e.g. `keyid: undefined` → no kid in the header).
function sign(payload = claims(), opts = {}) {
  const { key = rsa.privateKey, ...rest } = opts;
  const options = {
    algorithm: 'RS256',
    keyid: 'rsa1',
    issuer: ISSUER,
    audience: CLIENT_ID,
    expiresIn: '5m',
    ...rest,
  };
  for (const k of Object.keys(options)) if (options[k] === undefined) delete options[k];
  return jwt.sign(payload, key, options);
}

function b64(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

// A token with an arbitrary header and a junk signature (for algs jsonwebtoken won't sign).
function rawToken(header, payload = claims()) {
  const now = Math.floor(Date.now() / 1000);
  const body = { iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 300, ...payload };
  return `${b64(header)}.${b64(body)}.${header.alg === 'none' ? '' : 'c2ln'}`;
}

/** Service with a fake axios: `jwks` may be an array of key sets served in order. */
function makeService({ jwks = [{ keys: [rsaJwk, ecJwk] }], post, authConfig } = {}) {
  const svc = new TelegramOidcService(crypto, authConfig ?? {});
  const calls = { get: 0, post: [] };
  svc.http = {
    get: async (url) => {
      assert.equal(url, JWKS_URL);
      const data = jwks[Math.min(calls.get, jwks.length - 1)];
      calls.get++;
      return { status: 200, data };
    },
    post: async (url, body, config) => {
      calls.post.push({ url, body, config });
      if (!post) throw new Error('unexpected POST');
      return post(url, body, config);
    },
  };
  return { svc, calls };
}

const EXPECTED = { clientId: CLIENT_ID, nonce: 'n-1' };

async function rejectsToken(svc, token, expected = EXPECTED) {
  await assert.rejects(svc.verifyIdToken(token, expected), (e) => {
    assert.ok(e instanceof TelegramFlowError, String(e));
    assert.equal(e.code, 'token');
    return true;
  });
}

// ---- verifyIdToken ----

test('verifyIdToken accepts RS256 and ES256 tokens', async () => {
  const { svc } = makeService();
  assert.deepEqual(await svc.verifyIdToken(sign(), EXPECTED), {
    telegramId: '123456789',
    displayName: '@owner',
  });
  const es = sign(claims({ id: '42' }), { key: ec.privateKey, algorithm: 'ES256', keyid: 'ec1' });
  assert.equal((await svc.verifyIdToken(es, EXPECTED)).telegramId, '42');
});

test('verifyIdToken takes id as a number or a numeric string', async () => {
  const { svc } = makeService();
  assert.equal((await svc.verifyIdToken(sign(claims({ id: 987 })), EXPECTED)).telegramId, '987');
  const big = '9007199254740993123';
  assert.equal((await svc.verifyIdToken(sign(claims({ id: big })), EXPECTED)).telegramId, big);
});

test('verifyIdToken display name: @username, else name, else null', async () => {
  const { svc } = makeService();
  const noUser = sign(claims({ preferred_username: undefined }));
  assert.equal((await svc.verifyIdToken(noUser, EXPECTED)).displayName, 'Owner');
  const bare = sign({ id: 5, nonce: 'n-1' });
  assert.equal((await svc.verifyIdToken(bare, EXPECTED)).displayName, null);
});

test('verifyIdToken accepts a token without a nonce claim', async () => {
  const { svc } = makeService();
  const t = sign(claims({ nonce: undefined }));
  assert.equal((await svc.verifyIdToken(t, EXPECTED)).telegramId, '123456789');
});

test('verifyIdToken rejects wrong audience and issuer', async () => {
  const { svc } = makeService();
  await rejectsToken(svc, sign(claims(), { audience: '7000000002' }));
  await rejectsToken(svc, sign(claims(), { issuer: 'https://evil.example' }));
});

test('verifyIdToken rejects an expired token and one issued too long ago', async () => {
  const { svc } = makeService();
  const now = Math.floor(Date.now() / 1000);
  await rejectsToken(
    svc,
    sign(claims({ iat: now - 3600, exp: now - 1800 }), { expiresIn: undefined }),
  );
  // Still within exp, but older than the 10 minute maxAge.
  await rejectsToken(svc, sign(claims({ iat: now - 3600 }), { expiresIn: '2h' }));
});

test('verifyIdToken rejects alg none and HS256 keyed with the public key', async () => {
  const { svc, calls } = makeService();
  await rejectsToken(svc, rawToken({ alg: 'none', kid: 'rsa1' }));
  const pem = rsa.publicKey.export({ format: 'pem', type: 'spki' });
  await rejectsToken(svc, sign(claims(), { key: pem, algorithm: 'HS256' }));
  // Refused on the header alone, before any key lookup.
  assert.equal(calls.get, 0);
});

test('verifyIdToken rejects algorithms outside RS256/ES256', async () => {
  const { svc } = makeService();
  await rejectsToken(svc, sign(claims(), { algorithm: 'PS256' }));
  await rejectsToken(svc, rawToken({ alg: 'EdDSA', kid: 'rsa1' }));
  await rejectsToken(svc, rawToken({ alg: 'ES256K', kid: 'ec1' }));
});

test('verifyIdToken rejects a token signed by another key under a known kid', async () => {
  const { svc } = makeService();
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await rejectsToken(svc, sign(claims(), { key: other.privateKey }));
  // RS256 header pointing at the EC key: the JWK's alg doesn't match, so there is no key.
  await rejectsToken(svc, sign(claims(), { keyid: 'ec1' }));
});

test('verifyIdToken rejects a mismatched nonce', async () => {
  const { svc } = makeService();
  await rejectsToken(svc, sign(claims({ nonce: 'other' })));
});

test('verifyIdToken requires a numeric id claim', async () => {
  const { svc } = makeService();
  await rejectsToken(svc, sign(claims({ id: undefined, sub: 'opaque-sub' })));
  await rejectsToken(svc, sign(claims({ id: 'abc123' })));
  await rejectsToken(svc, sign(claims({ id: '' })));
  await rejectsToken(svc, sign(claims({ id: -5 })));
  await rejectsToken(svc, sign(claims({ id: 1.5 })));
});

test('verifyIdToken rejects a token without kid and garbage input', async () => {
  const { svc } = makeService();
  await rejectsToken(svc, sign(claims(), { keyid: undefined }));
  await rejectsToken(svc, 'not-a-jwt');
});

test('JWKS is cached between verifications', async () => {
  const { svc, calls } = makeService();
  await svc.verifyIdToken(sign(), EXPECTED);
  await svc.verifyIdToken(sign(), EXPECTED);
  assert.equal(calls.get, 1);
});

test('unknown kid triggers exactly one refetch (rotated key is then found)', async () => {
  const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rotatedJwk = { ...rotated.publicKey.export({ format: 'jwk' }), kid: 'rsa2', alg: 'RS256' };
  const { svc, calls } = makeService({
    jwks: [{ keys: [rsaJwk] }, { keys: [rsaJwk, rotatedJwk] }],
  });
  await svc.verifyIdToken(sign(), EXPECTED);
  assert.equal(calls.get, 1);
  const t = sign(claims(), { key: rotated.privateKey, keyid: 'rsa2' });
  assert.equal((await svc.verifyIdToken(t, EXPECTED)).telegramId, '123456789');
  assert.equal(calls.get, 2);
});

test('unknown kid that stays unknown: one refetch, then rejected', async () => {
  const { svc, calls } = makeService();
  await svc.verifyIdToken(sign(), EXPECTED);
  await rejectsToken(svc, sign(claims(), { keyid: 'nope' }));
  assert.equal(calls.get, 2);
});

test('unknown kid on a cold cache does not fetch twice', async () => {
  const { svc, calls } = makeService();
  await rejectsToken(svc, sign(claims(), { keyid: 'nope' }));
  assert.equal(calls.get, 1);
});

test('unsupported or broken JWKS entries do not break the good key', async () => {
  const junk = [
    { kty: 'OKP', crv: 'Ed25519', kid: 'ed1', alg: 'EdDSA', x: 'AAAA' },
    { kty: 'EC', crv: 'secp256k1', kid: 'k1', alg: 'ES256K', x: 'AAAA', y: 'AAAA' },
    { kty: 'NOPE', kid: 'rsa1' },
    { kty: 'RSA', kid: 'rsa1', alg: 'RS256', use: 'enc', n: 'AQAB', e: 'AQAB' },
  ];
  const { svc } = makeService({ jwks: [{ keys: [...junk, rsaJwk, ecJwk] }] });
  assert.equal((await svc.verifyIdToken(sign(), EXPECTED)).telegramId, '123456789');
});

test('a failed JWKS fetch is a token error', async () => {
  const { svc } = makeService();
  svc.http.get = async () => {
    throw { isAxiosError: true, response: { status: 503, data: 'down' } };
  };
  await rejectsToken(svc, sign());
});

// ---- exchangeCode ----

const EXCHANGE = {
  code: 'auth-code',
  redirectUri: CALLBACK,
  verifier: 'the-verifier',
  clientId: CLIENT_ID,
  clientSecret: 'client-secret',
};

async function rejectsExchange(promise) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof TelegramFlowError, String(e));
    assert.equal(e.code, 'exchange');
    // Logged detail must not carry the code, verifier or secret.
    for (const s of ['auth-code', 'the-verifier', 'client-secret']) {
      assert.ok(!e.detail.includes(s), e.detail);
    }
    return true;
  });
}

test('exchangeCode posts a Basic-authenticated form and returns the id_token', async () => {
  const { svc, calls } = makeService({
    post: async () => ({ status: 200, data: { id_token: 'tok' } }),
  });
  assert.equal(await svc.exchangeCode(EXCHANGE), 'tok');
  const [{ url, body, config }] = calls.post;
  assert.equal(url, TOKEN_URL);
  assert.ok(body instanceof URLSearchParams);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('redirect_uri'), CALLBACK);
  assert.equal(body.get('client_id'), CLIENT_ID);
  assert.equal(body.get('code_verifier'), 'the-verifier');
  assert.equal(body.get('client_secret'), null);
  assert.deepEqual(config.auth, { username: CLIENT_ID, password: 'client-secret' });
  assert.equal(config.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.ok(config.signal instanceof AbortSignal);
});

test('exchangeCode: HTTP 200 with an OAuth error is an exchange error', async () => {
  const { svc } = makeService({
    post: async () => ({ status: 200, data: { error: 'invalid_grant' } }),
  });
  await rejectsExchange(svc.exchangeCode(EXCHANGE));
});

test('exchangeCode: non-2xx and network errors are exchange errors', async () => {
  const { svc } = makeService({
    post: async () => {
      throw { isAxiosError: true, response: { status: 401, data: { error: 'invalid_client' } } };
    },
  });
  await rejectsExchange(svc.exchangeCode(EXCHANGE));
  svc.http.post = async () => {
    throw { isAxiosError: true, code: 'ECONNRESET' };
  };
  await rejectsExchange(svc.exchangeCode(EXCHANGE));
});

test('exchangeCode: a 200 without id_token is an exchange error', async () => {
  const { svc } = makeService({ post: async () => ({ status: 200, data: { access_token: 'x' } }) });
  await rejectsExchange(svc.exchangeCode(EXCHANGE));
});

// ---- flow cookie (start / readFlow) ----

function baseRow(extra = {}) {
  return {
    username: 'admin',
    passwordEnabled: true,
    passkeyEnabled: false,
    telegramEnabled: true,
    telegramClientId: CLIENT_ID,
    telegramClientSecretEnc: crypto.encrypt('client-secret'),
    telegramOrigin: ORIGIN,
    telegramUserId: '123456789',
    telegramDisplayName: '@owner',
    ...extra,
  };
}

/** A real AuthConfigService over an in-memory row. */
function realAuthConfig(row) {
  const updates = [];
  const repo = {
    find: async () => row,
    count: async () => (row ? 1 : 0),
    update: async (data) => {
      updates.push(data);
      Object.assign(row, data);
      return row;
    },
  };
  const passkeys = { count: async () => 0 };
  return { authConfig: new AuthConfigService(repo, passkeys, crypto), updates };
}

function withRow(row, opts = {}) {
  const { authConfig, updates } = realAuthConfig(row);
  return { ...makeService({ ...opts, authConfig }), updates };
}

async function startFlow(svc, mode = 'login', origin = ORIGIN) {
  const { url, flowCookie } = await svc.start(mode, origin);
  return { url: new URL(url), flowCookie, state: new URL(url).searchParams.get('state') };
}

test('start builds the authorization URL and a cookie that round-trips', async () => {
  const { svc } = withRow(baseRow());
  const { url, flowCookie, state } = await startFlow(svc, 'link');
  assert.equal(url.origin + url.pathname, `${ISSUER}/auth`);
  const p = url.searchParams;
  assert.equal(p.get('client_id'), CLIENT_ID);
  assert.equal(p.get('redirect_uri'), CALLBACK);
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('scope'), 'openid profile');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.ok(state.length >= 43);

  const flow = svc.readFlow(flowCookie, state);
  assert.ok(flow);
  assert.equal(flow.mode, 'link');
  assert.equal(flow.redirectUri, CALLBACK);
  assert.equal(flow.nonce, p.get('nonce'));
  const challenge = createHash('sha256').update(flow.verifier).digest('base64url');
  assert.equal(p.get('code_challenge'), challenge);
  // Secrets stay out of the cookie in plaintext.
  assert.ok(!Buffer.from(flowCookie, 'base64url').toString('latin1').includes(flow.verifier));
});

test('readFlow rejects a tampered cookie, a wrong state and a missing cookie', async () => {
  const { svc } = withRow(baseRow());
  const { flowCookie, state } = await startFlow(svc);
  const bytes = Buffer.from(flowCookie, 'base64url');
  bytes[20] ^= 0x01;
  assert.equal(svc.readFlow(bytes.toString('base64url'), state), null);
  assert.equal(svc.readFlow(flowCookie, `${state.slice(0, -1)}x`), null);
  assert.equal(svc.readFlow(flowCookie, 'short'), null);
  assert.equal(svc.readFlow(flowCookie, undefined), null);
  assert.equal(svc.readFlow(undefined, state), null);
  assert.equal(svc.readFlow('!!!not-base64', state), null);
});

test('readFlow rejects an expired flow', async () => {
  const { svc } = withRow(baseRow());
  const flow = {
    state: 'st',
    mode: 'login',
    clientId: CLIENT_ID,
    verifier: 'v',
    nonce: 'n',
    redirectUri: CALLBACK,
    exp: Date.now() - 1000,
  };
  const cookie = Buffer.from(crypto.encrypt(JSON.stringify(flow))).toString('base64url');
  assert.equal(svc.readFlow(cookie, 'st'), null);
  const fresh = Buffer.from(
    crypto.encrypt(JSON.stringify({ ...flow, exp: Date.now() + 60_000 })),
  ).toString('base64url');
  assert.equal(svc.readFlow(fresh, 'st').mode, 'login');
});

test('readFlow rejects a cookie encrypted under another key', async () => {
  const { svc } = withRow(baseRow());
  const other = new CryptoService({ encryptionKey: randomBytes(32).toString('base64') });
  const flow = {
    state: 'st',
    mode: 'login',
    clientId: CLIENT_ID,
    verifier: 'v',
    nonce: 'n',
    redirectUri: CALLBACK,
  };
  const cookie = Buffer.from(
    other.encrypt(JSON.stringify({ ...flow, exp: Date.now() + 60_000 })),
  ).toString('base64url');
  assert.equal(svc.readFlow(cookie, 'st'), null);
});

test('start: login needs a usable method, link only the client settings', async () => {
  const { svc } = withRow(baseRow({ telegramEnabled: false, telegramUserId: null }));
  await assert.rejects(svc.start('login', ORIGIN), /not enabled/);
  assert.ok((await svc.start('link', ORIGIN)).url);
  const { svc: bare } = withRow(baseRow({ telegramClientSecretEnc: null }));
  await assert.rejects(bare.start('link', ORIGIN), /client ID, client secret/);
});

test('start refuses a request from another origin, allows one without Origin', async () => {
  const { svc } = withRow(baseRow());
  await assert.rejects(svc.start('login', 'http://localhost:3000'), /Open the panel at/);
  assert.ok((await svc.start('login', undefined)).url);
});

// ---- handleCallback ----

async function callback(svc, flowCookie, extra) {
  return svc.handleCallback({ code: 'auth-code', error: undefined, flowCookie, ...extra });
}

test('callback: no cookie or bad state → /login?telegram=state', async () => {
  const { svc } = withRow(baseRow());
  assert.deepEqual(await callback(svc, undefined, { state: 'x' }), {
    redirectTo: '/login?telegram=state',
  });
  const { flowCookie } = await startFlow(svc, 'login');
  assert.equal(
    (await callback(svc, flowCookie, { state: 'x' })).redirectTo,
    '/login?telegram=state',
  );
  // An authentic link cookie with a wrong state still goes back to settings.
  const link = await startFlow(svc, 'link');
  assert.equal(
    (await callback(svc, link.flowCookie, { state: 'x' })).redirectTo,
    '/settings/auth?telegram=state',
  );
});

test('callback: an error from Telegram or a missing code → denied, error text not echoed', async () => {
  const { svc, calls } = withRow(baseRow());
  const login = await startFlow(svc, 'login');
  const r = await callback(svc, login.flowCookie, {
    state: login.state,
    error: 'access_denied<x>',
  });
  assert.deepEqual(r, { redirectTo: '/login?telegram=denied' });
  const link = await startFlow(svc, 'link');
  const r2 = await callback(svc, link.flowCookie, { state: link.state, code: undefined });
  assert.deepEqual(r2, { redirectTo: '/settings/auth?telegram=denied' });
  assert.equal(calls.post.length, 0);
});

test('callback: client settings gone meanwhile → config', async () => {
  const row = baseRow();
  const { svc } = withRow(row);
  const { flowCookie, state } = await startFlow(svc, 'link');
  row.telegramClientId = null;
  assert.equal(
    (await callback(svc, flowCookie, { state })).redirectTo,
    '/settings/auth?telegram=config',
  );
});

test('callback: client ID or origin changed mid-flow → config, no exchange', async () => {
  for (const change of [
    { telegramClientId: '7000000002' },
    { telegramOrigin: 'https://other.example.com' },
  ]) {
    const row = baseRow();
    const { svc, calls } = withRow(row);
    const { flowCookie, state } = await startFlow(svc, 'link');
    Object.assign(row, change);
    assert.equal(
      (await callback(svc, flowCookie, { state, code: 'c' })).redirectTo,
      '/settings/auth?telegram=config',
    );
    assert.equal(calls.post.length, 0);
    assert.equal(row.telegramUserId, '123456789');
  }
});

test('callback: an expired but authentic link cookie returns to settings', async () => {
  const { svc } = withRow(baseRow());
  const flow = {
    state: 'st',
    mode: 'link',
    clientId: CLIENT_ID,
    verifier: 'v',
    nonce: 'n',
    redirectUri: CALLBACK,
    exp: Date.now() - 1000,
  };
  const cookie = Buffer.from(crypto.encrypt(JSON.stringify(flow))).toString('base64url');
  assert.equal(
    (await callback(svc, cookie, { state: 'st', code: 'c' })).redirectTo,
    '/settings/auth?telegram=state',
  );
});

test('callback: exchange and token failures map to their codes', async () => {
  const { svc } = withRow(baseRow(), {
    post: async () => ({ status: 200, data: { error: 'invalid_grant' } }),
  });
  let f = await startFlow(svc, 'login');
  assert.equal(
    (await callback(svc, f.flowCookie, { state: f.state })).redirectTo,
    '/login?telegram=exchange',
  );
  svc.http.post = async () => ({
    status: 200,
    data: { id_token: sign(claims({ nonce: 'wrong' })) },
  });
  f = await startFlow(svc, 'login');
  assert.equal(
    (await callback(svc, f.flowCookie, { state: f.state })).redirectTo,
    '/login?telegram=token',
  );
});

test('callback: unexpected internal errors still resolve to a redirect', async () => {
  const { svc } = withRow(baseRow());
  const f = await startFlow(svc, 'login');
  svc.authConfig.getRow = async () => {
    throw new Error('db down');
  };
  assert.equal(
    (await callback(svc, f.flowCookie, { state: f.state })).redirectTo,
    '/login?telegram=exchange',
  );
});

test('callback full path: link stores the account and enables the method', async () => {
  const row = baseRow({ telegramEnabled: false, telegramUserId: null, telegramDisplayName: null });
  let nonce;
  const { svc, updates, calls } = withRow(row, {
    post: async () => ({ status: 200, data: { id_token: sign(claims({ id: '555', nonce })) } }),
  });
  const f = await startFlow(svc, 'link');
  nonce = f.url.searchParams.get('nonce');
  const r = await callback(svc, f.flowCookie, { state: f.state });
  assert.deepEqual(r, { redirectTo: '/settings/auth?telegram=linked' });
  assert.deepEqual(updates, [
    { telegramUserId: '555', telegramDisplayName: '@owner', telegramEnabled: true },
  ]);
  // The code is redeemed with the verifier this flow's challenge was built from.
  const verifier = calls.post[0].body.get('code_verifier');
  assert.equal(
    createHash('sha256').update(verifier).digest('base64url'),
    f.url.searchParams.get('code_challenge'),
  );
  assert.equal(calls.post[0].body.get('redirect_uri'), CALLBACK);
});

function stubIdentity(svc, telegramId) {
  svc.exchangeCode = async () => 'id-token';
  svc.verifyIdToken = async () => ({ telegramId, displayName: null });
}

test('callback login: the linked account signs in', async () => {
  const { svc, updates } = withRow(baseRow());
  stubIdentity(svc, '123456789');
  const f = await startFlow(svc, 'login');
  assert.deepEqual(await callback(svc, f.flowCookie, { state: f.state }), {
    redirectTo: '/',
    username: 'admin',
  });
  assert.equal(updates.length, 0);
});

test('callback login: another Telegram account → mismatch, no session', async () => {
  const { svc } = withRow(baseRow());
  stubIdentity(svc, '999');
  const f = await startFlow(svc, 'login');
  assert.deepEqual(await callback(svc, f.flowCookie, { state: f.state }), {
    redirectTo: '/login?telegram=mismatch',
  });
});

test('callback login: method switched off during the round-trip → disabled', async () => {
  const row = baseRow();
  const { svc } = withRow(row);
  stubIdentity(svc, '123456789');
  const f = await startFlow(svc, 'login');
  row.telegramEnabled = false;
  assert.deepEqual(await callback(svc, f.flowCookie, { state: f.state }), {
    redirectTo: '/login?telegram=disabled',
  });
});
