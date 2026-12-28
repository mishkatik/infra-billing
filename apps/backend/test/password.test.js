// Unit tests for scrypt password hashing used by DB-backed admin auth.
const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword } = require('../dist/auth/password.util.js');

test('hashPassword returns "saltHex:hashHex"', () => {
  const stored = hashPassword('correct horse battery staple');
  const parts = stored.split(':');
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^[0-9a-f]{32}$/); // 16-byte salt
  assert.match(parts[1], /^[0-9a-f]{128}$/); // 64-byte key
});

test('verifyPassword accepts the right password and rejects the wrong one', () => {
  const stored = hashPassword('s3cret-pass');
  assert.equal(verifyPassword('s3cret-pass', stored), true);
  assert.equal(verifyPassword('wrong-pass', stored), false);
});

test('each hash uses a fresh salt (same password → different output)', () => {
  assert.notEqual(hashPassword('same'), hashPassword('same'));
});

test('verifyPassword is safe against missing/malformed input', () => {
  assert.equal(verifyPassword('x', null), false);
  assert.equal(verifyPassword('x', undefined), false);
  assert.equal(verifyPassword('x', ''), false);
  assert.equal(verifyPassword('x', 'no-colon'), false);
  assert.equal(verifyPassword('x', 'deadbeef:'), false);
});
