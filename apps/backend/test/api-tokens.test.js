// Unit tests for API token generation + hashing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { generateToken, hashToken, tokenPrefix } = require('../dist/api-tokens/token.util.js');

test('generateToken has the ib_ prefix and a URL-safe base64 body', () => {
  const tok = generateToken();
  assert.match(tok, /^ib_[A-Za-z0-9_-]+$/); // base64url: no +, /, or =
  assert.ok(tok.length > 40); // 32 random bytes → ~43 base64url chars + prefix
});

test('generateToken is unique across calls', () => {
  const set = new Set(Array.from({ length: 1000 }, () => generateToken()));
  assert.equal(set.size, 1000);
});

test('hashToken is the deterministic 64-hex sha256 and never the raw token', () => {
  const tok = 'ib_test';
  const h = hashToken(tok);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, hashToken(tok)); // deterministic
  assert.notEqual(h, tok); // never the raw value
  // matches a plain sha256 — same as the Postgres backfill encode(sha256(token::bytea),'hex')
  assert.equal(h, createHash('sha256').update(tok).digest('hex'));
});

test('tokenPrefix returns ib_ + first 8 body chars (11 total)', () => {
  const tok = generateToken();
  assert.equal(tokenPrefix(tok), tok.slice(0, 11));
  assert.equal(tokenPrefix(tok).length, 11);
  assert.match(tokenPrefix(tok), /^ib_/);
});
