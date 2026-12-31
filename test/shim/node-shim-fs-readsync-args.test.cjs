'use strict';
// fs.readSync judges its arguments in node 24's order (lib/fs.js readSync; internal/fs/utils.js
// validateOffsetLengthRead, validatePosition) before it reads the descriptor: a length past the buffer is
// ERR_OUT_OF_RANGE naming what fits, on a good descriptor or a bad one, an empty buffer is ERR_INVALID_ARG_VALUE, a
// position of the wrong type ERR_INVALID_ARG_TYPE. The shim read first and answered "invalid array length" or EBADF
// (DIFF-READSYNC-RANGE: Windows CI 48241385343 judged it where no Windows pair tolerated it). Every row runs the same
// fixture under host node and under tjs.
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skipUnlessTjs, engineSpawn, LOADER, runFixture } = require('../lib/node-shim-helper.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-readsync-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'fx.cjs');
fs.writeFileSync(FX, `
const fs = require('node:fs');
fs.writeFileSync('f', 'abcdefghijklmnop');
const fd = fs.openSync('f', 'r');
const B = () => Buffer.alloc(8);
const out = {};
const t = (k, f) => { try { const r = f(); out[k] = { ok: r }; } catch (e) { out[k] = { name: e.name, code: e.code, message: e.message }; } };
t('fits', () => fs.readSync(fd, B(), 0, 8, 0));
t('lengthPast', () => fs.readSync(fd, B(), 0, 150, 0));
t('lengthPastBadFd', () => fs.readSync(9999, B(), 0, 150, 0));
t('offsetPast', () => fs.readSync(fd, B(), 6, 4, 0));
t('offsetNegative', () => fs.readSync(fd, B(), -1, 4, 0));
t('offsetFraction', () => fs.readSync(fd, B(), 1.5, 4, 0));
t('offsetString', () => fs.readSync(fd, B(), '1', 4, 0));
t('lengthNegative', () => fs.readSync(fd, B(), 0, -3, 0));
t('lengthZeroBadFd', () => fs.readSync(9999, B(), 0, 0, 0));
t('emptyBuffer', () => fs.readSync(fd, Buffer.alloc(0), 0, 4, 0));
t('positionNegative', () => fs.readSync(fd, B(), 0, 4, -2));
t('positionString', () => fs.readSync(fd, B(), 0, 4, '3'));
t('positionBig', () => fs.readSync(fd, B(), 0, 4, 2n));
t('positionBigPast', () => fs.readSync(fd, B(), 0, 4, 2n ** 63n));
t('optionsLengthPast', () => fs.readSync(fd, B(), { length: 20 }));
t('optionsNumber', () => fs.readSync(fd, B(), 5));
t('optionsNull', () => fs.readSync(fd, B(), null));
t('notABuffer', () => fs.readSync(fd, 'nope', 0, 4, 0));
console.log('@@RS@@' + JSON.stringify(out));
`);

test('fs.readSync judges offset, length, position and buffer as host node does, before the read', (t) => {
  if (skipUnlessTjs(t)) return;
  const want = runFixture(root, '@@RS@@', process.execPath, [FX]);
  // the fixture measures what it says: node refuses a length past the buffer on a bad descriptor too
  assert.strictEqual(want.lengthPastBadFd.code, 'ERR_OUT_OF_RANGE');
  assert.strictEqual(want.fits.ok, 8);
  const [cmd, argv] = engineSpawn(['run', LOADER, FX]);
  assert.deepStrictEqual(runFixture(root, '@@RS@@', cmd, argv), want);
});
