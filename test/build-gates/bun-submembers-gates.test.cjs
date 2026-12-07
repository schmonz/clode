'use strict';
// bun-submembers-accounted: every `Bun.<member>.<sub>` the pinned carve reads, where the bun-shim provides <member>,
// is on the shim too, or is named below with the review that says why not. inspect --strict reads only `Bun.<member>`,
// so a member the shim has with a sub it lacks passed every gate: Bun.hash was provided, Bun.hash.xxHash32 was not,
// and 2.1.337's file index failed every build with "getPathsForSuggestions failed: not a function" (2026-12-06);
// Bun.stdin was process.stdin, with no .text() or .stream(). A member the shim lacks entirely is inspect's to judge
// (its MISSING and UNRECOGNIZED lists), so it is counted here and not judged twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { decodeGraphRunner } = require('../../libexec/inspect-claude-bundle.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const EXTRACT = path.join(REPO, 'libexec', 'extract-claude-js.cjs');
const SHIM = require('../../libexec/bun-shim.cjs');

// Subs the shim lacks on purpose, each with its review. `ant.*` is a whole review of its own, per platform
// (test/build-gates/bun-ant-surface-gate.test.cjs), so this gate defers to it rather than restating it.
const ACCEPTED = {
  'unsafe.setJITPolicy': 'a JIT hint, called only through `?.(1)` (2.1.337, twice); absent, the call is skipped, as an interpreter has no JIT policy to set',
};
const DEFERRED_MEMBERS = { ant: 'test/build-gates/bun-ant-surface-gate.test.cjs reviews every Bun.ant member per platform' };

function subsRead(text) {
  const m = new Map();
  for (const x of String(text).matchAll(/(?<![\w$.])Bun\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g)) m.set(`${x[1]}.${x[2]}`, [x[1], x[2]]);
  return [...m.values()].sort();
}
function scanSubs({ text, what, shim = SHIM }) {
  const findings = [];
  let examined = 0, deferred = 0;
  for (const [member, sub] of subsRead(text)) {
    const host = shim[member];
    if (host == null || (typeof host !== 'object' && typeof host !== 'function')) { deferred++; continue; }   // inspect's
    if (DEFERRED_MEMBERS[member]) { deferred++; continue; }
    examined++;
    if (sub in host || ACCEPTED[`${member}.${sub}`]) continue;
    findings.push(`Bun.${member}.${sub} is read by ${what}; the shim provides Bun.${member} but not .${sub}, and ACCEPTED does not `
      + 'name it: implement it from native\'s answers (the native preload oracle), or name it with its review');
  }
  for (const k of Object.keys(ACCEPTED)) {
    const [member, sub] = k.split('.');
    if (shim[member] && sub in shim[member]) findings.push(`ACCEPTED names Bun.${k}, which the shim now provides: drop it`);
  }
  return { findings, examined, note: `${what}: ${examined} sub-member(s) of shim members examined, ${deferred} deferred (shim lacks the member, or reviewed elsewhere)` };
}

function readCarve() {
  const bin = process.env.CLODE_PROVIDER_BIN;
  if (!bin || !fs.existsSync(bin)) return { skip: 'no CLODE_PROVIDER_BIN (point it at a real claude binary to run this gate)' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-submembers-gate-'));
  try {
    const cli = path.join(dir, 'cli.cjs');
    const ex = spawnSync(process.execPath, [EXTRACT, bin, cli], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`extract-claude-js could not carve ${bin}: ${(ex.stderr || '').slice(0, 400)}`);
    const decoded = decodeGraphRunner(cli);
    return { text: decoded !== null ? decoded : fs.readFileSync(cli, 'latin1'), what: `the carve of ${bin}` };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

guardTests(defineGuard({
  name: 'bun-submembers-accounted',
  floor: 8,
  read: readCarve,
  scan: scanSubs,
  // 2.1.337's file-index sum verbatim, against a shim whose Bun.hash is what it was before xxHash32 (crc32 alone)
  control: () => ({ text: 'for(let y=0;y<f.length;y++)C+=Bun.hash.xxHash32(D(f,y));', what: 'synthetic control',
    shim: { hash: Object.assign(() => 0n, { crc32: () => 0 }) } }),
}));

test('2.1.337\'s sub-member reads, verbatim, are all answered or named; a member the shim lacks is inspect\'s', () => {
  const text = 'Bun.hash.xxHash32(K);Bun.hash.xxHash64(e).toString(36);Bun.peek.status(V);Bun.stdin.text();Bun.stdin.stream()'
    + ';Bun.unsafe.setJITPolicy?.(1);Bun.ant.getPeerUid(n);Bun.WebView.closeAll()';
  const r = scanSubs({ text, what: 'x' });
  assert.deepStrictEqual(r.findings, []);
  assert.strictEqual(r.examined, 6);
});

test('Bun.stdin.text() and .stream() read stdin to its end (on node: quaude\'s piped fd 0 has no pump yet, see BACKLOG)', () => {
  const prog = `const B=require(${JSON.stringify(path.join(REPO, 'libexec', 'bun-shim.cjs'))});`
    + '(process.argv[1]==="text"?B.stdin.text():new Response(B.stdin.stream()).text()).then((t)=>process.stdout.write("["+t+"]"))';
  for (const mode of ['text', 'stream']) {
    const r = spawnSync(process.execPath, ['-e', prog, mode], { input: 'h\u00e9llo\nworld', encoding: 'utf8' });
    assert.strictEqual(r.stdout, '[h\u00e9llo\nworld]', `${mode}: ${r.stderr}`);
  }
});
