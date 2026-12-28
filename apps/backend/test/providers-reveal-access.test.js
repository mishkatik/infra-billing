// The credential-reveal route hands back decrypted hoster passwords, TOTP seeds and API keys, so it
// must stay reachable only from the admin cookie session. API tokens are unscoped and live in
// scripts/CI — a leaked one must not be able to drain every stored credential.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Reflector } = require('@nestjs/core');
const { ProvidersController } = require('../dist/providers/providers.controller.js');
const { ProviderAccountsController } = require('../dist/providers/provider-accounts.controller.js');
const { IS_SESSION_ONLY_KEY } = require('../dist/auth/session-only.decorator.js');
const { AuthGuard } = require('../dist/auth/auth.guard.js');

// Reveal lives on the account (credentials are per account); every other provider and account
// handler stays session-OR-token.
const proto = ProviderAccountsController.prototype;
const TOKEN_ALLOWED = [
  [ProviderAccountsController, ['update', 'remove']],
  [
    ProvidersController,
    ['list', 'create', 'get', 'update', 'remove', 'addAccount', 'merge', 'netcupDeviceStart'],
  ],
];

test('revealCredentials carries @SessionOnly, the rest of the controllers do not', () => {
  assert.equal(Reflect.getMetadata(IS_SESSION_ONLY_KEY, proto.revealCredentials), true);
  for (const [cls, names] of TOKEN_ALLOWED) {
    assert.notEqual(Reflect.getMetadata(IS_SESSION_ONLY_KEY, cls), true, cls.name);
    for (const name of names) {
      assert.ok(cls.prototype[name], `${cls.name}.${name} exists`);
      assert.notEqual(Reflect.getMetadata(IS_SESSION_ONLY_KEY, cls.prototype[name]), true, name);
    }
  }
});

// Minimal ExecutionContext over a handler + the controller class, as Nest builds it.
function ctx(handler, req, cls = ProviderAccountsController) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => req }),
  };
}

const guard = (verifyApiToken, verify) =>
  new AuthGuard({ verifyApiToken, verify }, new Reflector());

const bearer = { headers: { authorization: 'Bearer ib_leaked' }, cookies: {} };
const session = { headers: {}, cookies: { 'infra-billing-session': 'jwt' } };

test('an API token is rejected on reveal but accepted on the other provider routes', async () => {
  const g = guard(
    async () => ({ name: 'ci-script', scope: 'full' }),
    async () => null,
  );

  await assert.rejects(
    () => g.canActivate(ctx(proto.revealCredentials, { ...bearer })),
    (e) => e.getStatus() === 403,
  );

  for (const [cls, names] of TOKEN_ALLOWED) {
    for (const name of names) {
      assert.equal(await g.canActivate(ctx(cls.prototype[name], { ...bearer }, cls)), true, name);
    }
  }
});

test('the admin session still reaches reveal', async () => {
  const g = guard(
    async () => null,
    async () => 'owner',
  );
  const req = { ...session };
  assert.equal(await g.canActivate(ctx(proto.revealCredentials, req)), true);
  assert.equal(req.authType, 'session');
});

test('no credentials at all is a 401, not a 403', async () => {
  const g = guard(
    async () => null,
    async () => null,
  );
  await assert.rejects(
    () => g.canActivate(ctx(proto.revealCredentials, { headers: {}, cookies: {} })),
    (e) => e.getStatus() === 401,
  );
});
