'use strict';
// Check the builder that will ship, including cache-hit guest builds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readTrailerIndex } = require('../../test/lib/quaude-archive.cjs');
const { BLINK_BUNDLE_FILES } = require('../../libexec/clode-launch.cjs');
const [asset, kit] = process.argv.slice(2);
const { member, names } = readTrailerIndex(asset);
assert.deepEqual(names.filter(s => s.startsWith('blink/')).sort(),
  BLINK_BUNDLE_FILES.map(file => 'blink/' + file).sort());
for (const file of BLINK_BUNDLE_FILES) {
  const expected = fs.readFileSync(path.join(kit, file));
  assert.ok(expected.length && member('blink/' + file).data.equals(expected), file);
}
console.log('Blink, musl loader and both licenses match the native build');
