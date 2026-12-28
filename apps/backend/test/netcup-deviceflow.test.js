// Unit tests for the netcup OAuth2 device-flow service (in-panel token acquisition).
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetcupDeviceFlowService } = require('../dist/connectors/netcup/netcup.device-flow.js');

// Keycloak's token endpoint returns HTTP 400 with `{ error }` while the user hasn't approved
// yet, so build an axios-shaped error (isAxiosError so axios.isAxiosError() picks it up).
function axiosErr(data) {
  return { isAxiosError: true, response: { status: 400, data } };
}

function withPost(post) {
  const svc = new NetcupDeviceFlowService();
  svc.http = { post };
  return svc;
}

test('start maps the device authorization response', async () => {
  const svc = withPost(async () => ({
    data: {
      device_code: 'DEV123',
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://x/device',
      verification_uri_complete: 'https://x/device?user_code=ABCD-EFGH',
      interval: 5,
      expires_in: 600,
    },
  }));
  const r = await svc.start();
  assert.equal(r.deviceCode, 'DEV123');
  assert.equal(r.userCode, 'ABCD-EFGH');
  assert.equal(r.verificationUriComplete, 'https://x/device?user_code=ABCD-EFGH');
  assert.equal(r.interval, 5);
  assert.equal(r.expiresIn, 600);
});

test('start applies defaults for missing interval/expiry', async () => {
  const svc = withPost(async () => ({ data: { device_code: 'D', user_code: 'U' } }));
  const r = await svc.start();
  assert.equal(r.interval, 5);
  assert.equal(r.expiresIn, 600);
  assert.equal(r.verificationUriComplete, '');
});

test('start throws on a malformed response', async () => {
  const svc = withPost(async () => ({ data: {} }));
  await assert.rejects(() => svc.start(), /unexpected device authorization/);
});

test('poll: refresh_token present → authorized', async () => {
  const svc = withPost(async () => ({ data: { refresh_token: 'eyJrefresh' } }));
  assert.deepEqual(await svc.poll('D'), { status: 'authorized', refreshToken: 'eyJrefresh' });
});

test('poll: authorization_pending (HTTP 400 body) → pending', async () => {
  const svc = withPost(async () => {
    throw axiosErr({ error: 'authorization_pending' });
  });
  assert.deepEqual(await svc.poll('D'), { status: 'pending' });
});

test('poll: slow_down → pending', async () => {
  const svc = withPost(async () => {
    throw axiosErr({ error: 'slow_down' });
  });
  assert.equal((await svc.poll('D')).status, 'pending');
});

test('poll: expired_token → expired', async () => {
  const svc = withPost(async () => {
    throw axiosErr({ error: 'expired_token' });
  });
  assert.equal((await svc.poll('D')).status, 'expired');
});

test('poll: access_denied → denied', async () => {
  const svc = withPost(async () => {
    throw axiosErr({ error: 'access_denied' });
  });
  assert.equal((await svc.poll('D')).status, 'denied');
});

test('poll: unknown error → error with message', async () => {
  const svc = withPost(async () => {
    throw axiosErr({ error: 'invalid_grant', error_description: 'bad device code' });
  });
  const r = await svc.poll('D');
  assert.equal(r.status, 'error');
  assert.equal(r.message, 'bad device code');
});

test('poll: non-axios error is rethrown', async () => {
  const svc = withPost(async () => {
    throw new Error('network down');
  });
  await assert.rejects(() => svc.poll('D'), /network down/);
});
