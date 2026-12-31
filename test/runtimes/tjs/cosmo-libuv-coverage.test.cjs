'use strict';
// The cosmo leg builds libuv with no per-OS file: engine/patches/cosmo/libuv-cosmo.patch's CMake block compiles src/unix/cosmo.c and
// a few generic sources (no-fsevents.c, posix-poll.c, ...) where linux.c or darwin.c would be. So a libuv call that
// libuv defines per OS, made by txiki or by one of our txiki-*.patch, links everywhere but cosmo unless that block
// defines it too. txiki-memory-global.patch called uv_get_total_memory/uv_get_free_memory and the cosmo leg failed to
// link (ci 49024619910), with every other leg green. This holds every such call to a cosmo definition, taking linux.c
// as the per-OS file's list: a call libuv defines there must be defined by a source the cosmo block compiles.
require('../../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../../guard.cjs');

const REPO = path.resolve(__dirname, '../../..');
// A definition: at column 0 (not a call, a declaration or a comment), the name, its parameters, then a body.
const DEF = /^(?![ \t#/*])[^;\n(]*?\b(uv_\w+)\s*\([^;]*?\)\s*\{/gm;
const CALL = /\b(uv_\w+)\s*\(/g;
const names = (re, text) => new Set([...text.matchAll(re)].map((m) => m[1]));
const added = (patch) => patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');

// I/O: the per-OS reference (linux.c), what txiki's sources and our patches call, and what the cosmo block compiles.
function read() {
  const root = path.join(require('../../../scripts/platform-tag.cjs').tjsVendorParentDir(), 'txiki.js');
  const uv = path.join(root, 'deps', 'libuv');
  if (!fs.existsSync(path.join(uv, 'src', 'unix', 'linux.c'))) {
    return { skip: `no vendor checkout at ${root}: run \`node scripts/build-tjs.cjs --source-only\` once` };
  }
  const cosmoPatch = fs.readFileSync(path.join(REPO, 'engine', 'patches', 'cosmo', 'libuv-cosmo.patch'), 'utf8');
  const callers = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.c'))
    .map((f) => fs.readFileSync(path.join(root, 'src', f), 'utf8'));
  const patches = path.join(REPO, 'engine', 'patches');
  for (const f of fs.readdirSync(patches).filter((n) => n.startsWith('txiki-') && n.endsWith('.patch'))) {
    callers.push(added(fs.readFileSync(path.join(patches, f), 'utf8')));
  }
  return {
    perOs: fs.readFileSync(path.join(uv, 'src', 'unix', 'linux.c'), 'utf8'),
    callers,
    cosmoPatch,
    // cosmo's platform file, a source file the build copies in (engine/cosmo/libuv/; until 2026-12-14 a hunk of the patch)
    cosmoC: fs.readFileSync(path.join(REPO, 'engine', 'cosmo', 'libuv', 'src', 'unix', 'cosmo.c'), 'utf8'),
    // the generic sources the cosmo block lists beside cosmo.c, as libuv ships them
    generic: (name) => { try { return fs.readFileSync(path.join(uv, name), 'utf8'); } catch { return null; } },
  };
}

// PURE.
function scan({ perOs, callers, cosmoPatch, cosmoC = '', generic }) {
  const block = (cosmoPatch.match(/CMAKE_SYSTEM_NAME STREQUAL "Cosmopolitan"[\s\S]*?\+endif\(\)/) || [''])[0];
  const sources = [...new Set([...block.matchAll(/(src\/unix\/[\w-]+\.c)/g)].map((m) => m[1]))];
  const findings = [];
  if (!sources.includes('src/unix/cosmo.c')) findings.push('libuv-cosmo.patch: no Cosmopolitan CMake block compiling src/unix/cosmo.c');
  if (!cosmoC.trim()) findings.push('engine/cosmo/libuv/src/unix/cosmo.c: empty or absent, so cosmo defines nothing of its own');
  const cosmoDefs = new Set([...names(DEF, cosmoC), ...names(DEF, added(cosmoPatch))]);
  for (const s of sources.filter((x) => x !== 'src/unix/cosmo.c')) {
    const text = generic(s);
    if (text === null) findings.push(`libuv-cosmo.patch lists ${s}, which this libuv does not have`);
    else for (const n of names(DEF, text)) cosmoDefs.add(n);
  }
  const called = new Set();
  for (const c of callers) for (const n of names(CALL, c)) called.add(n);
  const perOsDefs = names(DEF, perOs);
  const needed = [...called].filter((n) => perOsDefs.has(n)).sort();
  for (const n of needed) {
    if (!cosmoDefs.has(n)) findings.push(`${n}: called by txiki or a txiki-*.patch, defined per OS (linux.c), and by nothing the cosmo leg compiles (${sources.join(', ')})`);
  }
  return { findings, examined: needed.length, note: `${needed.length} per-OS libuv calls held to a cosmo definition (${needed.join(', ')})` };
}

guardTests(defineGuard({
  name: 'cosmo-libuv-coverage',
  floor: 6,
  read,
  scan,
  control() {
    // the state ci 49024619910 built: memory-global calls uv_get_total_memory, cosmo.c defines only uptime
    return {
      perOs: 'uint64_t uv_get_total_memory(void) {\n  return 0;\n}\nint uv_uptime(double* uptime) {\n  return 0;\n}\n',
      callers: ['  JS_NewFloat64(ctx, (double) uv_get_total_memory());\n  uv_uptime(&upt);\n'],
      cosmoPatch: '+if(CMAKE_SYSTEM_NAME STREQUAL "Cosmopolitan")\n+  list(APPEND uv_sources\n+       src/unix/cosmo.c)\n+endif()\n',
      cosmoC: 'int uv_uptime(double* uptime) {\n  *uptime = 0;\n  return 0;\n}\n',
      generic: () => null,
    };
  },
}));

test('a definition is told from a call and a declaration', () => {
  assert.deepStrictEqual([...names(DEF, 'int uv_a(void) {\n}\n  uv_b();\nint uv_c(void);\nvoid uv_d(int x,\n    int y) {\n')], ['uv_a', 'uv_d']);
});
