// Favicon candidate ordering and the PNG width gate. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildFaviconCandidates,
  pngWidth,
  stripForeignObjects,
} = require('../dist/favicons/favicon.util.js');

const S2 = 'https://www.google.com/s2/favicons?sz=64&domain_url=';

test('direct link first, then s2 for login and link hosts with root fallbacks', () => {
  const out = buildFaviconCandidates({
    faviconLink: 'https://my.akenai.host/manimg/dragon/local_5f01/favicon.svg',
    loginUrl: 'https://akenai.host',
  });
  assert.deepEqual(out, [
    { url: 'https://my.akenai.host/manimg/dragon/local_5f01/favicon.svg', service: false },
    { url: `${S2}https://akenai.host`, service: true },
    { url: `${S2}https://my.akenai.host`, service: true },
  ]);
});

test('bare-domain faviconLink goes through s2 with the root fallback', () => {
  assert.deepEqual(buildFaviconCandidates({ faviconLink: 'my.example.com', loginUrl: null }), [
    { url: `${S2}https://my.example.com`, service: true },
    { url: `${S2}https://example.com`, service: true },
  ]);
});

test('loginUrl only: s2 for the host, then one label up', () => {
  assert.deepEqual(
    buildFaviconCandidates({ faviconLink: null, loginUrl: 'https://console.yandex.cloud/x' }),
    [
      { url: `${S2}https://console.yandex.cloud`, service: true },
      { url: `${S2}https://yandex.cloud`, service: true },
    ],
  );
});

test('two-label host has no root fallback; duplicates collapse', () => {
  assert.deepEqual(
    buildFaviconCandidates({ faviconLink: 'https://aeza.net', loginUrl: 'https://aeza.net/login' }),
    [{ url: `${S2}https://aeza.net`, service: true }],
  );
});

test('garbage and non-http schemes yield nothing', () => {
  assert.deepEqual(buildFaviconCandidates({ faviconLink: null, loginUrl: null }), []);
  assert.deepEqual(buildFaviconCandidates({ faviconLink: 'ftp://x.y/icon.png', loginUrl: '' }), []);
  assert.deepEqual(
    buildFaviconCandidates({ faviconLink: '   ', loginUrl: 'not a url at all' }),
    [],
  );
});

function png(width) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(width, 20);
  return buf;
}

test('pngWidth reads IHDR and rejects non-PNG bytes', () => {
  assert.equal(pngWidth(png(16)), 16);
  assert.equal(pngWidth(png(64)), 64);
  assert.equal(pngWidth(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(pngWidth(png(64).subarray(0, 20)), null);
});

test('stripForeignObjects removes foreignObject subtrees and nothing else', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject x="0" width="10"><div xmlns="http://www.w3.org/1999/xhtml">bg</div></foreignObject><path d="M0 0h1"/><foreignObject/></svg>';
  assert.equal(
    stripForeignObjects(svg),
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>',
  );
  assert.equal(stripForeignObjects('<svg><path d="M0 0"/></svg>'), '<svg><path d="M0 0"/></svg>');
});
