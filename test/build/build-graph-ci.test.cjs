'use strict';
// gate 3 — CI names a STEP ID, and cannot invent one OR route around one.
//
// WHY THIS EXISTS. scripts/build/build-graph.cjs is the one declaration of what building this
// repo does, and a declaration CI routes around is prose. A call site in a workflow or a
// composite action that spells out a command instead of naming a step is a step the graph
// never hears about: it can be added, changed or dropped with the graph, the generated
// docs/build.md and the diagrams all staying green and all wrong.
//
// WHAT THIS GATE CATCHES. Two rules, and the second one is new.
//
//   (1) A call site that NAMES a step id must name one the graph declares. A typo in CI
//       YAML is otherwise found by a 40-minute matrix.
//   (2) No call site may INVOKE the engine build as a command. This is the wider property
//       the paragraph above describes, and until 2026-09-21 it was NOT enforced — a bare
//
//           run: node scripts/build-tjs.cjs --regen-only
//
//       appended to the real .github/actions/build-leg/action.yml gave 4 pass / 0 fail.
//       Nothing saw it. That reproduction is the third line of the guard's own `control()`
//       below (the inline `control.yml`), and the subject of the "a bare run: appended to a
//       REAL workflow is seen" test, so the hole cannot reopen silently.
//
// WHAT UNBLOCKED (2). Six call sites shared ONE blocker: `--only engine.compile` selected
// that step AND its transitive `needs`, so naming it would have dragged engine.bytecode and
// engine.source into an alpine container, a cross image or a VM guest that cannot run a
// source phase at all. `--needs assume` (scripts/build/build-runner.cjs) runs the named step
// alone while still refusing an absent declared input, so those machines can name the step
// they really run. The sites converted; the rule belongs here now.
//
// WHICH COMMANDS COUNT, AND WHY IT IS NOT A LIST. The programs the engine phase shells out
// to are OBSERVED from the graph -- each engine step's `run` is driven with a recording
// exec, on both platforms, and what it spawns is the answer (build-graph.cjs's
// observedNodeRouteFindings). So `scripts/build/build-tjs-boot.sh` and `scripts/build-tjs.cjs`
// are never written down here: rename either one, or route the engine phase through a third
// program, and this rule moves with it instead of quietly matching nothing. "Derived, never
// declared" is doctrine in this repo because a hand-maintained list of call sites has gone
// silently wrong three times.
//
// AND WHICH FILES. Every `.yml`/`.yaml` under `.github`, found by walking the directory --
// not a list of three paths. The known sites at the time of writing lived in THREE
// different files (.github/actions/build-leg/action.yml, .github/actions/cross-blobulate/
// action.yml, .github/workflows/repro.yml), and a gate that had looked only at the first
// would have reported a clean bill of health over the other two.
//
// The same observation now covers bundling and assembly. stage0 is also an oracle
// subject and a fetch tool, so only its bootstrap subcommand assembles the builder.
// Direct runner calls bypass the developer entry point even when the ID is valid.
//
// A GUARD, NOT A BARE TEST, AND THE FLOOR IS THE WHOLE POINT. The interesting failure of
// a rule shaped like "every X satisfies P" is that there are NO X: this repo has found
// ~18 gates that passed by finding nothing, one of whose assertions certified the very bug
// it guarded. test/guard.cjs already has the vocabulary for that -- `examined` is the
// number of named step IDs this scan actually read, and a run
// below `floor` reports BROKEN rather than OK. Before any call site was converted this gate
// did not pass; it said, in the repo's own words, that it had inspected nothing.
//
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { defineGuard, guardTests } = require('../guard.cjs');
const G = require('../../scripts/build/build-graph.cjs');

const repo = path.join(__dirname, '../..');
const CI_DIR = '.github';
const workflows = ['ci', 'release', 'naude-cross', 'suite', 'repro', 'pack']
  .map(name => `.github/workflows/${name}.yml`);
const actions = ['build-leg', 'cross-blobulate'].map(name => `.github/actions/${name}/action.yml`);

const quote = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every CI YAML, found rather than listed. Relative POSIX paths, sorted, so a finding names
// a path a reader can open and the order does not depend on the filesystem.
//
// AppleDouble `._*` sidecars are NOT CI YAML. This repo is developed on a mount that sprays
// them next to every file ([[git-gc-fails-appledouble]]), and two live under .github/ right
// now; `._action.yml` ends in .yml, so the walk read a binary resource fork as UTF-8 and
// scanned it for call sites. It cannot mask a finding, but it inflates `files.length` on one
// developer's filesystem and nowhere else -- which makes the `files.length >= 3` assertion
// below weaker than it reads, and would make any future count of "how many CI files are
// there" answer differently on this mac than in CI. The same one-line exclusion
// scripts/engine-recipe.cjs and scripts/build/build-graph.cjs's libexec walk already make.
function ciYamlFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.name.startsWith('._')) continue;
      if (e.isDirectory()) walk(p);
      else if (/\.ya?ml$/.test(e.name)) out.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(root, CI_DIR));
  return out;
}

// Observe both platforms. A phase that stopped yielding any commands would silently
// disable its rule, so check each independently.
function phaseCommands(steps, ctx, phase) {
  const { observed } = G.observedNodeRouteFindings({ steps: steps.filter(s => s.phase === phase), ctx });
  const out = new Set();
  for (const o of observed) {
    for (const p of o.programs.concat(o.windowsPrograms)) {
      if (/\.(sh|cjs|mjs|js)$/.test(p)) out.add(path.relative(ctx.repo, p).split(path.sep).join('/'));
    }
    for (const e of o.entries.concat(o.windowsEntries)) out.add(e);
  }
  if (!out.size) throw new Error(`build-graph-ci: no commands observed for ${phase}`);
  return [...out].sort();
}

function directCommands() {
  const steps = G.steps();
  const ctx = G.defaultContext();
  return {
    programs: ['scripts/build/build-runner.cjs', ...phaseCommands(steps, ctx, 'engine'),
      ...phaseCommands(steps, ctx, 'bundle')],
    bootstrap: phaseCommands(steps, ctx, 'blobulate'),
  };
}

// Scan every YAML, including unreferenced files. Check local uses targets as well,
// so a missing reusable workflow or composite can't quietly shrink the population.
function localUses(text) {
  const out = [];
  const uses = /(?:^\s*(?:-\s+)?|[,{]\s*)["']?uses["']?:\s*["']?(\.\/[^\s"'#,}]+)/g;
  // A single-path block scalar is also a local uses edge.
  const inline = text.replace(/(\buses["']?:)[ \t]*[>|][+-]?[ \t]*\r?\n[ \t]+(?=\.\/)/g, '$1 ');
  for (const line of inline.split('\n')) {
    if (line.trimStart().startsWith('#')) continue;
    for (const [, target] of line.matchAll(uses)) {
      const rel = path.posix.normalize(target);
      out.push(/\.ya?ml$/.test(rel) ? [rel] :
        ['action.yml', 'action.yaml'].map(name => path.posix.join(rel, name)));
    }
  }
  return out;
}

function readFiles(root) {
  const pending = new Set(ciYamlFiles(root));
  const files = [];
  // Set iteration visits newly discovered actions too, including ones outside .github.
  for (const rel of pending) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    files.push({ rel, text });
    for (const candidates of localUses(text)) {
      for (const file of candidates) {
        if (!file.startsWith('../') && fs.existsSync(path.join(root, file))) pending.add(file);
      }
    }
  }
  return files;
}

// CALL SITES ONLY, NOT PROSE ABOUT THEM — the narrowing test/runtimes/tjs/build-tjs-boot.test.cjs's
// bootSites() already learned the hard way. The YAML explains the idiom in comments that
// necessarily quote it, and a comment is not an invocation. Worse than a false finding,
// counting one would hand the floor a free pass: a step could be un-named entirely while a
// paragraph describing it kept `examined` above zero, which is the exact green-about-
// nothing this gate is built to refuse.
function stepIdsNamedBy(yamlText, entryRel) {
  const re = new RegExp(`(?:build-runner\\.cjs|${quote(entryRel)})[^\\n]*--only[= ]([a-z][a-z0-9.-]*)`);
  const out = [];
  for (const line of String(yamlText).split('\n')) {
    const t = line.trim().replace(/^run:\s+/, '');
    if (t.startsWith('#')) continue;
    const m = re.exec(t);
    if (m) out.push(m[1]);
  }
  return out;
}

// Inspect guest scripts and shell blocks as well as inline run steps. Fold shell
// continuations and quoted paths for matching, but retain the original site for review.
function directInvocations(yamlText, commands) {
  const out = [];
  const lines = yamlText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    let text = lines[i].trim().replace(/^(?:-\s+)?run:\s+/, '');
    if (text.startsWith('#')) continue;
    const normalized = () => text.replace(/["']/g, '').replaceAll('\\', '/');
    while (i + 1 < lines.length && (/\\$/.test(text) ||
      commands.bootstrap.some(c => normalized().endsWith(c)))) {
      text += '\n' + lines[++i];
    }
    const call = normalized().replace(/\/\n/g, ' ');
    if (commands.programs.some(c => call.includes(c)) ||
        commands.bootstrap.some(c => new RegExp(quote(c) + '\\s+bootstrap\\b').test(call))) {
      out.push({ line, text });
    }
  }
  return out;
}

const GUARD = defineGuard({
  name: 'build-graph-ci-step-ids',
  // Twelve composite calls and eleven independent workflow producers.
  floor: 23,
  read: () => ({
    files: readFiles(repo),
    required: [...workflows, ...actions],
    declared: G.steps().map((s) => s.id),
    entryRel: G.ENTRY_REL,
    commands: directCommands(),
  }),
  scan: ({ files, required, declared, entryRel, commands }) => {
    const findings = [];
    let examined = 0;
    const present = new Set(files.filter(f => f.text.trim()).map(f => f.rel));
    for (const rel of required) {
      if (!present.has(rel)) findings.push(`Missing CI YAML: ${rel}`);
    }
    for (const { rel, text } of files) {
      for (const candidates of localUses(text)) {
        if (!candidates.some(p => present.has(p))) findings.push(`${rel} uses missing ${candidates.join(' or ')}`);
      }
      for (const id of stepIdsNamedBy(text, entryRel)) {
        examined += 1;
        if (!declared.includes(id)) {
          findings.push(`${rel} names step '${id}', which the graph does not declare. `
            + `It declares: ${declared.join(', ')}.`);
        }
      }
      for (const site of directInvocations(text, commands)) {
        findings.push(`${rel}:${site.line} invokes ${site.text} directly. Use ./${entryRel} --only <step-id>.`);
      }
    }
    return { findings, examined };
  },
  control: () => ({
    files: [{
      rel: 'control.yml',
      text: '        run: scripts/build/build-runner.cjs --only fabricated.step\n'
        + `        ./${G.ENTRY_REL} --only also.fabricated\n`
        + '        run: node scripts/build-tjs.cjs --regen-only\n',
    }],
    declared: G.steps().map((s) => s.id),
    entryRel: G.ENTRY_REL,
    commands: directCommands(),
    required: [],
  }),
});

guardTests(GUARD);

// ---- the extractor itself, which the guard can only be as good as --------------------------

test('gate 3: a comment naming the idiom is not a call site, but the same line without # is', () => {
  for (const caller of [`./${G.ENTRY_REL}`, 'scripts/build/build-runner.cjs']) {
    assert.deepStrictEqual(stepIdsNamedBy(`        # ${caller} --only ${G.ROOT_ID}\n`, G.ENTRY_REL), [],
      `a comment quoting \`${caller} --only <id>\` was counted as a call site`);
    assert.deepStrictEqual(stepIdsNamedBy(`        ${caller} --only ${G.ROOT_ID}\n`, G.ENTRY_REL), [G.ROOT_ID],
      `the same line WITHOUT the # must still count: ${caller}`);
  }
});

test('gate 3: the same narrowing holds for an engine invocation', () => {
  const commands = directCommands();
  assert.deepStrictEqual(
    directInvocations('        # run: node scripts/build-tjs.cjs --regen-only\n', commands), []);
  assert.strictEqual(
    directInvocations('        run: node scripts/build-tjs.cjs --regen-only\n', commands).length, 1);
});

// THE REVIEWER'S REPRODUCTION, against the REAL files rather than a fixture. Appending
// `run: node scripts/build-tjs.cjs --regen-only` to a real workflow used to give 4 pass /
// 0 fail. This asserts the widened scan finds it in whichever file it is appended to, which
// is the property that was missing; the guard above proves the finding becomes a VIOLATION.
test('gate 3: a bare `run:` appended to a REAL workflow is seen, in every CI file', () => {
  const commands = directCommands();
  const files = ciYamlFiles(repo);
  assert.ok(files.length >= 3, `only ${files.length} CI YAML file(s) found under ${CI_DIR}/`);
  for (const rel of files) {
    const real = fs.readFileSync(path.join(repo, rel), 'utf8');
    const before = directInvocations(real, commands).length;
    const after = directInvocations(`${real}\n        run: node scripts/build-tjs.cjs --regen-only\n`, commands);
    assert.strictEqual(after.length, before + 1,
      `${rel}: appending the reviewer's line changed nothing this scan can see`);
    assert.strictEqual(after[after.length - 1].text, 'node scripts/build-tjs.cjs --regen-only');
  }
});

test('gate 3: the commands it refuses are OBSERVED from the graph, not written down here', () => {
  const commands = directCommands();
  // The two spellings the engine phase actually uses today. Asserted as a SET membership,
  // so adding a third route widens the gate rather than failing this test — but the
  // wrapper and the entry point must both be in there, or the gate is half-blind.
  assert.ok(commands.programs.includes('scripts/build-tjs.cjs'),
    `the win32 entry point is not among the observed commands: ${commands.programs.join(', ')}`);
  assert.ok(commands.programs.some((c) => /build-tjs-boot\.sh$/.test(c)),
    `the POSIX wrapper is not among the observed commands: ${commands.programs.join(', ')}`);
  assert.ok(commands.programs.includes('scripts/build/build-clode-main.mjs'));
  assert.ok(commands.bootstrap.includes('scripts/stage0.mjs'));
});

test('gate 3: the ids extracted from the shipped YAML are real graph ids', () => {
  // The floor above catches an extractor that has gone blind. This catches the other half:
  // one that finds a site and reads the wrong token out of it. Membership in the graph's
  // own id list, not merely the shape of what followed --only.
  const declared = G.steps().map((s) => s.id);
  let total = 0;
  for (const rel of ciYamlFiles(repo)) {
    const named = stepIdsNamedBy(fs.readFileSync(path.join(repo, rel), 'utf8'), G.ENTRY_REL);
    total += named.length;
    for (const id of named) assert.ok(declared.includes(id), `${rel}: ${id} is not one of: ${declared.join(', ')}`);
  }
  assert.ok(total > 0, 'no call site names a step id — this gate would be vacuous');
});

function planted(rel, line) {
  const inputs = GUARD.read();
  const file = inputs.files.find(f => f.rel === rel);
  assert.ok(file, rel);
  file.text += '\n      - run: ' + line + '\n';
  return GUARD.scan(inputs).findings;
}

for (const command of [
  'node scripts/build/build-clode-main.mjs',
  'node scripts/stage0.mjs bootstrap --out builder',
  'node scripts/build/build-runner.cjs --only engine.compile',
  'node ".\\scripts\\stage0.mjs" \\\n          bootstrap',
]) {
  test(`gate 3: workflows and composite actions reject ${command}`, () => {
    for (const rel of [...workflows, ...actions, '.github/actions/guest/action.yml']) {
      const findings = planted(rel, command);
      assert.ok(findings.some(f => f.includes(rel)), `${rel}: ${command}`);
    }
  });
}

test('gate 3: oracle subjects and the NetBSD toolchain are independent of builder assembly', () => {
  for (const command of ['node scripts/stage0.mjs build naude', 'node scripts/stage0.mjs fetch node',
    './build.sh -m atari tools', './build.sh --only bundle.clode-main', '# node scripts/build/build-runner.cjs']) {
    assert.deepStrictEqual(planted(actions[0], command), []);
  }
});

test('gate 3: a missing producer or broken local uses edge is visible even above the floor', () => {
  for (const rel of [...workflows, ...actions, '.github/workflows/tjs-legs.yml', '.github/actions/guest/action.yml']) {
    const input = GUARD.read();
    input.files = input.files.filter(f => f.rel !== rel);
    assert.ok(GUARD.scan(input).findings.some(f => f.includes(rel)), rel);
  }
});

test('gate 3: local uses resolves quoted action directories and nested workflow calls', () => {
  for (const line of ['- uses: "./ci/helper"', "uses: './.github/workflows/helper.yaml'", '- uses: >-\n            ./ci/helper']) {
    assert.ok(planted(workflows[0], '\n        ' + line).some(f => f.includes('helper')));
  }
});

test('gate 3: nested local actions outside .github are inspected, including action.yaml', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-ci-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of [
    ['.github/workflows/start.yml', '- uses: "./ci/first"'],
    ['ci/first/action.yaml', '- { uses: ./ci/second }'],
    ['ci/second/action.yml', '- run: node scripts/build/build-clode-main.mjs'],
  ]) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const findings = GUARD.scan({ ...GUARD.control(), files: readFiles(root) }).findings;
  assert.ok(findings.some(f => f.includes('ci/second/action.yml') && f.includes('build-clode-main')));
});

const assemblyCommand = './build.sh --only clode.blobulate --needs assume --out "$CLODE_ASSET_NAME"';

function stepsIn(rel) {
  return fs.readFileSync(path.join(repo, rel), 'utf8')
    .replace(/^\s*#.*$/gm, '').split(/^ +- name: /m);
}

test('native and VM legs assemble once each from the runnable engine, retaining signing and smoke', () => {
  const steps = stepsIn(actions[0]);
  const assembly = steps.filter(step => step.includes(assemblyCommand));
  assert.equal(assembly.length, 2);
  for (const step of assembly) {
    assert.doesNotMatch(step, /CLODE_TARGET_TEMPLATE/); // would suppress signing and smoke
    assert.match(step, /CLODE_ASSET_NAME[:=] *"?\$\{\{ steps.name.outputs.asset \}\}/);
  }
  const native = assembly.find(step => step.includes('CLODE_TJS: ${{ steps.tjsbin.outputs.path }}'));
  assert.ok(native && native.includes('shell: bash') && native.includes("inputs.no-exec != 'true'"));
  const guest = assembly.find(step => step.includes('guest missing postject'));
  assert.ok(guest && steps.indexOf(guest) > steps.findIndex(s => s.includes('--only bundle.clode-main')));
  const naming = steps.find(step => step.includes('id: name'));
  assert.ok(naming.includes('builderEnvironment') && naming.includes('epoch='));
  assert.ok(guest.includes('export SOURCE_DATE_EPOCH="${{ steps.name.outputs.epoch }}"'));
  assert.match(guest, /tjs cache hit:[^\n]*\n\s*fi[\s\S]*export CLODE_TJS="\$CLODE_TJS_OUT\/tjs"[\s\S]*?unset CLODE_BLINK_BUNDLE/);
  assert.match(guest, /netbsd-amd64\|netbsd-arm64\|openbsd-amd64\)[\s\S]*?sh scripts\/build-blink\.sh "\$CLODE_BLINK_BUNDLE"\s+;;\s+esac\s+\.\/build\.sh --only clode\.blobulate/);
  assert.match(guest, /clode\.blobulate[\s\S]*?node scripts\/ci\/check-blink-bundle\.cjs "\$CLODE_ASSET_NAME" "\$CLODE_BLINK_BUNDLE"/);
  assert.match(guest, /netbsd-amd64\|openbsd-amd64\)\s+if .*github\.event_name == 'workflow_dispatch' && github\.ref_type == 'branch' && github\.event\.inputs\.release == 'skip'.*then\s+node scripts\/ci\/check-packaged-baude\.cjs/);
  assert.ok(guest.indexOf('--version', guest.indexOf(assemblyCommand)) > 0);
});

test('cross assembly compiles a separate host engine and embeds the foreign template', () => {
  const steps = stepsIn(actions[1]);
  const compile = steps.findIndex(step => step.includes('./build.sh --only engine.compile'));
  assert.ok(compile >= 0);
  assert.doesNotMatch(steps[compile], /--needs assume/);
  assert.ok(steps[compile].includes('CLODE_TJS_OUT: ${{ runner.temp }}/host-tjs-out'));
  const assembly = steps.findIndex(step => step.includes(assemblyCommand));
  assert.ok(assembly > compile);
  assert.ok(steps[assembly].includes('CLODE_TJS: ${{ runner.temp }}/host-tjs-out/tjs'));
  assert.ok(steps[assembly].includes('CLODE_TARGET_TEMPLATE: ${{ inputs.target-template }}'));
  assert.ok(steps[assembly].includes('CLODE_ASSET_NAME: ${{ inputs.out-asset }}'));
  const callers = stepsIn(actions[0]).filter(s => s.includes('uses: ./.github/actions/cross-blobulate'));
  assert.equal(callers.length, 2);
  for (const caller of callers) {
    assert.ok(caller.includes('target-template: ${{ steps.mode.outputs.out }}/tjs'));
    assert.ok(caller.includes('out-asset: ${{ steps.name.outputs.asset }}'));
  }
});

function jobText(workflow, name) {
  const file = fs.readFileSync(path.join(repo, '.github', 'workflows', workflow + '.yml'), 'utf8');
  const job = file.split(/(?=^  [\w-]+:\s*$)/m).find(section => section.startsWith('  ' + name + ':'));
  assert.ok(job, workflow + ': ' + name);
  return job.replace(/^\s*#.*$/gm, '');
}

test('each workflow producer retains its own bundle or source-only step', () => {
  for (const [workflow, names] of [
    ['ci', ['native-builder-oracle', 'linux-x64-pty', 'node-shim-oracle-darwin']],
    ['naude-cross', ['build', 'build-arm64', 'build-win-x64', 'build-win-arm64']],
    ['suite', ['suite']], ['repro', ['double-build']],
  ]) {
    for (const name of names) {
      const job = jobText(workflow, name);
      const source = workflow === 'suite' || workflow === 'repro';
      const expected = source ? 'engine.source' : 'bundle.clode-main';
      assert.deepStrictEqual(stepIdsNamedBy(job, G.ENTRY_REL), [expected], workflow + ': ' + name);
      assert.ok(job.split('\n').some(line => line.trim().replace(/^run:\s+/, '') === './build.sh --only ' + expected));
      if (workflow === 'ci') assert.ok(job.includes('CLODE_TJS: ${{ runner.temp }}/tjs/tjs'));
      if (workflow === 'repro') assert.match(job, /defaults:\s+run:\s+shell: bash/);
    }
  }
});

test('the universal release bundles and assembles under the fat engine without suppressing signing', () => {
  const job = jobText('release', 'darwin-universal');
  assert.deepStrictEqual(stepIdsNamedBy(job, G.ENTRY_REL), ['bundle.clode-main', 'clode.blobulate']);
  assert.doesNotMatch(job, /CLODE_TARGET_TEMPLATE/);
  const steps = job.split(/^ +- name: /m);
  const lipo = steps.findIndex(s => s.includes('lipo -create'));
  const bundle = steps.findIndex(s => s.includes('./build.sh --only bundle.clode-main'));
  const assemble = steps.findIndex(s => s.includes(assemblyCommand));
  const smoke = steps.findIndex(s => s.includes('./"${{ steps.name.outputs.asset }}" --version'));
  assert.ok(lipo >= 0 && bundle > lipo && assemble > bundle && smoke > assemble);
  for (const step of [steps[bundle], steps[assemble]]) {
    assert.ok(step.includes('CLODE_TJS: ${{ steps.fat.outputs.fat }}'));
  }
  assert.ok(steps[assemble].includes('CLODE_ASSET_NAME: ${{ steps.name.outputs.asset }}'));
});
