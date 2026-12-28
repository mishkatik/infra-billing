// Unit tests for the Yandex Cloud connector mapping, shaped after live API responses: a CDN resource
// from cdn.api.cloud.yandex.net/cdn/v1/resources, an Object Storage bucket from
// storage.api.cloud.yandex.net/storage/v1/buckets, and the Billing Usage reports, whose day and
// month buckets start at 00:00 MSK (21:00 UTC of the previous day).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  aggregateUsageByDay,
  mapYandexBucket,
  mapYandexCdnResource,
  monthlyCostByResource,
} = require('../dist/connectors/yandex/yandex.mapper.js');

const CDN_RESOURCE = {
  id: 'bc8example0000000001',
  folderId: 'b1gexample0000000001',
  cname: 'edge.example.dev',
  createdAt: '2026-10-30T07:00:00.000000Z',
  active: true,
  originGroupId: '1000000000000000001',
  originGroupName: 'common-example-dev',
  originProtocol: 'HTTPS',
  sslCertificate: { type: 'CM', status: 'READY', data: { cm: { id: 'fpqexample0000000001' } } },
  providerType: 'ourcdn',
  providerCname: '0000000000000001.topology.gslb.yccdn.ru',
};

test('mapYandexCdnResource maps a CDN resource to a cdn service named by its cname', () => {
  const s = mapYandexCdnResource(CDN_RESOURCE);
  assert.equal(s.externalId, 'bc8example0000000001');
  assert.equal(s.name, 'edge.example.dev');
  assert.equal(s.type, 'cdn');
  assert.equal(s.period, 'monthly');
  assert.equal(s.countryCode, undefined);
  assert.deepEqual(s.meta, {
    folderId: 'b1gexample0000000001',
    active: true,
    providerType: 'ourcdn',
    originGroupName: 'common-example-dev',
    originProtocol: 'HTTPS',
    secondaryHostnames: undefined,
  });
});

test('mapYandexCdnResource falls back to the id when cname is missing', () => {
  const s = mapYandexCdnResource({ id: 'bc8abc', folderId: 'b1g' });
  assert.equal(s.name, 'cdn-bc8abc');
});

test('aggregateUsageByDay dates each charge by its Moscow day and keeps the legacy key', () => {
  const ts = (iso) => ({ seconds: String(Date.parse(iso) / 1000) });
  const charges = aggregateUsageByDay(
    [
      { expense: { value: '0' }, timestamp: ts('2026-10-30T21:00:00Z') }, // grant-covered, skipped
      { expense: { value: '100.12345678' }, timestamp: ts('2026-10-31T21:00:00Z') }, // 1 Nov MSK
      { expense: { value: '12.5' }, timestamp: ts('2026-11-01T21:00:00Z') }, // 2 Nov MSK
    ],
    'RUB',
  );
  assert.equal(charges.length, 2);
  assert.equal(charges[0].externalId, 'yc:day:2026-10-31');
  assert.equal(charges[0].date.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(charges[0].amount.toFixed(2), '100.12');
  assert.equal(charges[0].type, 'charge');
  assert.equal(charges[1].externalId, 'yc:day:2026-11-01');
  assert.equal(charges[1].date.toISOString(), '2026-11-02T00:00:00.000Z');
});

const BUCKET = {
  name: 'assets.example.dev',
  folderId: 'b1gexample0000000001',
  anonymousAccessFlags: { read: true, list: true, configRead: false },
  defaultStorageClass: 'STANDARD',
  versioning: 'VERSIONING_DISABLED',
  maxSize: '5368709120',
  acl: {},
  createdAt: '2026-11-02T12:00:00.000000Z',
  resourceId: 'e3eexample0000000001',
  disabledStatickeyAuth: false,
};

test('mapYandexBucket maps a bucket to a storage service keyed by its name', () => {
  const s = mapYandexBucket(BUCKET);
  assert.equal(s.externalId, 'assets.example.dev'); // billing reports the bucket under its name
  assert.equal(s.name, 'assets.example.dev');
  assert.equal(s.type, 'storage');
  assert.equal(s.period, 'monthly');
  assert.equal(s.countryCode, 'RU');
  assert.deepEqual(s.meta, {
    folderId: 'b1gexample0000000001',
    storageClass: 'STANDARD',
    versioning: 'VERSIONING_DISABLED',
    maxSizeGib: 5,
    publicRead: true,
  });
});

test('mapYandexBucket leaves an unlimited bucket without a size cap', () => {
  assert.equal(mapYandexBucket({ ...BUCKET, maxSize: '0' }).meta.maxSizeGib, undefined);
});

test('monthlyCostByResource prefers last month and projects the current one otherwise', () => {
  const ts = (iso) => ({ seconds: String(Date.parse(iso) / 1000) });
  const OCT = ts('2026-09-30T21:00:00Z'); // 1 Oct 00:00 MSK
  const NOV = ts('2026-10-31T21:00:00Z'); // 1 Nov 00:00 MSK
  const point = (timestamp, value) => ({ timestamp, expense: { value } });
  const costs = monthlyCostByResource(
    [
      // October fully covered by a grant, November billed: projected from November so far.
      { resource: { id: 'bc8cdn' }, periodic: [point(OCT, '0'), point(NOV, '600')] },
      // Created this month: no October point at all.
      { resource: { id: 'assets.example.dev' }, periodic: [point(NOV, '0.00023')] },
      // Billed last month: last month wins regardless of this month.
      { resource: { id: 'fhm-vm' }, periodic: [point(OCT, '300'), point(NOV, '50')] },
      // One resource reported under two service instance types is summed.
      { resource: { id: 'fhm-vm' }, periodic: [point(OCT, '12.5')] },
      { resource: { id: '' }, periodic: [point(NOV, '1')] },
    ],
    new Date('2026-10-31T21:00:00Z'), // 1 Nov MSK
    new Date('2026-11-30T21:00:00Z'), // 1 Dec MSK
    new Date('2026-11-06T21:00:00Z'), // 6 days into November
  );
  assert.equal(costs.size, 3);
  assert.equal(costs.get('bc8cdn').toFixed(2), '3000.00'); // 600 / 6 days × 30 days
  assert.equal(costs.get('assets.example.dev').toFixed(2), '0.00');
  assert.equal(costs.get('fhm-vm').toFixed(2), '312.50');
});

test('monthlyCostByResource floors elapsed time at a day on the 1st', () => {
  const costs = monthlyCostByResource(
    [
      {
        resource: { id: 'bc8cdn' },
        periodic: [{ timestamp: { seconds: '1793480400' }, expense: { value: '10' } }],
      },
    ],
    new Date('2026-10-31T21:00:00Z'),
    new Date('2026-11-30T21:00:00Z'),
    new Date('2026-10-31T22:00:00Z'), // an hour into November
  );
  assert.equal(costs.get('bc8cdn').toFixed(2), '300.00'); // 10 per day floor × 30 days
});
