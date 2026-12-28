// Unit tests for the incremental default passkey naming.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nextPasskeyName } = require('../dist/auth/passkey-name.util.js');

test('first key is "Passkey", then increments', () => {
  assert.equal(nextPasskeyName([]), 'Passkey');
  assert.equal(nextPasskeyName(['Passkey']), 'Passkey 2');
  assert.equal(nextPasskeyName(['Passkey', 'Passkey 2']), 'Passkey 3');
});

test('reuses the lowest free slot after a deletion', () => {
  assert.equal(nextPasskeyName(['Passkey 2']), 'Passkey'); // base freed
  assert.equal(nextPasskeyName(['Passkey', 'Passkey 3']), 'Passkey 2'); // gap reused
});

test('ignores nulls and custom names', () => {
  assert.equal(nextPasskeyName([null, 'My Yubikey']), 'Passkey');
  assert.equal(nextPasskeyName(['Passkey', null, 'Work laptop']), 'Passkey 2');
});
