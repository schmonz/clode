'use strict';
// cli-surface.test.cjs — phase 3a, task 5. The CLI surface is ONE literal
// (libexec/cli-surface.cjs) and these tests are what make that literal load-bearing
// rather than decorative: help is RENDERED from the table, argv is PARSED against the
// table, and the table's own cross-verb consistency is asserted. The defect this
// replaces: `--target` meant "cross-build a naude" with --naude and "cross-build a
// quaude" without it, with the help text explaining the fallthrough — nobody decided
// that, it accumulated in a 213-line if-chain where each verb documented itself.
const { test } = require('node:test');
const assert = require('node:assert');
const { SURFACE, CHECKOUT_ONLY_VERBS, renderHelp, parseArgv, surfaceFor } = require('../../libexec/cli-surface.cjs');

// FIX ROUND 1 (coordinator): this loop used to stop at verbs and subjects, and that left
// the one flag this whole phase exists for unasserted. Measured: mutating renderHelp's
// `if (flags.length)` to `if (false)` removed --target and --out from the rendered help
// and ALL FIVE active tests here stayed green (build's flags happen to be covered
// incidentally by test/build/clode-build.test.cjs; fetch's --target was covered by nothing,
// anywhere). Flags, globals and env names are now in the loop, and the DOC TEXT is
// checked too — against whitespace-collapsed help, so renderHelp's word wrap cannot
// hide a missing description.
test('help is generated from the table, so the two cannot disagree', () => {
  const help = renderHelp('1.2.3', SURFACE);
  const flat = help.replace(/\s+/g, ' ');
  const documents = (text, what) => assert.ok(flat.includes(String(text).replace(/\s+/g, ' ')), what);
  for (const verb of Object.keys(SURFACE.verbs)) {
    assert.match(help, new RegExp(`clode ${verb.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      `help must document the verb ${verb}`);
  }
  for (const [verb, def] of Object.entries(SURFACE.verbs)) {
    documents(def.summary, `help must carry ${verb}'s summary`);
    for (const subject of Object.keys(def.subjects)) {
      assert.ok(help.includes(subject), `help must name the ${verb} subject ${subject}`);
      documents(def.subjects[subject], `help must describe the ${verb} subject ${subject}`);
    }
    for (const flag of Object.keys(def.flags)) {
      assert.ok(help.includes(flag), `help must document ${verb}'s ${flag}`);
      documents(def.flags[flag], `help must describe ${verb}'s ${flag}`);
    }
    for (const entry of def.env) {
      assert.ok(help.includes(entry.name), `help must document ${verb}'s ${entry.name}`);
      documents(entry.doc, `help must describe ${verb}'s ${entry.name}`);
    }
  }
  for (const [verb, def] of Object.entries(SURFACE.verbs)) {
    if (!def.passthrough) continue;
    assert.ok(help.includes(`clode ${verb} ${def.passthrough.name}`), `help must show what ${verb} passes through`);
    documents(def.passthrough.doc, `help must describe what ${verb} passes through`);
  }
  for (const global of Object.keys(SURFACE.globals)) {
    assert.ok(help.includes(global), `help must document the global ${global}`);
    documents(SURFACE.globals[global], `help must describe the global ${global}`);
  }
  for (const entry of SURFACE.env) {
    assert.ok(help.includes(entry.name), `help must document the verb-neutral ${entry.name}`);
    documents(entry.doc, `help must describe the verb-neutral ${entry.name}`);
  }
});

test('every table subject parses, and nothing else does', () => {
  for (const [verb, def] of Object.entries(SURFACE.verbs)) {
    for (const subject of Object.keys(def.subjects)) {
      const r = parseArgv([verb, subject], SURFACE);
      assert.strictEqual(r.error, undefined, `${verb} ${subject} must parse`);
      assert.strictEqual(r.subject, subject);
    }
    // A passthrough verb (`run`) has no subjects: what follows it is Claude Code's argv (the passthrough test below).
    if (def.passthrough) continue;
    const bad = parseArgv([verb, 'not-a-subject'], SURFACE);
    assert.ok(bad.error, `${verb} must reject an unknown subject`);
  }
});

test('--target means one thing: every verb that takes it documents it identically', () => {
  // TASK 6: over the CHECKOUT table, which is every verb there is — `bootstrap` takes
  // --target too, and a verb whose flag text nobody checked is exactly how --target
  // acquired a second meaning the first time.
  const all = surfaceFor('checkout').verbs;
  const takers = Object.entries(all).filter(([, v]) => v.flags['--target']);
  const texts = takers.map(([, v]) => v.flags['--target']);
  assert.ok(texts.length >= 3, 'at least build, fetch and bootstrap take --target');
  assert.strictEqual(new Set(texts.map((t) => t.replace(/ingredient|product|builder/, 'X'))).size, 1,
    '--target must mean the same thing everywhere — that is the defect this table exists to prevent');
  // FIX ROUND 1 (coordinator): sameness-modulo-the-noun is only half the invariant. The
  // normalised-away noun must be the verb's OWN subjectClass, or `build` could document
  // "the INGREDIENT is for PLATFORM-ARCH", pass the check above, and be nonsense.
  // bootstrap has no subject class at all — what it builds is clode — so the noun it
  // must name is 'builder'.
  for (const [verb, def] of takers) {
    const noun = def.subjectClass || 'builder';
    assert.match(def.flags['--target'], new RegExp(`\\b${noun}\\b`),
      `clode ${verb}'s --target must name what it builds or fetches ('${noun}')`);
  }
});

test('parseArgv records the leading globals in argv order, and only leading ones', () => {
  // Dispatch acts on the FIRST print-and-exit global (clode-main.cjs step 4), which is
  // how `clode --help --version` keeps printing help and `clode --version --help` keeps
  // printing the version — each what it printed before the table existed.
  assert.deepStrictEqual(parseArgv(['--help', '--version'], SURFACE).globalOrder, ['--help', '--version']);
  assert.deepStrictEqual(parseArgv(['--version', '--help'], SURFACE).globalOrder, ['--version', '--help']);
  assert.deepStrictEqual(parseArgv(['--verbose', 'build'], SURFACE).globalOrder, ['--verbose']);
  // After the verb, argv belongs to the verb: a global there is an unknown argument,
  // which is what makes `clode build --help` a build error rather than clode's help.
  const after = parseArgv(['build', '--help'], SURFACE);
  assert.deepStrictEqual(after.globalOrder, []);
  assert.match(after.error, /unknown argument '--help'/);
});

// The brief's fourth assertion, in two halves — because task 5 built the SPLIT and
// task 6 added the VERB that uses it. Task 5 asserted the structural half and SKIPPED
// the other with its reason rather than leaving an expected red (a red that is expected
// stops being read, and this project has already paid for that once: a clode-native P0
// broke 13 CI jobs and went unnoticed because main was already red with three tolerated
// failures — BACKLOG.md). Task 6 un-skipped it without editing it.
test('the shipped table has no bootstrap, and the checkout table is it plus the checkout-only verbs', () => {
  assert.ok(!('bootstrap' in surfaceFor('shipped').verbs), 'a shipped clode cannot bootstrap');
  const shipped = Object.keys(surfaceFor('shipped').verbs);
  const checkout = Object.keys(surfaceFor('checkout').verbs);
  for (const verb of Object.keys(CHECKOUT_ONLY_VERBS)) {
    assert.ok(!shipped.includes(verb), `${verb} is checkout-only — a shipped clode must not carry it`);
  }
  assert.deepStrictEqual(checkout, shipped.concat(Object.keys(CHECKOUT_ONLY_VERBS)),
    'the checkout table is the shipped table plus CHECKOUT_ONLY_VERBS — adding a checkout verb '
    + 'is one entry in one table, never a conditional in dispatch');
});

// Task 6 un-skipped this VERBATIM: adding `bootstrap` to CHECKOUT_ONLY_VERBS is what
// made it pass, with no edit to the assertion — which is the evidence that task 5's
// split was the right shape.
test('the checkout table has bootstrap', () => {
  assert.ok('bootstrap' in surfaceFor('checkout').verbs, 'the checkout entry point can');
});

test('surfaceFor refuses a kind that is not an entry point', () => {
  // A typo'd kind must not quietly hand back the
  // shipped table (which would make "the shipped binary refuses bootstrap" true by
  // accident on the checkout side too).
  assert.throws(() => surfaceFor('checkedout'), /unknown entry-point kind/);
});

// 80 columns, every line of every help (a user's report, 2026-11-25: at the old wrap of 92, 35 of the 82 lines a bare
// `clode` printed overflowed an 80-column terminal). A single word longer than its column (a URL) may overhang; nothing
// else may.
test('help: every line fits 80 columns, unless it is one unbreakable word', () => {
  const { renderHelp, surfaceFor, WRAP } = require('../../libexec/cli-surface.cjs');
  assert.strictEqual(WRAP, 80);
  for (const kind of ['shipped', 'checkout', 'private-lift']) {
    for (const brief of [false, true]) {
      const over = renderHelp('0.0.0', surfaceFor(kind), { brief }).split('\n')
        .filter((l) => l.length > 80 && /\s/.test(l.trim()));
      assert.deepStrictEqual(over, [], `${kind}${brief ? ' brief' : ''}`);
    }
  }
});

test('a bare `clode` is brief usage on stdout, exit 0: no "unknown command", no environment blocks', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const r = spawnSync(process.execPath, [path.join(__dirname, '../..', 'libexec', 'clode-main.cjs')], { encoding: 'utf8', env: { ...process.env, CLODE_NO_WATCH: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /unknown command/);
  assert.doesNotMatch(r.stdout, /environment:|CLODE_/);
  assert.match(r.stdout, /clode --help/);
  assert.ok(r.stdout.split('\n').every((l) => l.length <= 80), r.stdout);
});

// Task 7 (baude core): clode is the `claude` launcher again. `install` takes nothing; `run` hands EVERYTHING after it
// to Claude Code untouched, its flags included, so neither clode's globals nor its unknown-argument check apply there.
test('install and run are shipped verbs, in help, by the table\'s rules', () => {
  const help = renderHelp('1.2.3', surfaceFor('shipped'));
  for (const verb of ['install', 'run']) {
    assert.ok(verb in surfaceFor('shipped').verbs, `${verb} ships`);
    assert.match(help, new RegExp(`^  clode ${verb}\\b`, 'm'), `help has a usage line for ${verb}`);
  }
  assert.strictEqual(parseArgv(['install'], SURFACE).error, undefined);
  assert.match(parseArgv(['install', 'x'], SURFACE).error, /takes no argument/);
  assert.match(parseArgv(['install', '--bogus'], SURFACE).error, /unknown argument '--bogus'/);
  assert.match(renderHelp('1.2.3', surfaceFor('shipped'), { brief: true }), /clode run \[/, 'brief help shows run too');
});

test('run passes every argument through untouched: subjects, flags, clode\'s own globals', () => {
  for (const argv of [[], ['-p', 'hello'], ['--help'], ['--version'], ['build', 'quaude'], ['--bogus', 'x']]) {
    const r = parseArgv(['run', ...argv], SURFACE);
    assert.strictEqual(r.verb, 'run');
    assert.strictEqual(r.error, undefined, JSON.stringify(argv));
    assert.deepStrictEqual(r.rest, argv);
    assert.deepStrictEqual(r.globalOrder, []);
  }
});

test('the private translator builder offers lift and leaves bootstrap in the checkout', () => {
  const shipped = surfaceFor('shipped');
  const builder = surfaceFor('private-lift');
  assert.ok(!('lift' in shipped.verbs));
  assert.ok(!('bootstrap' in builder.verbs));
  assert.ok(!('lift' in builder.elsewhere));
  assert.deepEqual(Object.keys(builder.verbs).sort(), [...Object.keys(shipped.verbs), 'lift'].sort());
  assert.match(renderHelp('1.2.3', builder), /--for/);
});

function privateHome(t) {
  const fs = require('node:fs');
  const home = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'lift-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('the private entry parses its first argument when run from source', (t) => {
  const r = require('node:child_process').spawnSync(process.execPath, [
    require.resolve('../../tools/lift/private-main.cjs'), 'lift',
  ], { encoding: 'utf8', env: { HOME: privateHome(t), CLODE_NO_WATCH: '1' } });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /lift requires --guest/);
});

test('private lift accepts the configured workspace without explicit files', (t) => {
  const r = require('node:child_process').spawnSync(process.execPath, [
    require.resolve('../../tools/lift/private-main.cjs'), 'lift', '--for', 'netbsd-arm64',
  ], { encoding: 'utf8', env: { HOME: privateHome(t), CLODE_NO_WATCH: '1', CLODE_LIFT: '0',
    CLODE_LIFT_WORK: __dirname, CLODE_LIFT_STAGE: __dirname, CLODE_LIFT_BUILD: __dirname } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /translation disabled/);
});
