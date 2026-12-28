// Unit tests for the HostBill connector mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const { HostbillConnector } = require('../dist/connectors/hostbill/hostbill.connector.js');

const BALANCE = {
  success: true,
  details: { currency: 'руб.', acc_balance: '12.00', acc_credit: '34.50' },
};
const SERVICES = {
  services: [
    {
      id: '301',
      name: 'VPS Pro',
      domain: 'vps.example.com',
      total: '120.00',
      billingcycle: 'Annually',
      next_due: '2027-01-15',
      status: 'Active',
    },
    {
      id: '302',
      name: 'Shared',
      domain: 'site.example.com',
      total: '5.00',
      billingcycle: 'Monthly',
      next_due: '2026-07-01',
      status: 'Active',
    },
    { id: '303', name: 'Old', total: '9.00', billingcycle: 'Monthly', status: 'Cancelled' },
  ],
};

// Real shape: paid invoices carry a datepaid; unpaid ones have "0000-00-00 ...".
const INVOICES = {
  invoices: [
    {
      id: '1001',
      number: 'INV-1001',
      date: '2026-05-15',
      datepaid: '2026-05-24 12:00:00',
      total: '500.00',
      status: 'Paid',
      currency: 'RUB',
    },
    {
      id: '1002',
      number: 'INV-1002',
      date: '2026-06-15',
      datepaid: '0000-00-00 00:00:00',
      total: '500.00',
      status: 'Unpaid',
      currency: 'RUB',
    },
  ],
};

function makeConnector() {
  const conn = new HostbillConnector({
    baseUrl: 'https://x/api',
    username: 'a@b.c',
    password: 'p',
  });
  conn.http = {
    post: async () => ({ data: { token: 'jwt-token' } }),
    get: async (url) => ({
      data: url.includes('balance')
        ? BALANCE
        : url.startsWith('invoice/')
          ? { invoice: { total: 500, credit: 0 } }
          : url.includes('invoice')
            ? INVOICES
            : SERVICES,
    }),
  };
  return conn;
}

test('fetchAccount uses acc_credit + normalizes currency label to ISO', async () => {
  const conn = makeConnector();
  let invoiceCalls = 0;
  const inner = conn.http.get;
  conn.http.get = async (url) => {
    if (url.includes('invoice')) invoiceCalls += 1;
    return inner(url);
  };
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '34.5');
  assert.equal(acc.currency, 'RUB'); // "руб." -> RUB
  assert.equal(invoiceCalls, 0); // /balance had a currency → no invoice lookup
});

// /balance with an empty currency ("" — seen on a real install) falls back to the
// account currency taken from invoices (TRY), not a blanket USD.
function makeConnectorEmptyBalanceCurrency(invoices) {
  const conn = new HostbillConnector({
    baseUrl: 'https://x/api',
    username: 'a@b.c',
    password: 'p',
  });
  const balance = { success: true, details: { currency: '', acc_balance: 0, acc_credit: '4.00' } };
  conn.http = {
    post: async () => ({ data: { token: 'jwt-token' } }),
    get: async (url) => ({ data: url.includes('balance') ? balance : invoices }),
  };
  return conn;
}

test('fetchAccount derives currency from invoices when /balance currency is empty', async () => {
  const invoices = { invoices: [{ id: '1', total: '180.00', status: 'Paid', currency: 'TRY' }] };
  const acc = await makeConnectorEmptyBalanceCurrency(invoices).fetchAccount(
    new AbortController().signal,
  );
  assert.equal(acc.balance.toString(), '4');
  assert.equal(acc.currency, 'TRY');
});

test('fetchAccount falls back to USD when /balance currency is empty and no invoices', async () => {
  const acc = await makeConnectorEmptyBalanceCurrency({ invoices: [] }).fetchAccount(
    new AbortController().signal,
  );
  assert.equal(acc.currency, 'USD');
});

test('fetchServices maps services, billing cycles, skips cancelled', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2); // cancelled skipped
  const annual = svcs.find((s) => s.externalId === '301');
  assert.equal(annual.name, 'VPS Pro');
  assert.equal(annual.period, 'yearly');
  assert.equal(annual.cost.toString(), '120');
  assert.equal(annual.nextBilling instanceof Date, true);
  const monthly = svcs.find((s) => s.externalId === '302');
  assert.equal(monthly.period, 'monthly');
  assert.equal(monthly.cost.toString(), '5');
});

test('fetchPayments imports only PAID invoices as topups, dated by datepaid', async () => {
  const items = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(items.length, 1); // unpaid invoice skipped
  const p = items[0];
  assert.equal(p.externalId, 'invoice:1001');
  assert.equal(p.type, 'topup');
  assert.equal(p.amount.toString(), '500');
  assert.equal(p.currency, 'RUB');
  assert.equal(p.date.toISOString().slice(0, 10), '2026-05-24'); // datepaid, not invoice date
});

// Payments built from a paid-invoice list plus per-invoice details (id -> detail or error).
function makePaymentsConnector(invoices, details) {
  const conn = new HostbillConnector({
    baseUrl: 'https://x/api',
    username: 'a@b.c',
    password: 'p',
  });
  const detailCalls = [];
  conn.http = {
    post: async () => ({ data: { token: 'jwt-token' } }),
    get: async (url) => {
      if (url === 'invoice') return { data: { invoices } };
      const id = url.slice('invoice/'.length);
      detailCalls.push(id);
      const d = details[id];
      if (d instanceof Error) throw d;
      return { data: { invoice: d } };
    },
  };
  return { conn, detailCalls };
}

function httpError(status) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { error: ['invalid method'] } },
  });
}

const paidInvoice = (id, total) => ({
  id,
  number: `N-${id}`,
  date: '2026-10-15',
  datepaid: '2026-10-15 12:00:00',
  total,
  status: 'Paid',
  currency: 'EUR',
});

// Funds added via a gateway, then a server invoice paid from that balance.
test('fetchPayments skips an invoice paid entirely from the account balance', async () => {
  const { conn, detailCalls } = makePaymentsConnector(
    [
      paidInvoice('2003', '1000.00'),
      paidInvoice('2002', '1000.00'),
      { ...paidInvoice('2001', '1000.00'), status: 'Cancelled', datepaid: '0000-00-00 00:00:00' },
    ],
    {
      2003: { subtotal: 1000, credit: 1000, total: 0, grandtotal: 1000 },
      2002: { subtotal: 1000, credit: 0, total: 1000, grandtotal: 1000 },
    },
  );
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.deepEqual(
    items.map((p) => [p.externalId, p.type, p.amount.toString()]),
    [['invoice:2002', 'topup', '1000']],
  );
  assert.deepEqual(detailCalls.sort(), ['2002', '2003']); // no detail for the cancelled one
});

test('fetchPayments counts only the part paid in when credit covered part of an invoice', async () => {
  const { conn } = makePaymentsConnector([paidInvoice('10', '100.00')], {
    10: { subtotal: 100, credit: 40, total: 60, grandtotal: 100 },
  });
  const [p] = await conn.fetchPayments(new AbortController().signal);
  assert.equal(p.amount.toString(), '60');
});

test('fetchPayments falls back to the list total when the install has no detail route', async () => {
  const { conn } = makePaymentsConnector([paidInvoice('11', '75.50')], { 11: httpError(404) });
  const [p] = await conn.fetchPayments(new AbortController().signal);
  assert.equal(p.externalId, 'invoice:11');
  assert.equal(p.amount.toString(), '75.5');
});

test('fetchPayments fails instead of guessing when a detail request errors', async () => {
  const { conn } = makePaymentsConnector([paidInvoice('12', '75.50')], { 12: httpError(500) });
  await assert.rejects(conn.fetchPayments(new AbortController().signal), /500/);
});

// Two invoices merged into one and paid together: HostBill marks all three Paid.
test('fetchPayments counts a merged invoice once, not its merged parts', async () => {
  const { conn, detailCalls } = makePaymentsConnector(
    [
      paidInvoice('3005', '400.00'),
      { ...paidInvoice('3001', '380.00'), merge_id: '3005' },
      { ...paidInvoice('3002', '20.00'), merge_id: '3005' },
      // merged into an invoice that isn't paid (e.g. cancelled), then paid on its own
      { ...paidInvoice('3003', '5.00'), merge_id: '9000' },
      { ...paidInvoice('3004', '9.00'), merge_id: null },
    ],
    {
      3005: { credit: 0, total: 400 },
      3003: { credit: 0, total: 5 },
      3004: { credit: 0, total: 9 },
    },
  );
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.deepEqual(
    items.map((p) => [p.externalId, p.amount.toString()]),
    [
      ['invoice:3005', '400'],
      ['invoice:3003', '5'],
      ['invoice:3004', '9'],
    ],
  );
  assert.deepEqual(detailCalls.sort(), ['3003', '3004', '3005']);
});

test('fetchPayments fetches details for every paid invoice across batches', async () => {
  const invoices = Array.from({ length: 12 }, (_, i) => paidInvoice(String(i + 1), '10.00'));
  const details = Object.fromEntries(invoices.map((inv) => [inv.id, { credit: 0, total: 10 }]));
  const { conn, detailCalls } = makePaymentsConnector(invoices, details);
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.equal(items.length, 12);
  assert.equal(detailCalls.length, 12);
});
