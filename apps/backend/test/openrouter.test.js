// Unit tests for the OpenRouter connector mapping. The Management API exposes credits via
// /credits and a per-model/per-day usage table via /activity (~last 30 UTC days) — there is no
// server or invoice list, so services are synthesised from the models that actually saw traffic.
// Costs are plain USD floats (no minor units); /models is only a display-name catalog.
const test = require('node:test');
const assert = require('node:assert/strict');
const { OpenRouterConnector } = require('../dist/connectors/openrouter/openrouter.connector.js');
const {
  OPENROUTER_CURRENCY,
  formatOpenRouterModelName,
  openRouterModelExternalId,
  openRouterVendorFromModel,
  stripOpenRouterVendorPrefix,
} = require('../dist/connectors/openrouter/openrouter.mapper.js');
const { parseOpenRouterCredentials } = require('../dist/connectors/openrouter/openrouter.types.js');

// Frozen "now" for the tests that depend on the current-month split (2026-06).
const NOW = new Date('2026-06-15T12:00:00Z');

const KEY = { data: { is_management_key: true, label: 'infra-billing' } };
const CREDITS = { data: { total_credits: 25, total_usage: 4.75 } };

const ACTIVITY = {
  data: [
    // Spend in both the previous and the current month → current month wins as the cost.
    {
      date: '2026-05-31',
      model: 'anthropic/claude-opus-4.5',
      provider_name: 'Anthropic',
      usage: 1.25,
      requests: 40,
    },
    { date: '2026-06-02', model: 'anthropic/claude-opus-4.5', usage: 2.5, requests: 60 },
    {
      date: '2026-06-14',
      model: 'anthropic/claude-opus-4.5',
      provider_name: 'Google Vertex',
      usage: 0.25,
      requests: 10,
    },
    // Only last-month spend → cost falls back to the whole activity window.
    { date: '2026-05-20', model: 'openai/gpt-5.2', usage: 0.75, requests: 12 },
    // Free model: no spend but real traffic → kept as a zero-cost service.
    { date: '2026-06-10', model: 'meta-llama/llama-4-scout:free', usage: 0, requests: 7 },
    // Rows without a model slug are noise — no service, no payment.
    { date: '2026-06-11', model: '', usage: 0.5, requests: 1 },
  ],
};

const MODELS_TEXT = {
  data: [
    { id: 'anthropic/claude-opus-4.5', name: 'Anthropic: Claude Opus 4.5' },
    { id: 'openai/gpt-5.2', name: 'OpenAI: GPT-5.2' },
    { id: 'no-name/model' }, // catalog entries without a name are ignored
  ],
};
const MODELS_EMBEDDINGS = {
  data: [{ id: 'openai/text-embedding-4', name: 'OpenAI: Embedding 4' }],
};

function makeConnector({ creds = { token: 'mk' }, routes = {} } = {}) {
  const conn = new OpenRouterConnector(creds);
  const table = {
    '/key': KEY,
    '/credits': CREDITS,
    '/activity': ACTIVITY,
    '/models:text': MODELS_TEXT,
    '/models:embeddings': MODELS_EMBEDDINGS,
    ...routes,
  };
  const calls = [];
  conn.http = {
    get: async (url, config = {}) => {
      calls.push({ url, modality: config.params?.output_modalities });
      const key = url === '/models' ? `/models:${config.params?.output_modalities}` : url;
      const value = table[key];
      if (value === undefined) throw new Error(`unstubbed route ${key}`);
      if (value instanceof Error) throw value;
      return { data: value };
    },
  };
  conn.calls = calls;
  return conn;
}

const countCalls = (conn, url) => conn.calls.filter((c) => c.url === url).length;

test('kind + currency', () => {
  assert.equal(new OpenRouterConnector({ token: 'mk' }).kind(), 'openrouter');
  assert.equal(OPENROUTER_CURRENCY, 'USD');
});

test('fetchAccount: balance = purchased credits − usage, in USD', async () => {
  const conn = makeConnector();
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '20.25'); // 25 − 4.75
  assert.equal(acc.currency, 'USD');
});

test('fetchAccount: missing credit fields read as zero', async () => {
  const conn = makeConnector({ routes: { '/credits': { data: {} } } });
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '0');
});

test('management key: a plain inference key is rejected before any data call', async () => {
  const conn = makeConnector({ routes: { '/key': { data: { is_management_key: false } } } });
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    /Management API key is required/,
  );
  assert.equal(countCalls(conn, '/credits'), 0); // no data request on a bad key
});

test('management key: probed once, and a response without the flag is accepted', async () => {
  const conn = makeConnector({ routes: { '/key': { data: { label: 'legacy' } } } });
  await conn.fetchAccount(new AbortController().signal);
  await conn.fetchServices(new AbortController().signal);
  assert.equal(countCalls(conn, '/key'), 1); // cached after the first success
});

test('fetchServices: per-model aggregate, current month wins, catalog names, vendor', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const svcs = await makeConnector().fetchServices(new AbortController().signal);

  // Empty-slug row dropped; free model kept (it has requests).
  assert.deepEqual(
    svcs.map((s) => s.name),
    ['Claude Opus 4.5', 'GPT-5.2', 'llama-4-scout:free'], // sorted by window spend desc
  );

  const claude = svcs[0];
  assert.equal(claude.externalId, 'openrouter:model:anthropic/claude-opus-4.5');
  assert.equal(claude.type, 'llm');
  assert.equal(claude.period, 'monthly');
  assert.equal(claude.currency, 'USD');
  assert.equal(claude.nextBilling, null); // usage-based, nothing to bill on a date
  assert.equal(claude.cost.toString(), '2.75'); // June only: 2.5 + 0.25
  assert.equal(claude.meta.model, 'anthropic/claude-opus-4.5');
  assert.equal(claude.meta.vendor, 'anthropic');
  assert.equal(claude.meta.displayName, 'Claude Opus 4.5');
  assert.equal(claude.meta.providerName, 'Google Vertex'); // last upstream seen wins
  assert.equal(claude.meta.requests, 110); // 40 + 60 + 10
  assert.equal(claude.meta.usageThisMonth, '2.75000000');
  assert.equal(claude.meta.usageWindow, '4.00000000'); // incl. the May 31 row

  const gpt = svcs[1];
  assert.equal(gpt.cost.toString(), '0.75'); // no June spend → whole window
  assert.equal(gpt.meta.usageThisMonth, '0.00000000');
  assert.equal(gpt.meta.providerName, null); // never reported by /activity

  const free = svcs[2];
  assert.equal(free.cost.toString(), '0');
  assert.equal(free.meta.vendor, 'meta-llama');
  assert.equal(free.name, 'llama-4-scout:free'); // absent from the catalog → slug, vendor stripped
});

test('fetchServices: catalog names off → raw slugs and no /models request', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const conn = makeConnector({ creds: { token: 'mk', useCatalogNames: false } });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(countCalls(conn, '/models'), 0);
  assert.deepEqual(
    svcs.map((s) => s.name),
    ['claude-opus-4.5', 'gpt-5.2', 'llama-4-scout:free'], // vendor still stripped from the slug
  );
});

test('fetchServices: a failing /models modality falls back to slugs', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const conn = makeConnector({ routes: { '/models:text': new Error('502') } });
  const svcs = await conn.fetchServices(new AbortController().signal);
  // The embeddings catalog still loaded, but it holds none of these models → slugs.
  assert.deepEqual(
    svcs.map((s) => s.name),
    ['claude-opus-4.5', 'gpt-5.2', 'llama-4-scout:free'],
  );
});

test('fetchPayments: one charge per model-day, zero usage skipped', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  // 3 claude days + 1 gpt day; the free model and the empty-slug row produce nothing.
  assert.equal(pays.length, 4);
  assert.equal(
    pays.every((p) => p.type === 'charge' && p.currency === 'USD'),
    true,
  );

  const may31 = pays.find((p) => p.externalId === 'or:2026-05-31:anthropic/claude-opus-4.5');
  assert.equal(may31.amount.toString(), '1.25');
  assert.equal(may31.date.toISOString(), '2026-05-31T00:00:00.000Z'); // UTC midnight
  assert.equal(may31.description, 'Claude Opus 4.5');
  assert.equal(may31.serviceExternalId, 'openrouter:model:anthropic/claude-opus-4.5');

  // Usage-only ledger: OpenRouter's API has no top-up feed, so nothing is a topup.
  assert.equal(
    pays.some((p) => p.type === 'topup'),
    false,
  );
});

test('/activity and /models are fetched once and shared by services + payments', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const conn = makeConnector();
  await conn.fetchServices(new AbortController().signal);
  await conn.fetchPayments(new AbortController().signal);
  assert.equal(countCalls(conn, '/activity'), 1);
  assert.equal(countCalls(conn, '/models'), 2); // text + embeddings, once each
  assert.deepEqual(
    conn.calls.filter((c) => c.url === '/models').map((c) => c.modality),
    ['text', 'embeddings'],
  );
});

test('display names: vendor prefix stripped from catalog labels and slugs', () => {
  assert.equal(stripOpenRouterVendorPrefix('OpenAI: GPT-5.2'), 'GPT-5.2');
  assert.equal(stripOpenRouterVendorPrefix('openai/gpt-5.2'), 'gpt-5.2');
  // A colon inside the name is kept — only a leading vendor segment is cut.
  assert.equal(stripOpenRouterVendorPrefix('meta-llama/llama-4-scout:free'), 'llama-4-scout:free');
  assert.equal(stripOpenRouterVendorPrefix('Claude Opus 4.5'), 'Claude Opus 4.5');
  assert.equal(stripOpenRouterVendorPrefix('  spaced  '), 'spaced');
  assert.equal(stripOpenRouterVendorPrefix(''), '');
  // Nothing left after the separator → keep the original rather than return empty.
  assert.equal(stripOpenRouterVendorPrefix('openai/'), 'openai/');
});

test('vendor + external id derive from the model slug', () => {
  assert.equal(openRouterVendorFromModel('anthropic/claude-opus-4.5'), 'anthropic');
  assert.equal(openRouterVendorFromModel('Meta-Llama/Llama-4'), 'meta-llama'); // lowercased
  assert.equal(openRouterVendorFromModel('~openai/gpt-5.2'), 'openai'); // variant marker dropped
  assert.equal(openRouterVendorFromModel(''), null);
  assert.equal(openRouterModelExternalId('openai/gpt-5.2'), 'openrouter:model:openai/gpt-5.2');
});

test('formatOpenRouterModelName: catalog hit, miss, and catalog disabled', () => {
  const names = new Map([['openai/gpt-5.2', 'OpenAI: GPT-5.2']]);
  assert.equal(
    formatOpenRouterModelName('openai/gpt-5.2', names, { useCatalogNames: true }),
    'GPT-5.2',
  );
  assert.equal(
    formatOpenRouterModelName('openai/gpt-5.2', names, { useCatalogNames: false }),
    'gpt-5.2',
  );
  // Missing (or blank) catalog entry → the slug, still vendor-stripped.
  assert.equal(
    formatOpenRouterModelName('x-ai/grok-5', names, { useCatalogNames: true }),
    'grok-5',
  );
  assert.equal(
    formatOpenRouterModelName('x-ai/grok-5', new Map([['x-ai/grok-5', '  ']]), {
      useCatalogNames: true,
    }),
    'grok-5',
  );
});

test('credentials: JSON { token, useCatalogNames } and legacy bare key both parse', () => {
  assert.deepEqual(parseOpenRouterCredentials('{"token":"mk","useCatalogNames":false}'), {
    token: 'mk',
    useCatalogNames: false,
  });
  // Absent flag defaults to on.
  assert.deepEqual(parseOpenRouterCredentials('{"token":"mk"}'), {
    token: 'mk',
    useCatalogNames: true,
  });
  // Providers saved before the JSON shape hold the bare management key — no migration.
  assert.deepEqual(parseOpenRouterCredentials('sk-or-v1-abc'), {
    token: 'sk-or-v1-abc',
    useCatalogNames: true,
  });
  // An all-digit key parses as a JSON number, not an object — must stay a token.
  assert.deepEqual(parseOpenRouterCredentials('12345'), { token: '12345', useCatalogNames: true });
});
