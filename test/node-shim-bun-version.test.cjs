'use strict';
// Bun.version, Bun.revision and process.versions.bun answer what native answers: the Bun the provider was built with,
// read out of the binary at carve time (extract-claude-js.cjs providerBunOf, handed over by preludeFor). They were
// hand-written (1.4.0, a revision of zeros) while native said 1.4.6 (1ed812db0), and a minimised provider (what every
// CI leg builds from) carried no banner to read. Native here is the preload oracle, asked inside its own Bun.
require('./suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const ex = require('../libexec/extract-claude-js.cjs');

test('native Bun reports the Bun the extractor reads out of the pinned provider', (t) => {
  const { resolveNativeOracle, runInNative } = require('../scripts/lib/native-oracle.cjs');
  const bin = resolveNativeOracle();
  if (!bin) { t.skip('no native claude (CLODE_NATIVE_ORACLE / CLODE_NATIVE_CLAUDE / the pinned CLODE_PROVIDER_BIN)'); return; }
  const native = runInNative(bin, 'return { version: Bun.version, revision: Bun.revision };');
  assert.deepStrictEqual(ex.providerBunOf(bin), native, `${bin}: the banner and revision the extractor reads`);
  const prov = process.env.CLODE_PROVIDER_BIN;
  if (prov && fs.existsSync(prov)) {
    // the provider the build carves (CI: a minimised one), which must say the same as the native of its pin
    assert.deepStrictEqual(ex.providerBunOf(prov), native, `${prov}: what a carve of it hands bun-shim`);
  }
});
