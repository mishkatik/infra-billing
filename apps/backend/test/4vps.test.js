// Unit tests for the 4VPS.SU connector mapping, shaped after the API docs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FourVpsConnector } = require('../dist/connectors/4vps/4vps.connector.js');

// Real shapes from https://4vps.su/page/api — every response is wrapped in { error, data }.
const BALANCE = { error: false, data: { userBalance: 77825 } };
const SERVERS = {
  error: false,
  data: {
    serverlist: [
      {
        id: 1001,
        name: 'MyFirstServer',
        tname: 'USA-cx01',
        price: 420, // monthly, RUB
        dc: 7,
        image: 'Alma Linux 8',
        cpu: 1,
        mem: 1,
        disk: 10,
        ipv4: '192.0.2.20',
        status: 'active',
        time: 1664275501,
        expired: 1666781101,
        autoprolong: 1,
        deleted: 0,
      },
      { id: 9999, name: 'Gone', price: 100, dc: 7, status: 'active', expired: 1, deleted: 1 },
    ],
  },
};
const DCLIST = {
  error: false,
  data: { dcList: { 7: { id: 7, flag: 'us', dc_name: 'США ДЦ1' } } },
};

function makeConnector() {
  const conn = new FourVpsConnector({ token: 'k', panelId: '1' });
  conn.http = {
    get: async (url) => ({
      data: url.includes('/userBalance')
        ? BALANCE
        : url.includes('/myservers')
          ? SERVERS
          : url.includes('/getDcList')
            ? DCLIST
            : { error: false, data: {} },
    }),
  };
  return conn;
}

test('fetchAccount: balance + RUB currency from userBalance', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '77825');
  assert.equal(acc.currency, 'RUB');
});

test('fetchServices: maps servers, monthly RUB price, country from DC flag, skips deleted', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1); // deleted server filtered out
  const s = svcs[0];
  assert.equal(s.externalId, '1001');
  assert.equal(s.name, 'MyFirstServer');
  assert.equal(s.type, 'vps');
  assert.equal(s.cost.toString(), '420');
  assert.equal(s.currency, 'RUB');
  assert.equal(s.period, 'monthly');
  assert.equal(s.countryCode, 'US'); // dc 7 → flag "us"
  assert.equal(s.nextBilling instanceof Date, true);
  assert.equal(s.nextBilling.getTime(), 1666781101 * 1000); // expired (unix s) → ms
});

test('fetchServices: no DC match → country left unset (best-effort)', async () => {
  const conn = makeConnector();
  conn.http = {
    get: async (url) => ({
      data: url.includes('/userBalance')
        ? BALANCE
        : url.includes('/myservers')
          ? SERVERS
          : { error: false, data: { dcList: {} } }, // empty DC list
    }),
  };
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs[0].countryCode, undefined);
});
