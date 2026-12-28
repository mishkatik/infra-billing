// COOKIE_SECURE: explicit value wins, otherwise the flag follows NODE_ENV (issue #31).
const test = require('node:test');
const assert = require('node:assert/strict');
const { AppConfigService } = require('../dist/config/app-config.service.js');

const BASE_ENV = {
  DATABASE_URL: 'postgresql://t:t@127.0.0.1:5432/t',
  ENCRYPTION_KEY: 'dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktdGVzdA==',
};

function configFor(env) {
  const saved = process.env;
  process.env = { ...BASE_ENV, ...env };
  try {
    return new AppConfigService();
  } finally {
    process.env = saved;
  }
}

test('cookieSecure follows NODE_ENV when COOKIE_SECURE is unset', () => {
  assert.equal(configFor({ NODE_ENV: 'production' }).cookieSecure, true);
  assert.equal(configFor({ NODE_ENV: 'development' }).cookieSecure, false);
});

test('explicit COOKIE_SECURE overrides NODE_ENV both ways', () => {
  assert.equal(configFor({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }).cookieSecure, false);
  assert.equal(configFor({ NODE_ENV: 'development', COOKIE_SECURE: 'true' }).cookieSecure, true);
});

test('COOKIE_SECURE rejects non-boolean strings', () => {
  assert.throws(() => configFor({ COOKIE_SECURE: 'yes' }));
});
