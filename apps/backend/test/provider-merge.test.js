// Merge and account-label rules for providers with several accounts. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  labelTaken,
  mergeError,
  mergedIdentity,
  mergedLabels,
} = require('../dist/providers/provider-rules.js');

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

test('mergeError refuses the same provider and different kinds', () => {
  assert.match(
    mergeError({ uuid: P1, kind: 'hostbill' }, { uuid: P1, kind: 'hostbill' }),
    /itself/,
  );
  assert.match(mergeError({ uuid: P1, kind: 'hostbill' }, { uuid: P2, kind: 'billmgr' }), /kind/);
  assert.equal(mergeError({ uuid: P1, kind: 'hostbill' }, { uuid: P2, kind: 'hostbill' }), null);
});

test('the source main account takes the source name, labels stay unique', () => {
  const source = [
    { uuid: 'a', label: null },
    { uuid: 'b', label: 'Work' },
  ];
  const target = [
    { uuid: 'c', label: null },
    { uuid: 'd', label: 'work' },
  ];
  assert.deepEqual(mergedLabels('Acme 2', source, target), [
    { uuid: 'a', label: 'Acme 2' },
    { uuid: 'b', label: 'Work (2)' },
  ]);
});

test('mergedLabels also avoids clashes between the moved accounts', () => {
  const source = [
    { uuid: 'a', label: null },
    { uuid: 'b', label: 'globex 2' },
  ];
  assert.deepEqual(mergedLabels('Globex 2', source, [{ uuid: 'c', label: null }]), [
    { uuid: 'a', label: 'Globex 2' },
    { uuid: 'b', label: 'globex 2 (2)' },
  ]);
});

test('target identity wins, only its empty fields are filled', () => {
  const source = {
    loginUrl: 'https://a',
    iconName: 'IconServer',
    iconBg: 'blue',
    faviconLink: 'f',
  };
  const target = { loginUrl: 'https://b', iconName: null, iconBg: null, faviconLink: null };
  assert.deepEqual(mergedIdentity(source, target), {
    iconName: 'IconServer',
    iconBg: 'blue',
    faviconLink: 'f',
  });
});

test('labelTaken is case-insensitive, skips the edited account and allows one main', () => {
  const accounts = [
    { uuid: 'a', label: null },
    { uuid: 'b', label: 'Work' },
  ];
  assert.equal(labelTaken(accounts, 'WORK'), true);
  assert.equal(labelTaken(accounts, 'work', 'b'), false);
  assert.equal(labelTaken(accounts, 'home'), false);
  assert.equal(labelTaken(accounts, null, 'b'), true);
  assert.equal(labelTaken(accounts, null, 'a'), false);
});
