'use strict';
// launcher-feature-ledger — every JS-era patch site has exactly one row in docs/launcher-feature-ledger.md, saying
// whether the launcher now does it (and how) or it was dropped (and why).
//
// WHAT COUNTS AS A PATCH SITE: a key of GRAPH_HOOKS in libexec/extract-claude-js.cjs (the table transformGraph walks;
// transform() applies the same functions), read from the source TEXT so a new hook cannot be missed by a hand-kept
// list. As a cross-check, every top-level `function patchXxx(` in that file must be named in GRAPH_HOOKS: a patch
// function nobody registered would otherwise be a site this guard cannot see.
//
// WHAT A ROW IS: a table line in the ledger whose first cell is a backticked id. Decision is `launcher`,
// `launcher (TODO: ...)` or `dropped`. A launcher row must name a mechanism: every backticked identifier it uses
// (an ALL_CAPS env var or a camelCase function) has to exist in the launcher's own sources, so a row cannot invent
// a knob. A dropped row must say why.
//
// CONTROL: the real inputs plus a fake extra site (a GRAPH_HOOKS key, and a patch function registered nowhere) that
// the ledger has no row for, and a ledger row naming an invented env var.
const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const ROOT = path.resolve(__dirname, '../..');
const LAUNCHER_SOURCES = ['clode-launch.cjs', 'clode-launcher.cjs', 'clode-main.cjs', 'clode-update.cjs'];

function read() {
  return {
    extractor: fs.readFileSync(path.join(ROOT, 'libexec', 'extract-claude-js.cjs'), 'utf8'),
    ledger: fs.readFileSync(path.join(ROOT, 'docs', 'launcher-feature-ledger.md'), 'utf8'),
    launcher: LAUNCHER_SOURCES.map((f) => fs.readFileSync(path.join(ROOT, 'libexec', f), 'utf8')).join('\n'),
  };
}

function hooksBlock(src) {
  const m = /const GRAPH_HOOKS = \[([\s\S]*?)\n\];/.exec(src);
  return m ? m[1] : '';
}

// PURE.
function scan({ extractor, ledger, launcher }) {
  const findings = [];
  const block = hooksBlock(extractor);
  const ids = [...block.matchAll(/^\s*\['([a-z_]+)',\s*(patch\w+),/gm)].map((m) => m[1]);
  const registered = new Set([...block.matchAll(/,\s*(patch\w+),/g)].map((m) => m[1]));
  for (const m of extractor.matchAll(/^function (patch\w+)\(/gm)) {
    if (!registered.has(m[1])) findings.push(`${m[1]} is a patch function that GRAPH_HOOKS does not register`);
  }
  const rows = new Map();
  for (const line of ledger.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    const idm = cells.length >= 5 && /^`([a-z_]+)`$/.exec(cells[1]);
    if (!idm) continue;
    const list = rows.get(idm[1]) || [];
    list.push({ decision: cells[2], why: cells[3] });
    rows.set(idm[1], list);
  }
  for (const id of ids) {
    const r = rows.get(id) || [];
    if (r.length === 0) findings.push(`patch site '${id}' has no row in docs/launcher-feature-ledger.md`);
    if (r.length > 1) findings.push(`patch site '${id}' has ${r.length} rows; exactly one`);
  }
  for (const [id, list] of rows) {
    if (!ids.includes(id)) findings.push(`ledger row '${id}' names no patch site in GRAPH_HOOKS`);
    for (const { decision, why } of list) {
      if (decision === 'dropped') {
        if (why.length < 20) findings.push(`'${id}' is dropped with no reason`);
      } else if (/^launcher( \(TODO: .+\))?$/.test(decision)) {
        const tokens = [...why.matchAll(/`([^`]+)`/g)].map((m) => m[1].split('=')[0])
          .filter((t) => /^[A-Z][A-Z0-9_]{3,}$/.test(t) || /^[a-z]+[A-Z]\w*$/.test(t));
        if (!tokens.length && decision === 'launcher') findings.push(`'${id}' is a launcher row that names no mechanism`);
        for (const t of tokens) {
          if (!launcher.includes(t)) findings.push(`'${id}' names \`${t}\`, which the launcher's code does not contain`);
        }
      } else {
        findings.push(`'${id}' has decision '${decision}'; expected launcher, launcher (TODO: ...) or dropped`);
      }
    }
  }
  return { findings, examined: ids.length, note: `${ids.length} patch sites, ${rows.size} ledger rows` };
}

// The injected violations, each of which scan() must name (the guard's own control only needs one finding).
const INJECTED = [/fake_new_patch.*has no row/, /patchUnregistered.*does not register/, /CLODE_INVENTED_KNOB/];

const guard = defineGuard({
  name: 'launcher-feature-ledger',
  floor: 12,
  read,
  scan,
  control() {
    const real = read();
    return {
      ...real,
      extractor: real.extractor.replace('const GRAPH_HOOKS = [',
        "const GRAPH_HOOKS = [\n  ['fake_new_patch', patchFakeNew, 'once'],")
        + '\nfunction patchUnregistered(body) { return [body, false]; }\n',
      ledger: real.ledger + '| `autoupdater` | launcher | sets `CLODE_INVENTED_KNOB` |\n',
    };
  },
});
guardTests(guard);

test('launcher-feature-ledger: the control reports each injected violation by name', () => {
  const { findings } = scan(guard.control());
  for (const re of INJECTED) assert.ok(findings.some((f) => re.test(f)), `no finding matches ${re}: ${findings.join(' | ')}`);
});
