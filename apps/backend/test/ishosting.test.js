const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { IshostingConnector } = require('../dist/connectors/ishosting/ishosting.connector');
const {
  normalizeIshostingBaseUrl,
  parseIshostingCredentials,
} = require('../dist/connectors/ishosting/ishosting.types');

const originalCreate = axios.create;

function connector(t, creds, expectedBaseUrl) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, expectedBaseUrl);
    assert.equal(config.headers['X-Api-Token'], 'tok');
    assert.equal(config.maxRedirects, 0);
    return originalCreate({
      ...config,
      adapter: async (request) => {
        if (request.url !== '/profile') throw new Error(`unexpected ${request.url}`);
        return { data: { balance: '12.50$' } };
      },
    });
  });
  return new IshostingConnector(creds);
}

test('defaults to the .com API host', async (t) => {
  const c = connector(t, { token: 'tok' }, 'https://api.ishosting.com');
  const account = await c.fetchAccount(new AbortController().signal);
  assert.equal(account.balance.toString(), '12.5');
});

test('baseUrl picks the .io API host, also from the client area origin', (t) => {
  assert.ok(
    connector(t, { token: 'tok', baseUrl: 'https://api.ishosting.io' }, 'https://api.ishosting.io'),
  );
  t.mock.restoreAll();
  assert.ok(
    connector(t, { token: 'tok', baseUrl: 'https://My.IShosting.io/' }, 'https://api.ishosting.io'),
  );
});

test('baseUrl is limited to the two ishosting API hosts', () => {
  for (const baseUrl of [
    'https://evil.example',
    'https://api.ishosting.io.evil.example',
    'http://api.ishosting.io',
    'https://api.ishosting.net',
  ]) {
    assert.equal(normalizeIshostingBaseUrl(baseUrl), null);
    assert.throws(() => new IshostingConnector({ token: 'tok', baseUrl }), /baseUrl must be/);
  }
});

test('stored credentials: JSON with a base URL, or a bare token saved before the field', () => {
  assert.deepEqual(
    parseIshostingCredentials('{"token":"tok","baseUrl":"https://api.ishosting.io"}'),
    {
      token: 'tok',
      baseUrl: 'https://api.ishosting.io',
    },
  );
  assert.deepEqual(parseIshostingCredentials('legacy-token'), { token: 'legacy-token' });
  // A bare token that happens to be valid JSON is still a bare token.
  assert.deepEqual(parseIshostingCredentials('12345'), { token: '12345' });
});

test('credentials: bare token stays readable, base URL is allowlisted and merged on edit', () => {
  const { ProviderCredentialsService } = require('../dist/providers/provider-credentials.service');
  const service = new ProviderCredentialsService({
    encrypt: (value) => Buffer.from(value),
    decrypt: (value) => Buffer.from(value).toString(),
  });
  // Saved before the base URL field existed: the bare token.
  const legacy = Buffer.from('legacy-token');
  assert.deepEqual(service.hints('ishosting', legacy), { baseUrl: null, hasToken: true });
  assert.deepEqual(service.reveal('ishosting', legacy), { token: 'legacy-token' });

  // A base-URL-only edit keeps the token and canonicalizes the client area origin.
  const moved = service.buildCredentials(
    'ishosting',
    { baseUrl: 'https://my.ishosting.io/' },
    legacy,
  );
  assert.deepEqual(JSON.parse(moved.toString()), {
    token: 'legacy-token',
    baseUrl: 'https://api.ishosting.io',
  });
  assert.deepEqual(service.hints('ishosting', moved), {
    baseUrl: 'https://api.ishosting.io',
    hasToken: true,
  });
  // A token-only edit keeps the base URL.
  const rotated = service.buildCredentials('ishosting', { token: 'new-token' }, moved);
  assert.deepEqual(JSON.parse(rotated.toString()), {
    token: 'new-token',
    baseUrl: 'https://api.ishosting.io',
  });

  assert.throws(
    () => service.buildCredentials('ishosting', { token: 't', baseUrl: 'https://evil.example' }),
    /base URL must be/,
  );
  assert.throws(
    () => service.buildCredentials('ishosting', { baseUrl: 'https://api.ishosting.io' }),
    /API token/,
  );
  assert.equal(service.buildCredentials('ishosting', {}, moved), null);
});
