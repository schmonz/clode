'use strict';
// process-versions-accounted: every `process.versions.<x>` the pinned carve reads is one quaude answers the way native
// Bun does, or one native lacks too. The class it closes: 2.1.337 started reading `process.versions?.bun` at run time
// as "is this Bun?" (built out to `return!0` through 2.1.332), the node-shim's process.versions had no `bun`, and
// Workflow went "disabled for this session" under quaude while native ran it (p38/p40, 2026-12-06). inspect --strict
// reads only Bun.* members, so no gate saw it. A member that is in neither table below is a finding: say what native
// reports for it (the native preload oracle) and make the shim answer the same, or name it absent in both.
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

// Answered as native answers them. Native's keys, read with BUN_OPTIONS="--preload <file>" claude --version on the
// 2.1.337 darwin-arm64 provider (2026-12-06): node, bun (=== Bun.version), boringssl, openssl, ... (27 keys).
const ANSWERED = {
  node: 'the node-shim (modules/process.cjs) and node itself define it',
  bun: 'bun-shim.cjs sets it to Bun.version on both hosts',
};
// Read by the carve, absent natively too: the same undefined on both sides.
const ABSENT_IN_BOTH = {
  deno: 'native Bun has no deno key (its 27 keys, measured 2026-12-06); a runtime sniff that answers "not Deno"',
};

// The members the carve reads: `process.versions.X` or `process.versions?.X`.
function versionsRead(text) {
  return [...new Set([...String(text).matchAll(/process\.versions(?:\?\.|\.)([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
}
function scanVersions({ text, what }) {
  const read = versionsRead(text);
  const findings = read.filter((k) => !ANSWERED[k] && !ABSENT_IN_BOTH[k]).map((k) => `process.versions.${k} is read by ${what} `
    + 'and is in neither ANSWERED nor ABSENT_IN_BOTH: measure what native reports and make the shim answer the same');
  return { findings, examined: read.length, note: `${what}: process.versions read as ${read.join(', ') || '(nothing)'}` };
}

// The carve of CLODE_PROVIDER_BIN, decoded the way inspect-claude-bundle reads it; a copy per guard file, by the
// convention the other build-gates files keep.
function readCarve() {
  const bin = process.env.CLODE_PROVIDER_BIN;
  if (!bin || !fs.existsSync(bin)) return { skip: 'no CLODE_PROVIDER_BIN (point it at a real claude binary to run this gate)' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'process-versions-gate-'));
  try {
    const cli = path.join(dir, 'cli.cjs');
    const ex = spawnSync(process.execPath, [EXTRACT, bin, cli], { encoding: 'utf8' });
    if (ex.status !== 0) throw new Error(`extract-claude-js could not carve ${bin}: ${(ex.stderr || '').slice(0, 400)}`);
    const decoded = decodeGraphRunner(cli);
    return { text: decoded !== null ? decoded : fs.readFileSync(cli, 'latin1'), what: `the carve of ${bin}` };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

guardTests(defineGuard({
  name: 'process-versions-accounted',
  floor: 2,
  read: readCarve,
  scan: scanVersions,
  // 2.1.337's runtime sniff verbatim, plus a member no table names
  control: () => ({ text: 'function Xh(){return process.versions?.bun!==void 0}var q=process.versions.node,z=process.versions.webkit',
    what: 'synthetic control' }),
}));

test('2.1.337\'s reads, verbatim, are all accounted for; both spellings are read', () => {
  const r = scanVersions({ text: 'function Xh(){return process.versions?.bun!==void 0}let a=process.versions.node;'
    + 'typeof Deno<"u"||process.versions?.deno', what: 'x' });
  assert.deepStrictEqual(r.findings, []);
  assert.strictEqual(r.examined, 3);
});

test('the bun-shim answers process.versions.bun as native does: Bun.version, and the runtime sniff reads it as Bun', () => {
  const code = 'const B=require(process.argv[1]);process.stdout.write(JSON.stringify({vb:process.versions.bun,bv:B.version,'
    + 'xh:process.versions?.bun!==void 0}))';
  const r = spawnSync(process.execPath, ['-e', code, path.join(REPO, 'libexec', 'bun-shim.cjs')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.strictEqual(o.vb, o.bv);
  assert.strictEqual(o.xh, true);
});

test('Bun.peek: a value is its own answer and fulfilled; a promise reads pending and comes back as itself', async () => {
  const Bun = require('../../libexec/bun-shim.cjs');
  assert.strictEqual(Bun.peek(42), 42);
  assert.strictEqual(Bun.peek.status(42), 'fulfilled');
  const p = Promise.resolve(7);
  assert.strictEqual(Bun.peek.status(p), 'pending');
  assert.strictEqual(Bun.peek(p), p);
  // 2.1.337's two callers, verbatim but for names: each gets the native value through its await path
  const z = Bun.peek.status(p) === 'fulfilled' ? Bun.peek(p) : await p;
  assert.strictEqual(z, 7);
  const got = await new Promise((h) => { if (Bun.peek.status(p) === 'fulfilled') h(Bun.peek(p)); else p.catch(() => {}).then(h); });
  assert.strictEqual(got, 7);
});
