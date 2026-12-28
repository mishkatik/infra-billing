// Sign-in lockout guard: no auth settings change, passkey deletion or Telegram unlink may leave the
// owner without a working way in. Changing Telegram client settings drops the link.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { BadRequestException, NotFoundException } = require('@nestjs/common');
const { CryptoService } = require('../dist/crypto/crypto.service.js');
const { AuthConfigService } = require('../dist/auth/auth-config.service.js');
const { WebAuthnService } = require('../dist/auth/webauthn.service.js');

const crypto = new CryptoService({ encryptionKey: randomBytes(32).toString('base64') });
const ORIGIN = 'https://panel.example.com';

const TG_LINKED = {
  telegramEnabled: true,
  telegramClientId: '7000000001',
  telegramClientSecretEnc: crypto.encrypt('old-secret'),
  telegramOrigin: ORIGIN,
  telegramUserId: '123',
  telegramDisplayName: '@owner',
};
const TG_NONE = {
  telegramEnabled: false,
  telegramClientId: null,
  telegramClientSecretEnc: null,
  telegramOrigin: null,
  telegramUserId: null,
  telegramDisplayName: null,
};

function setup({ row = {}, passkeyCount = 0 } = {}) {
  const state = {
    row: {
      username: 'admin',
      passwordEnabled: true,
      passkeyEnabled: false,
      rpId: null,
      rpName: null,
      rpOrigin: null,
      ...TG_NONE,
      ...row,
    },
    passkeyCount,
    updates: [],
    deleted: [],
  };
  const repo = {
    find: async () => state.row,
    count: async () => 1,
    update: async (data) => {
      state.updates.push(data);
      Object.assign(state.row, data);
      return state.row;
    },
  };
  const passkeys = {
    count: async () => state.passkeyCount,
    findByUuid: async (uuid) => (uuid === 'missing' ? null : { uuid }),
    delete: async (uuid) => {
      state.deleted.push(uuid);
      state.passkeyCount--;
    },
  };
  const authConfig = new AuthConfigService(repo, passkeys, crypto);
  const webauthn = new WebAuthnService(passkeys, authConfig, {});
  return { state, authConfig, webauthn };
}

async function refused(promise, re = /at least one working sign-in method/) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof BadRequestException, String(e));
    assert.match(e.message, re);
    return true;
  });
}

// ---- assertSignInPossible ----

test('assertSignInPossible: any single working method is enough', () => {
  const { authConfig } = setup();
  const off = {
    passwordEnabled: false,
    passkeyEnabled: false,
    passkeyCount: 0,
    telegramUsable: false,
  };
  assert.throws(() => authConfig.assertSignInPossible(off), BadRequestException);
  authConfig.assertSignInPossible({ ...off, passwordEnabled: true });
  authConfig.assertSignInPossible({ ...off, passkeyEnabled: true, passkeyCount: 1 });
  authConfig.assertSignInPossible({ ...off, telegramUsable: true });
  // Passkeys enabled but none registered, or registered but switched off, don't count.
  assert.throws(() => authConfig.assertSignInPossible({ ...off, passkeyEnabled: true }));
  assert.throws(() => authConfig.assertSignInPossible({ ...off, passkeyCount: 3 }));
});

// ---- patchConfig: password / passkey ----

test('cannot switch off the only method (password)', async () => {
  const { authConfig, state } = setup();
  await refused(authConfig.patchConfig({ passwordEnabled: false }));
  assert.equal(state.updates.length, 0);
});

test('cannot switch off password and passkeys in one patch', async () => {
  const { authConfig } = setup({ row: { passkeyEnabled: true }, passkeyCount: 2 });
  await refused(authConfig.patchConfig({ passwordEnabled: false, passkeyEnabled: false }));
});

test('password off is allowed with passkeys enabled and at least one registered', async () => {
  const { authConfig, state } = setup({ row: { passkeyEnabled: true }, passkeyCount: 1 });
  const cfg = await authConfig.patchConfig({ passwordEnabled: false });
  assert.equal(cfg.passwordEnabled, false);
  assert.deepEqual(state.updates, [{ passwordEnabled: false }]);
});

test('password off is refused with passkeys enabled but none registered', async () => {
  const { authConfig } = setup({ row: { passkeyEnabled: true }, passkeyCount: 0 });
  await refused(authConfig.patchConfig({ passwordEnabled: false }));
});

test('password off is allowed when Telegram is usable', async () => {
  const { authConfig } = setup({ row: TG_LINKED });
  assert.equal((await authConfig.patchConfig({ passwordEnabled: false })).passwordEnabled, false);
});

test('password off is refused when Telegram is linked but switched off', async () => {
  const { authConfig } = setup({ row: { ...TG_LINKED, telegramEnabled: false } });
  await refused(authConfig.patchConfig({ passwordEnabled: false }));
});

test('switching password off and Telegram on together works when Telegram is linked', async () => {
  const { authConfig } = setup({ row: { ...TG_LINKED, telegramEnabled: false } });
  const cfg = await authConfig.patchConfig({ passwordEnabled: false, telegramEnabled: true });
  assert.equal(cfg.passwordEnabled, false);
  assert.equal(cfg.telegramEnabled, true);
});

// ---- patchConfig: Telegram ----

test('telegramEnabled=true without a linked account → 400', async () => {
  const notLinked = { ...TG_LINKED, telegramEnabled: false, telegramUserId: null };
  const { authConfig, state } = setup({ row: notLinked });
  await refused(authConfig.patchConfig({ telegramEnabled: true }), /Link your Telegram/);
  // Also without any client settings at all.
  const bare = setup();
  await refused(bare.authConfig.patchConfig({ telegramEnabled: true }), /Link your Telegram/);
  assert.equal(state.updates.length, 0);
});

test('telegramEnabled=true with a linked account is saved', async () => {
  const { authConfig, state } = setup({ row: { ...TG_LINKED, telegramEnabled: false } });
  assert.equal((await authConfig.patchConfig({ telegramEnabled: true })).telegramEnabled, true);
  assert.deepEqual(state.updates, [{ telegramEnabled: true }]);
});

test('switching off Telegram when it is the only method is refused', async () => {
  const { authConfig } = setup({ row: { ...TG_LINKED, passwordEnabled: false } });
  await refused(authConfig.patchConfig({ telegramEnabled: false }));
});

for (const [what, patch] of [
  ['client id', { telegramClientId: '7000000002' }],
  ['cleared client id', { telegramClientId: '' }],
  ['client secret', { telegramClientSecret: 'new-secret' }],
  ['origin', { telegramOrigin: 'https://other.example.com' }],
  ['cleared origin', { telegramOrigin: '' }],
]) {
  test(`changing the ${what} drops the link and disables Telegram`, async () => {
    const { authConfig, state } = setup({ row: TG_LINKED });
    const cfg = await authConfig.patchConfig(patch);
    assert.equal(cfg.telegramEnabled, false);
    assert.equal(cfg.telegramUserId, '');
    assert.equal(cfg.telegramDisplayName, '');
    const [data] = state.updates;
    assert.equal(data.telegramUserId, null);
    assert.equal(data.telegramDisplayName, null);
    assert.equal(data.telegramEnabled, false);
  });

  test(`changing the ${what} is refused when Telegram is the only method`, async () => {
    const { authConfig, state } = setup({ row: { ...TG_LINKED, passwordEnabled: false } });
    await refused(authConfig.patchConfig(patch));
    assert.equal(state.updates.length, 0);
    assert.equal(state.row.telegramUserId, '123');
  });
}

test('a creds change wins over telegramEnabled=true in the same patch', async () => {
  const { authConfig } = setup({ row: TG_LINKED });
  const cfg = await authConfig.patchConfig({
    telegramClientId: '7000000009',
    telegramEnabled: true,
  });
  assert.equal(cfg.telegramEnabled, false);
  assert.equal(cfg.telegramUserId, '');
});

test('a new secret is stored encrypted', async () => {
  const { authConfig, state } = setup({ row: TG_LINKED });
  const cfg = await authConfig.patchConfig({ telegramClientSecret: 'new-secret' });
  assert.equal(cfg.hasTelegramClientSecret, true);
  assert.equal(crypto.decrypt(state.row.telegramClientSecretEnc), 'new-secret');
});

test('resending the same client id and origin keeps the link', async () => {
  const { authConfig, state } = setup({ row: { ...TG_LINKED, passwordEnabled: false } });
  const cfg = await authConfig.patchConfig({
    telegramClientId: TG_LINKED.telegramClientId,
    telegramOrigin: ORIGIN,
  });
  assert.equal(cfg.telegramUserId, '123');
  assert.equal(cfg.telegramEnabled, true);
  const [data] = state.updates;
  assert.ok(!('telegramUserId' in data));
  assert.ok(!('telegramEnabled' in data));
});

test('an empty or omitted secret keeps the stored one and the link', async () => {
  for (const patch of [{ telegramClientSecret: '' }, { telegramClientSecret: undefined }, {}]) {
    const { authConfig, state } = setup({ row: { ...TG_LINKED, passwordEnabled: false } });
    const before = state.row.telegramClientSecretEnc;
    const cfg = await authConfig.patchConfig(patch);
    assert.equal(cfg.telegramUserId, '123');
    assert.equal(state.row.telegramClientSecretEnc, before);
    assert.ok(!('telegramClientSecretEnc' in state.updates[0]));
  }
});

test('first-time client settings save (nothing linked yet) is fine with password on', async () => {
  const { authConfig, state } = setup();
  const cfg = await authConfig.patchConfig({
    telegramClientId: '7000000001',
    telegramClientSecret: 's',
    telegramOrigin: ORIGIN,
  });
  assert.equal(cfg.telegramClientId, '7000000001');
  assert.equal(cfg.telegramOrigin, ORIGIN);
  assert.equal(cfg.hasTelegramClientSecret, true);
  assert.equal(cfg.telegramEnabled, false);
  assert.equal(crypto.decrypt(state.row.telegramClientSecretEnc), 's');
});

test('getStatus reports Telegram only when usable', async () => {
  assert.equal((await setup({ row: TG_LINKED }).authConfig.getStatus()).telegramEnabled, true);
  const disabled = setup({ row: { ...TG_LINKED, telegramEnabled: false } });
  assert.equal((await disabled.authConfig.getStatus()).telegramEnabled, false);
  const noSecret = setup({ row: { ...TG_LINKED, telegramClientSecretEnc: null } });
  assert.equal((await noSecret.authConfig.getStatus()).telegramEnabled, false);
});

// ---- unlinkTelegram ----

test('unlink is refused when Telegram is the only method', async () => {
  const { authConfig, state } = setup({ row: { ...TG_LINKED, passwordEnabled: false } });
  await refused(authConfig.unlinkTelegram());
  assert.equal(state.updates.length, 0);
});

test('unlink clears the account and disables the method', async () => {
  const { authConfig, state } = setup({
    row: { ...TG_LINKED, passwordEnabled: false, passkeyEnabled: true },
    passkeyCount: 1,
  });
  await authConfig.unlinkTelegram();
  assert.deepEqual(state.updates, [
    { telegramUserId: null, telegramDisplayName: null, telegramEnabled: false },
  ]);
  // Client settings stay, so linking again is one click.
  assert.equal(state.row.telegramClientId, TG_LINKED.telegramClientId);
});

// ---- WebAuthnService.delete ----

test('deleting the last passkey is refused when nothing else works', async () => {
  const { webauthn, state } = setup({
    row: { passwordEnabled: false, passkeyEnabled: true },
    passkeyCount: 1,
  });
  await refused(webauthn.delete('pk1'));
  assert.deepEqual(state.deleted, []);
  // Linked but switched off Telegram doesn't count either.
  const off = setup({
    row: { ...TG_LINKED, telegramEnabled: false, passwordEnabled: false, passkeyEnabled: true },
    passkeyCount: 1,
  });
  await refused(off.webauthn.delete('pk1'));
});

test('deleting the last passkey is allowed with password or usable Telegram', async () => {
  const pw = setup({ row: { passkeyEnabled: true }, passkeyCount: 1 });
  await pw.webauthn.delete('pk1');
  assert.deepEqual(pw.state.deleted, ['pk1']);
  const tg = setup({
    row: { ...TG_LINKED, passwordEnabled: false, passkeyEnabled: true },
    passkeyCount: 1,
  });
  await tg.webauthn.delete('pk1');
  assert.deepEqual(tg.state.deleted, ['pk1']);
});

test('deleting a passkey that is not the last one is allowed', async () => {
  const { webauthn, state } = setup({
    row: { passwordEnabled: false, passkeyEnabled: true },
    passkeyCount: 2,
  });
  await webauthn.delete('pk1');
  assert.deepEqual(state.deleted, ['pk1']);
  await refused(webauthn.delete('pk2'));
});

test('deleting an unknown passkey → 404', async () => {
  const { webauthn } = setup({ passkeyCount: 1 });
  await assert.rejects(webauthn.delete('missing'), NotFoundException);
});
