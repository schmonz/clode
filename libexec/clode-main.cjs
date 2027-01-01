'use strict';
// clode-main — the JS launcher spine. Ports bin/clode's main() control flow
// (bin/clode:549) faithfully, wiring the already-built sub-modules into a complete
// launcher. Entry is scripts/stage0.mjs (an ES5-safe prologue that dynamically
// import()s this and calls main()). This module runs on modern Node (>=
// scripts/stage0.mjs's inlined v20 floor); the prologue guarantees that before
// it loads us.
//
// THE SURFACE IS NOT HERE. Which verbs exist, what positional each takes, which
// flags, and every line of --help all live in ONE literal: libexec/cli-surface.cjs.
// This file is the part that DOES things — it asks cli-surface which verb argv named
// and then runs it. Before task 5 the two were the same thing (a 213-line if-chain
// over args[0], each branch documenting itself in prose), which is how `--target`
// came to mean one thing with --naude and another without it. Add a verb by adding a
// table entry and ONE branch below; never by adding help text.
//
// Dispatch order (exact, from main()):
//   1. parseArgv(args, surfaceFor(kind)) -> { verb, subject, tail, flags, rest }
//   2. --verbose (leading, table-declared)    -> CLODE_VERBOSE=1
//   3. resolve SELF / HERE / LIBEXEC / VERSION
//   4. the print-and-exit globals, in the order argv gave them (globalOrder):
//        --version             -> print "clode <VERSION>", exit 0
//        --help                -> print renderHelp(table), exit 0
//   5. no verb, or a positional the table rejects -> usage error, exit 2 (clode
//                                  BUILDS targets; it never runs Claude Code itself —
//                                  see clode-build.cjs / naude-entry.cjs for what DOES)
//   6. fetch <ingredient>       -> clodeUpdate / ensurePinnedNode, exit status
//   7. build <product>          -> check watch signals, then clodeBuild, exit status —
//                                  this is the ONE place upstream drift is checked
//   8. read-anthropic-tea-leaves -> clodeWatch(manual), exit 0
//   9. bootstrap                -> clodeBuild for the BUILDER; checkout entry only,
//                                  because the table it composes is the only one with
//                                  the verb (a shipped clode refuses it, from data)
//  10. install                  -> point ~/.local/bin/claude at clode (clode-launcher.cjs)
//  11. run [args...]            -> launch Claude Code with args (clode-launcher.cjs)
// Before all of it (step 0b), the two launches that are not clode's argv at all: clode
// invoked under the basename `claude`, and upstream's self-spawn wrapper handing clode an
// executable it launched. Both go straight to the launcher, ahead of the table.
//
// Pure Node stdlib + sibling .cjs requires (the sub-modules pull the ext-deps).

const fs = require('node:fs');
const path = require('node:path');

const update = require('./clode-update.cjs');
const watch = require('./clode-watch.cjs');
const { renderHelp, parseArgv, surfaceFor } = require('./cli-surface.cjs');

// THE BREAK (task 6): there is no legacy-spelling map here, and there is not meant to
// be one. `watch`, `build --naude`, `build --self`, bare `clode fetch` and `clode
// fetch <version>` are gone; each produces a GENERIC usage error, not a translation to
// the new form. The user's reasoning, adopted: with three verbs and four positionals
// the vocabulary is small enough that a usage message IS the mapping. Every in-repo
// caller moved in the same commit.

// clode's own help — RENDERED FROM THE TABLE, never written here. Kept as a named
// function because callers (and tests) ask for "clode's help at version V"; the text
// itself is cli-surface.cjs's job, so help and the accepted argv cannot drift apart
// (test/launcher/cli-surface.test.cjs asserts every table verb and subject appears). Ends with
// a trailing newline, like the heredoc it replaced.
// Whether a path is clode invoked under the name `claude` (`claude.exe` on Windows).
function isClaudeName(p) {
  const name = path.basename(String(p || '')).toLowerCase();
  return name === 'claude' || name === 'claude.exe';
}

function clodeHelp(version, kind) {
  return renderHelp(version, surfaceFor(kind || 'shipped'));
}

// main(argv, {self, kind}) — async because it awaits clodeUpdate/clodeWatch.
//
// `kind` is WHICH ENTRY POINT this is, and therefore which table: 'shipped' (the
// built clode binary — the default, and what the esbuilt bundle's own self-run below
// passes), 'checkout' (scripts/stage0.mjs), or 'private-lift' (export only). It is an
// argument rather than a sniff (no __dirname heuristic, no env var) because the entry
// point is the one thing that genuinely knows.
// The path clode-build.cjs's stageRelaunchArgv relaunches as a staging child: THIS entry,
// never whatever script happens to be process.argv[1] (a test file, in-process).
globalThis.__clodeEntry = __filename;

async function main(argv, opts = {}) {
  const env = process.env;
  const args = Array.isArray(argv) ? argv : [];

  // 0. A STAGING CHILD (clode-build.cjs's stageInChild): this process exists to run one
  //    extraction and end, so the memory it takes goes back to the OS with it. Read before
  //    argv — the parent relaunches this same entry with no arguments — and removed from
  //    the env first, so nothing this child spawns can mistake itself for one.
  if (env.CLODE_STAGE_REQUEST) {
    const reqPath = env.CLODE_STAGE_REQUEST;
    delete env.CLODE_STAGE_REQUEST;
    globalThis.__clodeStageChild = true; // the recursion stop stageInChild checks
    return process.exit(require('./clode-build.cjs').runStageRequest(reqPath));
  }

  // 0b. LAUNCH MODES, ahead of the table, because none of this argv is clode's (baude core,
  //     task 7: clode is the `claude` launcher again, reversing 2026-07-15's "clode never
  //     runs Claude Code"). Invoked as `claude` (the entry point passes the name it was run
  //     under as opts.invokedAs), every argument is Claude Code's, `--version` included.
  //     And CLAUDE_CODE_PROCESS_WRAPPER, which the launch sets to this entry, makes every
  //     upstream self-spawn arrive here as `<entry> /abs/path/to/claude ARGS`: an absolute
  //     path to an executable the launcher runs (clode-launcher.cjs's wrapperTarget says
  //     which). Anything else falls through to the table, where an argv clode does not own
  //     is still a usage error.
  //     SELF is this launcher's real path (symlink-resolved): what CLAUDE_CODE_PROCESS_WRAPPER
  //     and `clode install` point at, and what step 3 threads to clodeBuild and the watcher.
  let self = opts.self || __filename;
  try { self = fs.realpathSync(self); } catch { /* keep as-is */ }
  const launchCtx = () => Object.assign({}, opts.launch || {}, { env, self });
  if (isClaudeName(opts.invokedAs)) {
    return require('./clode-launcher.cjs').launch(args, launchCtx());
  }
  if (args.length && path.isAbsolute(args[0])) {
    let wrapped;
    try { wrapped = require('./clode-launcher.cjs').wrapperTarget(args[0], env) !== null; } catch { wrapped = true; }
    if (wrapped) return require('./clode-launcher.cjs').launch(args, launchCtx());
  }

  // Every line clode prints to a terminal fits it (term-wrap.cjs says why it is done here, once). A pipe is untouched.
  require('./term-wrap.cjs').installTermWrap(process.stderr);
  require('./term-wrap.cjs').installTermWrap(process.stdout);

  // 1. Match argv against the surface THIS entry point has. Everything below reads
  //    `cmd` — no branch here compares args[0] to a string, which is the whole point
  //    of the table.
  const kind = opts.kind === 'checkout' || (opts.kind === 'private-lift' && typeof opts.lift === 'function')
    ? opts.kind : 'shipped';
  const surface = surfaceFor(kind);
  const cmd = parseArgv(args, surface);

  // cmd.error is FATAL (step 5) unless the verb declares ownsArgv and the complaint is
  // flag-level: build and bootstrap hand cmd.rest to clode-build.cjs's parseBuildArgs,
  // which is imported rather than re-implemented, so there is ONE unknown-argument
  // message with ONE usage line, printed by the module whose argv it is. Every other
  // verb's contract is the table itself, so an argument it does not recognise is
  // refused here rather than silently ignored — which is what `clode fetch claude
  // --bogus` used to be.

  // 2. --verbose un-silences clode's progress chatter. A LEADING flag (the table's
  //    globals are leading-only): the old any-position stripping loop existed solely
  //    to keep it from colliding with Claude Code's argv under passthrough, and
  //    passthrough is gone.
  if (cmd.flags['--verbose']) env.CLODE_VERBOSE = '1';

  // 3. Resolve this launcher's real path + the shipped layout.
  //    clode-main lives in libexec/, so:
  //      LIBEXEC = CLODE_LIBEXEC | __dirname          (sh: $HERE/../libexec)
  //      ROOT    = resolve(__dirname, '..')           (the package root, sh: $HERE/..)
  //      HERE    = ROOT/bin                           (sh $HERE: the bin/ dir; HERE/.. = ROOT)
  //    SELF (resolved at step 0b) is threaded to clodeBuild + the watcher fire.
  const LIBEXEC = env.CLODE_LIBEXEC || __dirname;
  const ROOT = path.resolve(__dirname, '..');
  const HERE = path.join(ROOT, 'bin');

  // Version from the shipped VERSION file (command-sub strips trailing newlines).
  // The file wins in the npm/source layout; the esbuilt bundle/SEA can't find it
  // (__dirname is build/sea, not the package root), so it falls back to the version
  // esbuild injects via --define (undefined outside a bundle -> the typeof guard).
  let version = (typeof __CLODE_BUNDLE_VERSION__ !== 'undefined' && __CLODE_BUNDLE_VERSION__) || 'dev';
  try { version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').replace(/\n+$/, '') || version; } catch { /* keep injected/dev */ }

  // 4. The print-and-exit globals, acted on in the order ARGV gave them (parseArgv's
  //    globalOrder), which is the order the old first-arg-only dispatch effectively
  //    used: `clode --help --version` prints help, `clode --version --help` prints the
  //    version, and either beats a verb (`clode --version build` prints the version, as
  //    it always has). Nonsense argv, but it used to have an answer and it keeps the
  //    same one — a table-driven dispatch should not quietly re-decide such things.
  for (const flag of cmd.globalOrder) {
    if (flag === '--version') {
      process.stdout.write(`clode ${version}\n`);
      return process.exit(0);
    }
    if (flag === '--help') {
      process.stdout.write(clodeHelp(version, kind));
      return process.exit(0);
    }
  }

  // 5. Not a verb in this table, or a positional the table rejects: a usage error,
  //    exit 2, with the help under it. There is no default launch: `clode run`, the
  //    name `claude` and wrapper mode (step 0b) are the only ways clode runs Claude
  //    Code, so a bare `clode <argv it does not own>` stays a mistake rather than a
  //    guess at what was meant. This is also where
  //    every spelling task 6 removed lands, and why each gets a GENERIC message: the
  //    table says what exists, and with three verbs that is the whole mapping.
  // The verb's table entry (null when argv named no verb): what dispatch reads for
  // everything below, starting with whether the verb parses its own argv.
  const def = cmd.verb ? surface.verbs[cmd.verb] : null;
  // A bare `clode` is a request for orientation, not a mistake: brief usage on stdout, exit 0
  // (it printed "clode: unknown command ''" and all 82 lines of --help, exit 2, until 2026-11-25).
  if (!args.length) {
    process.stdout.write(renderHelp(version, surfaceFor(kind || 'shipped'), { brief: true }));
    return process.exit(0);
  }
  if (!cmd.verb || (cmd.error && !(cmd.errorKind === 'flag' && def.ownsArgv))) {
    process.stderr.write(`clode: ${cmd.error}\n`);
    process.stderr.write(clodeHelp(version, kind));
    return process.exit(2);
  }

  // The table says what a bare verb means; dispatch applies it. There is no other way
  // to name a product or an ingredient — the flags that used to (`--naude`, `--self`)
  // are gone, which is what makes `build quaude --naude` impossible rather than
  // merely discouraged: the positional is the only lever, and the flag is now an
  // unknown argument to the build parser.
  const subject = cmd.subject || def.defaultSubject;

  const node = env.CLODE_NODE || process.execPath;
  // Usage errors from a verb's OWN argv parser: same exit code as the table's (2),
  // because they are the same kind of mistake, and the module's message (which
  // carries its usage line) is the one printed.
  const usage = (message) => { process.stderr.write('clode: ' + message + '\n'); return process.exit(2); };

  // 6. `clode fetch <ingredient>`: fetch a build ingredient, then exit — no Node floor.
  //    `claude` is the upstream provider (the ~240MB binary quaude is built from);
  //    `node` is the PINNED NODE (clode-node.cjs) into the local store, so a later
  //    `clode build naude` can run without the user having Node installed.
  if (cmd.verb === 'fetch') {
    const target = cmd.flags['--target'];
    if (subject === 'node') {
      // The table's second positional belongs to `claude` alone (tail.only), and an
      // accepted-but-ignored argument is the same lie as an ignored flag. Checked
      // BEFORE any work, like every other argv complaint in this file.
      if (cmd.tail) {
        return usage(`fetch node takes no release argument, got '${cmd.tail}' — the pinned Node's version is clode's own pin, not a channel`);
      }
      // --target crosses HONESTLY here, with plumbing that already existed: the
      // pinned-node store is per-(version, platform, arch) precisely because a naude
      // cross-build fetches a Node for a machine that is not this one
      // (clode-node.cjs's nodeBinPath), so all --target has to do is name the pair.
      // A well-formed target with no Node (netbsd, …) is a loud refusal, not a
      // silent host fetch.
      let platform = process.platform;
      let arch = process.arch;
      if (target) {
        const nt = require('../scripts/canonical-name.cjs').targetToNode(target);
        if (!nt) {
          return usage(`fetch node --target: '${target}' is not a Node platform — there is no pinned Node for it (quaude is the product that targets it: clode build quaude --target ${target})`);
        }
        platform = nt.platform;
        arch = nt.arch;
      }
      const p = await require('./clode-node.cjs').ensurePinnedNode({
        env, platform, arch, log: (m) => process.stderr.write(m + '\n'),
      });
      process.stdout.write('clode: pinned node ready at ' + p + '\n');
      return process.exit(0);
    }
    // The OTHER ingredient still cannot cross, and says so rather than accepting a flag
    // it would ignore — but the REASON changed on 2026-09-20 and the message has to say
    // the true one. It used to be that the store had no platform axis at all
    // (providers/<version>/claude, keyed by version alone), so a foreign-OS fetch
    // OVERWROTE this machine's provider in place. Spec 2026-09-14 §7.1 gave the store that
    // axis: an entry is providers/<version>/<os>-<arch>/claude and a foreign carve now has
    // its own home, so it cannot displace anything.
    //
    // What is still missing is smaller and is a DECISION, not a defect: a fetch also
    // re-points `current`, which names a version and not a carve, and nobody has decided
    // what a foreign fetch should do with it (leave the active provider alone? refuse when
    // this host has no entry for that version?). Until that is settled, the deliberate
    // override is the honest door, and the refusal names it.
    if (target) {
      return usage(`fetch claude --target: the provider store keys entries by version x platform x arch (providers/<version>/<os>-<arch>/claude), so ${target}'s provider would not collide with this machine's — but a fetch also re-points 'current', which names a VERSION and not a carve, and what a foreign fetch should do with the active provider is undecided. Set CLODE_FETCH_PLATFORM to choose the upstream build deliberately; 'clode fetch node --target' is the ingredient that crosses.`);
    }
    // The declared second positional (SURFACE.verbs.fetch.tail): which upstream
    // release. Absent -> clodeUpdate resolves the configured channel, as before.
    const status = await update.clodeUpdate(cmd.tail, { env, libexec: LIBEXEC, here: HERE, node });
    return process.exit(status);
  }

  // 7. `clode build <product> [--out PATH]`: blobulate a standalone quaude binary, or
  //     a naude, on this machine. The PRODUCT is the positional, threaded to
  //     clodeBuild as `product` — not a flag in the argv it parses, which is what
  //     makes `build quaude --naude` an unknown argument instead of a naude.
  //     Builder namespace, not passthrough: Claude Code never sees this argv.
  if (cmd.verb === 'build') {
    const build = require('./clode-build.cjs');
    const buildArgs = cmd.rest;
    // Validate argv BEFORE anything else in this branch: a build that is
    // going to be REJECTED must not phone home or touch the cache. (Regression
    // fixed here: `clode build <bad-arg>` used to fire the watch trigger below
    // — spawning a detached network check and writing <cache>/clode/last-watch
    // — and only THEN discover the argv was invalid, i.e. a rejected command
    // mutated the user's cache anyway. parseBuildArgs is the SAME parser
    // clodeBuild itself uses — imported, not re-implemented, so there is one
    // unknown-arg contract, not two.)
    const parsed = build.parseBuildArgs(buildArgs, subject);
    if (parsed.error) return usage(parsed.error);
    // Upstream drift threatens our ability to repackage, so check when we
    // repackage. (This ran on every launch when clode was a runner; there is
    // no launch anymore, so `build` — the moment upstream drift actually
    // matters — is where the check moved.) `bootstrap` (step 10) builds the BUILDER,
    // which has no upstream bundle to drift and is release plumbing rather than a user
    // invocation, so it gets no watch trigger and never mind the network fetch inside
    // one — that is now a difference between two BRANCHES, not a flag this one tests.
    watch.clodeWatchBanner({ env });
    watch.clodeWatchMaybe({ env, self });
    const status = await build.clodeBuild(buildArgs, { env, libexec: LIBEXEC, here: HERE, version, self, product: subject });
    return process.exit(status);
  }

  // 8. `clode read-anthropic-tea-leaves`: one stateless update-signal cycle — it greps
  //    the changelog for phrases that bear on repackaging and INFERS Anthropic's
  //    direction of travel (warn-only, never authoritative, never downloads the
  //    binary). Prints a summary to stderr, then exits 0.
  if (cmd.verb === 'read-anthropic-tea-leaves') {
    await watch.clodeWatch('manual', { env, libexec: LIBEXEC, node });
    return process.exit(0);
  }

  if (cmd.verb === 'lift') {
    if (kind === 'private-lift' && !cmd.flags['--build'] && opts.liftBuild) {
      if (!path.isAbsolute(opts.liftBuild)) return usage('lift requires an absolute CLODE_LIFT_BUILD');
      cmd.flags['--build'] = opts.liftBuild;
    }
    if (kind === 'private-lift' && opts.liftInstalled &&
        !['--guest', '--map', '--work', '--out'].some(flag => flag in cmd.flags)) {
      const library = await opts.liftInstalled(cmd.flags);
      process.stdout.write(library + '\n');
      return;
    }
    for (const flag of ['--guest', '--map', '--build', '--work', '--out']) {
      if (!cmd.flags[flag]) return usage('lift requires ' + flag);
    }
    const library = await opts.lift(cmd.flags);
    process.stdout.write(library + '\n');
    return;
  }

  // 9. `node scripts/stage0.mjs bootstrap [--target P] [--out PATH]`: build clode
  //     ITSELF from this checkout. Checkout-only, and not because of a conditional
  //     here — the shipped table simply has no such verb (cli-surface.cjs's
  //     CHECKOUT_ONLY_VERBS), so a shipped clode says where bootstrap lives and exits
  //     2 at step 5. Every real caller is CI release plumbing (.github/actions/
  //     build-leg, .github/actions/cross-blobulate, .github/workflows/release.yml),
  //     which is why it takes no watch trigger: it repackages nothing of Anthropic's.
  if (cmd.verb === 'bootstrap') {
    const build = require('./clode-build.cjs');
    const parsed = build.parseBuildArgs(cmd.rest, 'clode');
    if (parsed.error) return usage(parsed.error);
    const status = await build.clodeBuild(cmd.rest, { env, libexec: LIBEXEC, here: HERE, version, self, product: 'clode' });
    return process.exit(status);
  }

  // 10. `clode install`: ~/.local/bin/claude becomes a symlink to this entry. It replaces
  //     only upstream's own link into versions/ or an earlier clode's; anything else is
  //     refused, exit 1, naming the path and what is there.
  if (cmd.verb === 'install') {
    const r = require('./clode-launcher.cjs').installClaudeLink({ env, self });
    (r.status ? process.stderr : process.stdout).write(r.message + '\n');
    return process.exit(r.status);
  }

  // 11. `clode run [args...]`: what `claude` does. The table hands everything after `run`
  //     over untouched (its passthrough), so `clode run --help` is Claude Code's help.
  if (cmd.verb === 'run') {
    return require('./clode-launcher.cjs').launch(cmd.rest, launchCtx());
  }

  // 12. `clode update`: update mode A. The channel's newest version into versions/ through
  //     the launcher's fetch, then prepared as a launch would prepare it.
  if (cmd.verb === 'update') {
    return process.exit(await require('./clode-launcher.cjs').runUpdate(launchCtx()));
  }

  // A verb the table declares and dispatch forgot to wire. Not reachable by argv —
  // only by editing the table and stopping halfway — so it says exactly that.
  process.stderr.write(`clode: internal error: no dispatch for the declared verb '${cmd.verb}'\n`);
  return process.exit(70);
}

// Self-run entry: when this module is the process's main module (the esbuilt
// bundle, or `node libexec/clode-main.cjs`), behave like scripts/stage0.mjs's
// prologue caller. Guarded so it does NOT run when scripts/stage0.mjs imports
// us and calls main() itself.
// Print-worthy rendering of a caught error. V8 stacks embed the `Error:
// message` header; QuickJS stacks are frames-only — printing e.stack alone
// there LOSES the message (v0.1.2 field report printed a bare wall of `at`
// lines). Prepend the message whenever the stack does not already carry it.
function formatError(e) {
  if (!e) return String(e);
  const stack = e.stack ? String(e.stack) : '';
  const msg = e.message ? String(e.message) : '';
  if (!stack) return msg || String(e);
  if (msg && stack.indexOf(msg) === -1) return (e.name || 'Error') + ': ' + msg + '\n' + stack;
  return stack;
}

// THE SELF-RUN SHAPE: SELF, clode's own arguments, and the name it was run under, for both
// ways clode runs.
//   Under an interpreter (`node libexec/clode-main.cjs`, or `node <the esbuilt bundle>`):
//     argv = [node, <this module>, ARGS]. process.execPath is node, which is not clode:
//     linking ~/.local/bin/claude to it, or handing it to upstream as
//     CLAUDE_CODE_PROCESS_WRAPPER, would run node on whatever followed (fix round 1, task 7
//     review). SELF is this module; the name is argv[1] (a `claude` symlink to the bundle).
//   As a single binary, SELF is process.execPath and the name is argv0. Its ARGS start at
//     argv[1] (argv = [clode, 'run', ...]), or at argv[2] when the runtime repeats the
//     executable in argv[1]. Which runtime does which is UNVERIFIED, so both are read.
//   The BLOBULATED clode (the shipped one, on the tjs engine): node-shim/loader.cjs presents
//     argv = [clode, <entry>, ARGS] as node would, where <entry> is the entry's path inside the
//     archive (/quaude/clode-main.bundle.cjs), the same string as this module's __filename. No
//     realpath resolves it (it is not a file), so it is matched as a string: SELF is
//     process.execPath, ARGS start at argv[2]. MEASURED 2026-12-22 (plan 2d Task 7, NetBSD
//     11.1 amd64): without this the archive path was clode's first argument, and the builder's
//     own --version smoke failed with "clode: unknown command '/quaude/clode-main.bundle.cjs'".
//     Its name is the engine's raw argv[0] (tjs.args[0], proc.rawArgv0), not argv0: the shim's
//     process.argv0 is always 'tjs' (MEASURED the same day: through a `claude` symlink,
//     tjs.args[0] "claude" and process.argv0 "tjs"; `claude -p hi` said "clode: unknown command
//     '-p'" until this read the raw name).
// Whether SELF is usable as the wrapper (an executable regular file) is clode-launcher.cjs's
// check, made where it is needed. proc is injectable (tests).
const tjsArgv0 = () => (typeof tjs !== 'undefined' && tjs && Array.isArray(tjs.args) ? tjs.args[0] : undefined);
function selfRunShape(proc = { argv: process.argv, argv0: process.argv0, rawArgv0: tjsArgv0(), execPath: process.execPath },
  entry = __filename) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  const second = proc.argv[1] ? real(proc.argv[1]) : null;
  if (second && second === real(entry)) {
    return { self: second, args: proc.argv.slice(2), invokedAs: isClaudeName(proc.argv0) ? proc.argv0 : proc.argv[1] };
  }
  if (!second && proc.argv[1] === entry) {
    return { self: proc.execPath, args: proc.argv.slice(2), invokedAs: proc.rawArgv0 || proc.argv0 };
  }
  const repeated = second && second === real(proc.execPath);
  return { self: proc.execPath, args: proc.argv.slice(repeated ? 2 : 1), invokedAs: proc.argv0 };
}

if (require.main === module) {
  // invokedAs: the name this process was run under, so a `claude` symlink to the bundle
  // launches. argv[1] when node runs this file; argv0 when a single binary does.
  const { self, args, invokedAs } = selfRunShape();
  async function runInstalled() {
    const entry = typeof tjs === 'undefined' ? [__filename] : [];
    const lift = () => require('../tools/lift/installed.cjs');
    if (!isClaudeName(invokedAs) && args.length === 2 && process.env.CLODE_LIFT_JOB &&
        (args[0] === '--lift-supervise' || args[0] === '--lift-worker')) {
      return lift().childRequest(args, entry, process.env.CLODE_LIFT_JOB);
    }
    return main(args, { self, invokedAs,
      get launch() { return lift().installed(process.env, entry); },
    });
  }
  runInstalled().catch((e) => {
    process.stderr.write('clode: ' + formatError(e) + '\n');
    process.exit(1);
  });
}

module.exports = { formatError, main, clodeHelp, selfRunShape };
