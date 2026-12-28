// Regression test: zod v4's z.uuid() rejects the fixed DEFAULT_PROJECT_UUID because it doesn't
// carry RFC 9562 version/variant bits; uuidSchema uses z.guid() to accept any 8-4-4-4-12 hex id.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DEFAULT_PROJECT_UUID, updateServiceSchema, uuidSchema } = require('@infra/shared');

test('uuidSchema accepts DEFAULT_PROJECT_UUID and random v4 UUIDs, rejects invalid strings', () => {
  assert.equal(uuidSchema.safeParse(DEFAULT_PROJECT_UUID).success, true);
  assert.equal(uuidSchema.safeParse(crypto.randomUUID()).success, true);
  assert.equal(uuidSchema.safeParse('not-a-uuid').success, false);
  assert.equal(uuidSchema.safeParse('').success, false);
});

test('updateServiceSchema accepts DEFAULT_PROJECT_UUID with weekly period', () => {
  const res = updateServiceSchema.safeParse({
    projectUuid: DEFAULT_PROJECT_UUID,
    period: 'weekly',
  });
  assert.equal(res.success, true);
});
