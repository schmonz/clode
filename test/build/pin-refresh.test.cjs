'use strict';
// scripts/release/pin-refresh.cjs: a pin's checksums follow its version, read from the publisher's own checksums (or, for
// cosmocc, by hashing the zip). Offline: `get` stands in for the network. Measured online 2026-12-14: refreshing
// node-pin.json and rcodesign-pin.json at their own versions reproduced both files byte for byte.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { refreshNode, refreshRcodesign, refreshCosmocc } = require('../../scripts/release/pin-refresh.cjs');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-refresh-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const H = (c) => c.repeat(64);

test('node: every platform key the pin carries, from the new version\'s SHASUMS256.txt, nodejs.org\'s file names', async (t) => {
  const f = path.join(tmp(t), 'node-pin.json');
  fs.writeFileSync(f, JSON.stringify({ _comment: 'kept', version: '24.1.0', sha256: { 'darwin-arm64': H('0'), 'win32-x64': H('0') } }));
  const asked = [];
  const get = async (url) => { asked.push(url); return `${H('a')}  node-v26.2.0-darwin-arm64.tar.gz\n${H('b')}  node-v26.2.0-win-x64.zip\n${H('c')}  node-v26.2.0-linux-x64.tar.gz\n`; };
  await refreshNode({ version: '26.2.0', pinFile: f, get });
  assert.deepStrictEqual(asked, ['https://nodejs.org/dist/v26.2.0/SHASUMS256.txt']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')),
    { _comment: 'kept', version: '26.2.0', sha256: { 'darwin-arm64': H('a'), 'win32-x64': H('b') } });
  // a platform the new release does not ship is a refusal, not a silently dropped key
  fs.writeFileSync(f, JSON.stringify({ version: '24.1.0', sha256: { 'linux-arm64': H('0') } }));
  await assert.rejects(refreshNode({ version: '26.2.0', pinFile: f, get }), /lists no node-v26\.2\.0-linux-arm64\.tar\.gz/);
});

test('rcodesign: the version moves in releaseBase and every asset name, each sha from its .sha256 sidecar', async (t) => {
  const f = path.join(tmp(t), 'rcodesign-pin.json');
  fs.writeFileSync(f, JSON.stringify({ version: '0.29.0', releaseBase: 'https://x/apple-codesign%2F0.29.0/',
    sha256: { 'linux-x64': H('0') }, asset: { 'linux-x64': 'apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz' } }));
  const get = async (url) => {
    assert.strictEqual(url, 'https://x/apple-codesign%2F0.30.0/apple-codesign-0.30.0-x86_64-unknown-linux-musl.tar.gz.sha256');
    return `${H('d')}  apple-codesign-0.30.0-x86_64-unknown-linux-musl.tar.gz\n`;
  };
  await refreshRcodesign({ version: '0.30.0', pinFile: f, get });
  const pin = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(pin.releaseBase, 'https://x/apple-codesign%2F0.30.0/');
  assert.deepStrictEqual(pin.sha256, { 'linux-x64': H('d') });
  await assert.rejects(refreshRcodesign({ version: '0.31.0', pinFile: f, get: async () => 'Not Found' }), /holds no sha256/);
});

test('cosmocc: the zip is hashed, and only the version and sha lines of the module change', async (t) => {
  const f = path.join(tmp(t), 'cosmocc-pin.cjs');
  const src = fs.readFileSync(path.join(__dirname, '../..', 'scripts', 'build', 'cosmocc-pin.cjs'), 'utf8');
  fs.writeFileSync(f, src);
  const bytes = new TextEncoder().encode('a cosmocc zip');
  const want = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  await refreshCosmocc({ version: '9.9.9', pinFile: f, get: async (url, as) => {
    assert.strictEqual(url, 'https://github.com/jart/cosmopolitan/releases/download/9.9.9/cosmocc-9.9.9.zip');
    assert.strictEqual(as, 'bytes');
    return bytes;
  } });
  const after = fs.readFileSync(f, 'utf8');
  assert.match(after, /const COSMOCC_VERSION = '9\.9\.9';/);
  assert.ok(after.includes(`const COSMOCC_SHA256 = '${want}';`));
  const changed = after.split('\n').filter((l, i) => l !== src.split('\n')[i]);
  assert.strictEqual(changed.length, 2, changed.join('\n'));
});
