// MCP layer: the operation catalog built from the OpenAPI document, read-only token scope in the
// guard and call_operation's request building / result shaping (HTTP stubbed out).
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Reflector } = require('@nestjs/core');
const { McpCatalog, inlineRefs } = require('../dist/mcp/mcp.catalog.js');
const { MCP_OPERATIONS } = require('../dist/mcp/mcp.operations.js');
const { McpService } = require('../dist/mcp/mcp.service.js');
const { McpController } = require('../dist/mcp/mcp.controller.js');
const { AuthGuard } = require('../dist/auth/auth.guard.js');
const { ServicesController } = require('../dist/services/services.controller.js');

// A document with every listed operation; services.list and services.update get real detail.
function fixtureDoc() {
  const paths = {};
  for (const op of MCP_OPERATIONS) {
    paths[`/api${op.path}`] ??= {};
    const p = paths[`/api${op.path}`];
    p[op.method.toLowerCase()] = {
      summary: `summary of ${op.name}`,
      parameters: op.path.includes('{uuid}')
        ? [{ name: 'uuid', in: 'path', required: true, schema: { type: 'string' } }]
        : [],
      responses: { 200: { description: 'ok' } },
    };
  }
  paths['/api/services'].get.parameters = [
    {
      name: 'isActive',
      in: 'query',
      required: false,
      schema: { type: 'string', enum: ['true', 'false'] },
    },
  ];
  paths['/api/services'].get.responses = {
    200: {
      content: {
        'application/json': {
          schema: { type: 'array', items: { $ref: '#/components/schemas/ServiceDto' } },
        },
      },
    },
  };
  paths['/api/services/{uuid}'].patch.requestBody = {
    content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateServiceDto' } } },
  };
  return {
    paths,
    components: {
      schemas: {
        ServiceDto: {
          type: 'object',
          properties: {
            uuid: { type: 'string' },
            project: { $ref: '#/components/schemas/ProjectDto' },
          },
        },
        // Self-reference: must not recurse forever.
        ProjectDto: {
          type: 'object',
          properties: { parent: { $ref: '#/components/schemas/ProjectDto' } },
        },
        UpdateServiceDto: { type: 'object', properties: { cost: { type: 'string' } } },
      },
    },
  };
}

function loadedCatalog() {
  const c = new McpCatalog();
  c.load(fixtureDoc());
  return c;
}

test('catalog resolves every listed operation with params and inlined schemas', () => {
  const c = loadedCatalog();
  assert.equal(c.list('full').length, MCP_OPERATIONS.length);

  const list = c.get('services.list');
  assert.equal(list.summary, 'summary of services.list');
  assert.deepEqual(list.queryParams, ['isActive']);
  assert.deepEqual(list.query.properties.isActive.enum, ['true', 'false']);
  assert.deepEqual(list.query.required, []);
  assert.equal(list.response.items.properties.uuid.type, 'string');

  const update = c.get('services.update');
  assert.deepEqual(update.pathParams, ['uuid']);
  assert.equal(update.body.properties.cost.type, 'string');
});

test('inlineRefs stops at self-references instead of looping', () => {
  const doc = fixtureDoc();
  const out = inlineRefs({ $ref: '#/components/schemas/ProjectDto' }, doc.components.schemas, []);
  assert.equal(out.properties.parent.description, 'ProjectDto (nested, omitted)');
});

test('a listed operation missing from the document fails loudly at startup', () => {
  const doc = fixtureDoc();
  delete doc.paths['/api/services'].get;
  assert.throws(() => new McpCatalog().load(doc), /services\.list/);
});

test('read-only tokens only see read operations', () => {
  const c = loadedCatalog();
  const read = c.list('read');
  assert.ok(read.length > 0);
  assert.ok(read.every((op) => op.access === 'read'));
  assert.equal(c.allows(c.get('services.delete'), 'read'), false);
  assert.equal(c.allows(c.get('services.delete'), 'full'), true);
});

test('cascading deletes and secret-handling routes are not exposed', () => {
  const names = new Set(MCP_OPERATIONS.map((o) => o.name));
  for (const hidden of [
    'providers.delete',
    'accounts.delete',
    'providers.merge',
    'settings.update',
  ]) {
    assert.equal(names.has(hidden), false, hidden);
  }
  const paths = MCP_OPERATIONS.map((o) => o.path);
  for (const p of paths) assert.doesNotMatch(p, /tokens|auth|reveal|netcup|yandex|favicon/);
});

// --- guard ---------------------------------------------------------------------------------------

function ctx(handler, cls, req) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => req }),
  };
}
const readGuard = new AuthGuard(
  { verifyApiToken: async () => ({ name: 'agent', scope: 'read' }), verify: async () => null },
  new Reflector(),
);
const bearer = (method) => ({ method, headers: { authorization: 'Bearer ib_x' }, cookies: {} });

test('a read-only token can GET but not write', async () => {
  const proto = ServicesController.prototype;
  const req = bearer('GET');
  assert.equal(await readGuard.canActivate(ctx(proto.list, ServicesController, req)), true);
  assert.equal(req.tokenScope, 'read');
  await assert.rejects(
    () => readGuard.canActivate(ctx(proto.create, ServicesController, bearer('POST'))),
    (e) => e.getStatus() === 403 && /Read-only/.test(e.message),
  );
});

test('a read-only token may POST to the MCP endpoint', async () => {
  const handler = McpController.prototype.handle;
  assert.equal(await readGuard.canActivate(ctx(handler, McpController, bearer('POST'))), true);
});

// --- call_operation ------------------------------------------------------------------------------

function service(respond) {
  const config = { port: 1, buildInfo: { version: 'test' } };
  const s = new McpService(loadedCatalog(), config);
  const calls = [];
  s.http = {
    request: async (req) => {
      calls.push(req);
      return respond(req);
    },
  };
  s.logger = { log() {}, warn() {} };
  return { s, calls };
}
const full = { tokenName: 't', scope: 'full', authorization: 'Bearer ib_full' };
const read = { tokenName: 't', scope: 'read', authorization: 'Bearer ib_read' };

test('call builds the URL, forwards the token and returns the JSON', async () => {
  const { s, calls } = service(() => ({ status: 200, data: { ok: 1 } }));
  const r = await s.call(full, {
    operation: 'services.update',
    path: { uuid: 'a/b' },
    body: { cost: '1' },
  });
  assert.equal(r.isError, undefined);
  assert.equal(r.content[0].text, '{"ok":1}');
  assert.equal(calls[0].url, '/services/a%2Fb');
  assert.equal(calls[0].method, 'PATCH');
  assert.deepEqual(calls[0].data, { cost: '1' });
  assert.equal(calls[0].headers.authorization, 'Bearer ib_full');
});

test('204 becomes {ok:true}; errors carry status and the API error', async () => {
  let { s } = service(() => ({ status: 204, data: '' }));
  assert.equal(
    (await s.call(full, { operation: 'services.delete', path: { uuid: 'x' } })).content[0].text,
    '{"ok":true}',
  );

  ({ s } = service(() => ({
    status: 400,
    data: { error: { code: 'bad_request', message: 'Validation failed: cost: Required' } },
  })));
  const r = await s.call(full, { operation: 'services.create', body: {} });
  assert.equal(r.isError, true);
  assert.deepEqual(JSON.parse(r.content[0].text), {
    status: 400,
    error: { code: 'bad_request', message: 'Validation failed: cost: Required' },
  });
});

test('unknown operations, missing path params and read-only writes never hit HTTP', async () => {
  const { s, calls } = service(() => ({ status: 200, data: {} }));
  assert.match(
    (await s.call(full, { operation: 'providers.delete' })).content[0].text,
    /Unknown operation/,
  );
  assert.match(
    (await s.call(full, { operation: 'services.update', body: {} })).content[0].text,
    /Missing path parameters: uuid/,
  );
  assert.match(
    (await s.call(read, { operation: 'services.create', body: {} })).content[0].text,
    /read-only/,
  );
  assert.equal(calls.length, 0);
});

test('huge results are truncated with a hint', async () => {
  const { s } = service(() => ({ status: 200, data: 'x'.repeat(60_000) }));
  const text = (await s.call(full, { operation: 'services.list' })).content[0].text;
  assert.ok(text.length < 51_000);
  assert.match(text, /truncated .* filters or pagination/);
});
