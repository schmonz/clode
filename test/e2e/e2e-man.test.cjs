const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO } = require('../lib/e2e.cjs');

// Pure file checks over man/clode.1 (an mdoc(7) source). The bats original ran
// grep against the file; here we read it once and assert against the contents.
const MAN = path.join(REPO, 'man', 'clode.1');
const man = fs.existsSync(MAN) ? fs.readFileSync(MAN, 'utf8') : '';

test('man page file exists', () => {
  assert.ok(fs.existsSync(MAN));
});

test('man page has NAME section', () => {
  assert.match(man, /^\.Sh NAME/m);
});

test('man page has SYNOPSIS section', () => {
  assert.match(man, /^\.Sh SYNOPSIS/m);
});

test('man page has DESCRIPTION section', () => {
  assert.match(man, /^\.Sh DESCRIPTION/m);
});

test('man page has ENVIRONMENT section', () => {
  assert.match(man, /^\.Sh ENVIRONMENT/m);
});

test('man page has FILES section', () => {
  assert.match(man, /^\.Sh FILES/m);
});

test('man page documents CLODE_CLAUDE_BIN', () => {
  assert.match(man, /CLODE_CLAUDE_BIN/);
});

test('man page documents CLODE_CACHE', () => {
  assert.match(man, /CLODE_CACHE/);
});

test('man page documents CLODE_LIBEXEC', () => {
  assert.match(man, /CLODE_LIBEXEC/);
});

test('man page documents CLODE_NODE', () => {
  assert.match(man, /CLODE_NODE/);
});

// TASK 6 (carried item 1): man/clode.1 is a SECOND hand-maintained copy of the
// surface, and it lied the moment the spellings changed — it documented `.Cm watch`
// (which this test pinned by name) and `clode fetch [channel|version]` with no
// ingredient. Pinning one verb name by hand is what let that happen, so the pin is
// now the TABLE: every verb the surface declares — the CHECKOUT table, which is all of
// them, bootstrap included — must appear in the SYNOPSIS as its own `.Cm` line, every
// subject must be named somewhere, and no retired spelling may survive anywhere in the
// page. It is a cheap cross-check, not a renderer: man(7) prose is written by a human
// and should stay that way. What it makes impossible is the specific drift that
// actually happened.
test('man documents exactly the verbs and subjects the surface table declares', () => {
  const { surfaceFor } = require('../../libexec/cli-surface.cjs');
  const table = surfaceFor('checkout');
  for (const [verb, def] of Object.entries(table.verbs)) {
    assert.match(man, new RegExp(`^\\.Cm ${verb}$`, 'm'),
      `man's SYNOPSIS must carry the verb ${verb}`);
    for (const subject of Object.keys(def.subjects)) {
      assert.ok(man.includes(subject), `man must name the ${verb} subject ${subject}`);
    }
  }
});

// Phase 3b task 4 fix round 1: `build`'s --out default drifted (man/clode.1
// still said `./quaude` after resolveBuildOut started appending a bundle id)
// and nothing here caught it, because the verbs/subjects test above pins
// NAMES, not flag DEFAULTS. Derived from BOTH sides' own rendered text — not a
// third hardcoded copy of the sentence — so the two copies cannot silently
// drift apart again in EITHER direction: whatever cli-surface.cjs says the
// default is, man/clode.1 must say the exact same thing, or this goes red.
//
// Fix round 1 shipped this as `assert.ok(man.includes(m[1]), ...)` — a
// containment check, not equality. That is the exact class ec7217f filed
// ("five instruments, one mistake"): it catches man going STALE (a shorter
// string missing from a longer one), but not cli-surface's side reverting to
// a shorter default while man still carries the longer, now-overpromising
// one — `man.includes('./quaude')` is true even when man actually says
// './quaude-<bundle-id>'. Extracting man's OWN stated default from its `.Pa`
// markup and comparing with strictEqual closes that hole from both sides.
test('man\'s build --out default matches cli-surface.cjs\'s rendered default', () => {
  const { surfaceFor } = require('../../libexec/cli-surface.cjs');
  const outDoc = surfaceFor('checkout').verbs.build.flags['--out'];
  const wantMatch = outDoc.match(/quaude defaults to (\S+?);/);
  assert.ok(wantMatch, `cli-surface.cjs's build --out doc no longer reads "quaude defaults to ...;" `
    + `— update this test's extraction to match the new wording: ${JSON.stringify(outDoc)}`);
  const gotMatch = man.match(/binary on this machine \(default\n\.Pa (\S+?)[ ,)]/);
  assert.ok(gotMatch, 'man/clode.1 no longer states a --out default in the expected `.Pa` shape near '
    + '"binary on this machine (default" — update this test\'s extraction to match the new markup');
  assert.strictEqual(gotMatch[1], wantMatch[1],
    `man/clode.1 states the default quaude name as "${gotMatch[1]}" but cli-surface.cjs renders `
    + `"${wantMatch[1]}" — the two copies have drifted apart`);
});

test('man carries no spelling the break removed', () => {
  for (const gone of [/^\.Cm watch$/m, /--naude/, /--self/, /\.Nm Cm fetch\n\.Op Cm stable/]) {
    assert.doesNotMatch(man, gone, `man still documents a retired spelling: ${gone}`);
  }
});

test('man page documents CLODE_NO_WATCH', () => {
  assert.match(man, /CLODE_NO_WATCH/);
});

test('the docs describe a builder, not a runner', () => {
  const docs = {
    'man/clode.1': man,
    'README.md': fs.readFileSync(path.join(REPO, 'README.md'), 'utf8'),
    'package.json': JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).description,
  };
  for (const [name, text] of Object.entries(docs)) {
    // The regression to guard against is the RUNNER model: docs describing CLODE
    // ITSELF as running Claude Code, or as a runtime that hosts it "under Node/tjs",
    // or the retired CLODE_ENGINE/passthrough surface. NOT guarded against (and must
    // stay allowed): a rhetorical "how do you run Claude Code?" — the reader's PROBLEM,
    // answered by the builder example right below it — and "quaude runs Claude Code",
    // which is the model (quaude IS the runner; clode BUILDS it). So we match
    // clode-as-subject-runs and the under-a-runtime framing, not a bare "run Claude Code".
    assert.doesNotMatch(text, /\bclode\b[^.\n]*\bruns?\b[^.\n]*Claude Code/i,
      `${name} describes clode itself as running Claude Code (clode builds; quaude runs)`);
    assert.doesNotMatch(text, /runs? (the )?(latest )?Claude Code (under|on|via|with)\b|under (a |the )?(host )?(Node|tjs)( runtime)?/i,
      `${name} frames clode as a runtime that hosts Claude Code`);
    // Word-boundary, not a bare substring: phase 3b task 2 absorbed CLODE_ENGINE_RECIPE (a
    // real, currently-read build input, unrelated to this retired runner-engine selector)
    // onto the CLI surface. `_` is a word character, so \b does not match between
    // CLODE_ENGINE and _RECIPE — this still fires only for the exact retired name. Same fix,
    // same reason, as test/launcher/clode-main.test.cjs's sibling guard; man/clode.1 is hand-maintained
    // rather than generated from the surface, so nothing forced this one red YET, but the next
    // absorbed name to reach the man page would have tripped it exactly as it did there.
    assert.doesNotMatch(text, /\bCLODE_ENGINE\b|pass(es)? through to Claude/i, `${name} references the retired runner surface`);
  }
  // And it must promise only what exists. `update` was Phase 4 until baude core task 8 made it update mode A's
  // updater; the man page may document it exactly as long as the surface declares it.
  // Both ways round: documented exactly when declared (it is declared now, so this asserts the man page has it).
  const declared = Object.prototype.hasOwnProperty.call(require('../../libexec/cli-surface.cjs').SURFACE.verbs, 'update');
  assert.strictEqual(/^\.Cm update$/m.test(docs['man/clode.1']), declared,
    declared ? 'the surface declares update but the man page does not document it' : 'man documents an update subcommand that does not exist');
  assert.ok(declared, 'update is on the surface (baude core task 8)');
});

test('mandoc lint runs without error (if mandoc available)', (t) => {
  const probe = spawnSync('mandoc', ['-Tlint', MAN], { encoding: 'utf8' });
  if (probe.error && probe.error.code === 'ENOENT') {
    t.skip('mandoc not available');
    return;
  }
  // Mirrors the bats `mandoc -Tlint man/clode.1 || true`: run it, ignore status.
});
