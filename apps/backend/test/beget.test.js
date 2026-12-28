// Unit tests for the Beget VPS mapper — the per-IP surcharge on top of the tariff.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mapBegetVps,
  begetIpCount,
  BEGET_IP_MONTHLY_RUB,
} = require('../dist/connectors/beget/beget.mapper.js');

const REGIONS = new Map([['ru1', 'RU']]);
// Live-verified shape: additional_ip_address includes the primary; a 330 ₽ tariff is charged 480 ₽.
const vps = (over) => ({
  id: 'u1',
  display_name: 'VM',
  region: 'ru1',
  ip_address: '1.2.3.4',
  additional_ip_address: ['1.2.3.4'],
  configuration: { name: 'Plus', price_month: 330 },
  ...over,
});

test('BEGET_IP_MONTHLY_RUB is the documented flat per-IP rate', () => {
  assert.equal(BEGET_IP_MONTHLY_RUB, 150);
});

test('mapBegetVps adds the per-IP surcharge to the tariff (330 + 1×150 = 480)', () => {
  const s = mapBegetVps(vps(), REGIONS);
  assert.equal(s.cost.toString(), '480');
  assert.equal(s.meta.ipCount, 1);
  assert.equal(s.currency, 'RUB');
});

test('mapBegetVps counts distinct IPs — primary plus an extra (330 + 2×150 = 630)', () => {
  const s = mapBegetVps(vps({ additional_ip_address: ['1.2.3.4', '5.6.7.8'] }), REGIONS);
  assert.equal(s.cost.toString(), '630');
  assert.equal(s.meta.ipCount, 2);
});

test('mapBegetVps adds nothing when the VPS has no IP at all', () => {
  const s = mapBegetVps(vps({ ip_address: undefined, additional_ip_address: [] }), REGIONS);
  assert.equal(s.cost.toString(), '330'); // tariff only
  assert.equal(s.meta.ipCount, 0);
});

test('mapBegetVps leaves cost unset when the tariff price is absent', () => {
  const s = mapBegetVps(vps({ configuration: { name: 'Custom' } }), REGIONS);
  assert.equal(s.cost, undefined);
});

test('begetIpCount dedups the primary from additional_ip_address', () => {
  assert.equal(begetIpCount({ ip_address: '1.2.3.4', additional_ip_address: ['1.2.3.4'] }), 1);
  assert.equal(begetIpCount({ ip_address: '1.2.3.4', additional_ip_address: ['5.6.7.8'] }), 2);
  assert.equal(begetIpCount({ additional_ip_address: [] }), 0);
});
