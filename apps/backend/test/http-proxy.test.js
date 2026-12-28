// Per-account SOCKS proxy: createHttp picks the agent of the surrounding withProxy context.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { createHttp, proxyAgent, withProxy } = require('../dist/connectors/common/http.js');

test('no proxy outside withProxy or with an empty URL', async () => {
  assert.equal(createHttp().defaults.httpsAgent, undefined);
  await withProxy(null, async () => {
    assert.equal(createHttp().defaults.httpsAgent, undefined);
    assert.equal(proxyAgent(), undefined);
  });
});

test('clients made inside withProxy get the SOCKS agent', async () => {
  await withProxy('socks5h://127.0.0.1:1080', async () => {
    const http = createHttp({ timeout: 1000 });
    assert.ok(http.defaults.httpsAgent instanceof SocksProxyAgent);
    assert.equal(http.defaults.httpAgent, http.defaults.httpsAgent);
    assert.equal(http.defaults.proxy, false);
  });
  assert.equal(createHttp().defaults.httpsAgent, undefined);
});

test('parallel contexts keep their own proxy', async () => {
  const seen = await Promise.all(
    ['socks5h://127.0.0.1:1081', 'socks5h://127.0.0.1:1082'].map((url) =>
      withProxy(url, async () => {
        await new Promise((r) => setTimeout(r, 10));
        return createHttp().defaults.httpsAgent.proxy.port;
      }),
    ),
  );
  assert.deepEqual(seen, [1081, 1082]);
});

test('the request connects to the proxy, not the target', async () => {
  let connections = 0;
  const server = net.createServer((s) => {
    connections++;
    s.destroy();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await withProxy(`socks5h://127.0.0.1:${port}`, async () => {
      await assert.rejects(createHttp({ timeout: 2000 }).get('https://example.invalid/'));
    });
    assert.equal(connections, 1);
  } finally {
    server.close();
  }
});
