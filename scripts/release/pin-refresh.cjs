#!/usr/bin/env node
'use strict';
// pin-refresh — re-derive a checksummed pin's sha256s for its (new) version, from the publisher's own checksums.
//
//   node scripts/release/pin-refresh.cjs node      [version]   deps/clode/node-pin.json      from nodejs.org SHASUMS256.txt
//   node scripts/release/pin-refresh.cjs rcodesign [version]   deps/clode/rcodesign-pin.json from each asset's .sha256 sidecar
//   node scripts/release/pin-refresh.cjs cosmocc   [version]   scripts/build/cosmocc-pin.cjs       by hashing the release zip
//
// With no version, the pin's own (a Renovate PR has already moved it). WHY: Renovate moves a pin's version and cannot
// move its checksums, so every engine-ingredient PR it opens is red at the fetch-verify step, whose refusal names the
// command here. The PR never automerges (.github/renovate.json); a human runs this on its branch and pushes.
//
// fetch and crypto.subtle only, so it runs under node or a tjs-backed clode alike. `get` is injectable (tests).
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const NODE_PIN = path.join(REPO, 'deps/clode/node-pin.json');
const RCODESIGN_PIN = path.join(REPO, 'deps/clode/rcodesign-pin.json');
const COSMOCC_PIN = path.join(REPO, 'scripts/build/cosmocc-pin.cjs');

async function httpGet(url, as = 'text') {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`pin-refresh: GET ${url}: HTTP ${r.status}`);
  return as === 'bytes' ? new Uint8Array(await r.arrayBuffer()) : r.text();
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
const writeJson = (file, obj) => fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);

// node-pin.json: every platform key it already carries, from the version's SHASUMS256.txt.
async function refreshNode({ version, pinFile = NODE_PIN, get = httpGet } = {}) {
  const { nodeAssetFilename } = require('../../libexec/clode-node.cjs');
  const pin = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
  const v = (version || pin.version).replace(/^v/, '');
  const sums = new Map((await get(`https://nodejs.org/dist/v${v}/SHASUMS256.txt`)).trim().split('\n')
    .map((l) => l.trim().split(/\s+/)).map(([h, f]) => [f, h]));
  const sha = {};
  for (const key of Object.keys(pin.sha256)) {
    const [platform, arch] = key.split('-');
    const f = nodeAssetFilename(v, platform, arch);
    if (!sums.has(f)) throw new Error(`pin-refresh: node v${v}'s SHASUMS256.txt lists no ${f} (for ${key})`);
    sha[key] = sums.get(f);
  }
  writeJson(pinFile, { ...pin, version: v, sha256: sha });
  return { version: v, sha256: sha };
}

// rcodesign-pin.json: the version in releaseBase and every asset name moves with it; each sha from <asset>.sha256.
async function refreshRcodesign({ version, pinFile = RCODESIGN_PIN, get = httpGet } = {}) {
  const pin = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
  const old = pin.version;
  const v = version || old;
  const swap = (s) => s.split(old).join(v);
  const out = { ...pin, version: v, releaseBase: swap(pin.releaseBase), asset: {}, sha256: {} };
  for (const [key, name] of Object.entries(pin.asset)) {
    out.asset[key] = swap(name);
    const sidecar = (await get(`${out.releaseBase}${out.asset[key]}.sha256`)).trim().split(/\s+/)[0];
    if (!/^[0-9a-f]{64}$/.test(sidecar)) throw new Error(`pin-refresh: ${out.asset[key]}.sha256 holds no sha256: ${JSON.stringify(sidecar.slice(0, 80))}`);
    out.sha256[key] = sidecar;
  }
  writeJson(pinFile, out);
  return { version: v, sha256: out.sha256 };
}

// cosmocc-pin.cjs: no published checksum file to read, so the release zip is fetched and hashed.
async function refreshCosmocc({ version, pinFile = COSMOCC_PIN, get = httpGet } = {}) {
  let src = fs.readFileSync(pinFile, 'utf8');
  const cur = /const COSMOCC_VERSION = '([^']+)';/.exec(src);
  if (!cur) throw new Error(`pin-refresh: ${pinFile} has no COSMOCC_VERSION line`);
  const v = version || cur[1];
  const sha = await sha256(await get(`https://github.com/jart/cosmopolitan/releases/download/${v}/cosmocc-${v}.zip`, 'bytes'));
  src = src.replace(cur[0], `const COSMOCC_VERSION = '${v}';`)
    .replace(/const COSMOCC_SHA256 = '[0-9a-f]{64}';/, `const COSMOCC_SHA256 = '${sha}';`);
  fs.writeFileSync(pinFile, src);
  return { version: v, sha256: sha };
}

const REFRESH = { node: refreshNode, rcodesign: refreshRcodesign, cosmocc: refreshCosmocc };

if (require.main === module) {
  const [which, version] = process.argv.slice(2);
  if (!REFRESH[which]) {
    console.error(`usage: pin-refresh.cjs ${Object.keys(REFRESH).join('|')} [version]`);
    process.exitCode = 2;
  } else {
    REFRESH[which]({ version }).then((r) => console.log(`${which} ${r.version}: ${JSON.stringify(r.sha256)}`),
      (e) => { console.error(e.message); process.exitCode = 1; });
  }
}

module.exports = { refreshNode, refreshRcodesign, refreshCosmocc, REFRESH };
