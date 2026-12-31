#!/usr/bin/env node
'use strict';
// extract-claude-js.cjs  <claude-native-binary>  <out-cli.cjs>
//
// JS port of libexec/extract-claude-js (the Python oracle). Produces
// byte-identical output. See that file for the full design rationale; this is a
// faithful 1:1 translation, function-for-function, using the latin1 round-trip
// (1 char == 1 byte) so byte regexes become latin1-string regexes.

const fs = require('node:fs');
const { carveBlocks } = require('./bundle-carve.cjs');
const { moduleMetaAssignments } = require('./module-meta.cjs');

// __doc__ equivalent: reproduced verbatim from the Python module docstring so the
// usage/error path prints identical text.
const DOC = `
extract-claude-js  <claude-native-binary>  <out-cli.cjs>

Pull the Claude Code JS bundle out of a Bun \`--compile\` standalone binary so it
can run under plain Node. Version-independent: it does NOT depend on hardcoded
offsets or the (private) Bun version — it searches for the Bun CJS entry marker
and carves the bundle up to the next NUL.

What it does:
  1. Find every Bun CJS module block:  \`// @bun ... @bun-cjs\n(function(exports,
     require, module, __filename, __dirname) {  ...body...  })\`  terminated by a
     NUL byte (minified JS has no raw NULs).
  2. Pick the block named entrypoints/cli.js — refuses to guess if not found.
  3. Strip the marker + CJS wrapper, leaving the bare module body.
  4. Rewrite \`import.meta\` (illegal in Node CJS) to a CJS-safe shim object.
  5. Prepend a prelude that installs the Bun-global shim and __import_meta.
  6. Verify the output before writing (rejects bad carves, removes partial output).

The result is \`require()\`-able / runnable by Node >=18.
`;

// Tokens that must appear in any legitimate Claude Code CLI bundle.
const SENTINELS = ['commander', '@anthropic-ai/claude-code'];

// The CLI entrypoint is ~17 MB; anything smaller is a bad carve.
// Only enforced by contentChecks()/main() — not by verify() — so unit tests on
// synthetic data still work.
const MIN_OUTPUT_BYTES = 1000000;

// sys.exit(str) equivalent: write the message + newline to stderr, exit 1.
function die(msg) {
  process.stderr.write(msg + '\n');
  process.exit(1);
}

// Select the cli.js entry block by name. A bundle with no entrypoints/cli.js
// block means the format changed — refuse to guess, so a bad carve never ships.
function pickEntry(blocks) {
  // Throws (rather than process.exit) so an in-process caller (clode-extract) can
  // catch a format change and fail loudly WITHOUT tearing down the launcher. main()
  // re-adds the 'error: ' prefix via die(), so the CLI's stderr + exit-1 is unchanged.
  if (!blocks.length) {
    throw new Error('no Bun @bun-cjs entry marker found — format may have changed');
  }
  const named = blocks.find((b) => (b.name || '').endsWith('entrypoints/cli.js'));
  if (named === undefined) {
    const bySize = blocks.reduce((a, b) => (b.size > a.size ? b : a));
    throw new Error('no block named entrypoints/cli.js; bundle format may have changed '
      + `(largest candidate was ${bySize.size} bytes). Refusing to guess.`);
  }
  return named;
}

// --- bundle-format diagnosis: name the change, still refuse to guess ----------
// clode carves ONE CommonJS module out of the Bun standalone module graph — the
// block introduced by `// @bun [@bytecode] @bun-cjs\n(function(exports, require,
// module, __filename, __dirname) {`, named `.../src/entrypoints/cli.js`. Through
// Claude Code 2.1.241 that module WAS the whole CLI (28,252,477 bytes on
// darwin-arm64 2.1.241; the graph held 15 modules and the entry was index 0).
//
// 2.1.243 changed the graph, not the anchors. Upstream turned on Bun code
// splitting + on-demand loading (2.1.243 changelog: "code is now loaded on demand
// instead of keeping the whole bundle resident"). The graph is now 1391 modules;
// 1383 of them are BARE ESM — `// @bun @bytecode\n` with NO CJS wrapper — wired
// together by `import{X as y}from"/$bunfs/root/chunk-<hash>.js"` and
// `await import("/$bunfs/root/chunk-<hash>.js")`. The entry
// (`/$bunfs/root/src/entrypoints/cli.js`, graph index 801) shrank to 19,931 bytes
// and is now almost nothing but imports; the ~35 MB of CLI lives in the chunks.
//
// carveBlocks's marker requires the CJS wrapper, so it finds nothing and pickEntry
// says "largest candidate was 665 bytes" — literally true, and misleading: it reads
// like a truncated carve when the real cause is a shape clode cannot represent as a
// single require()-able file AT ALL. Diagnose it explicitly and say so. This does
// NOT extract it: relinking ~1391 ESM modules into one CJS file needs a real linker
// (scope analysis, live bindings, dynamic import), and a textual approximation is
// exactly the wrong carve this file exists to refuse.
//
// Signals, measured on the real darwin-arm64 providers (2.1.241 -> 2.1.243):
//   `// @bun @bytecode\n` bare-ESM modules          1 -> 1383
//   quoted "/$bunfs/root/chunk-*.js" specifiers     0 -> 110101
//   from"/$bunfs/root/chunk-*.js" static imports    0 -> 12416
//   import("/$bunfs/root/chunk-*.js") dynamic       0 -> 1039
// The chunk specifier is the discriminator: 2.1.241 has ZERO of them, so this can
// only fire on a genuinely code-split graph. Both counts are required (>=2 modules
// AND >=1 specifier) so a lone stray marker can never trip it.
const ESM_MODULE_MARKER = /\/\/ @bun @bytecode\n/g;
// THE VIRTUAL-FS PREFIX DIFFERS BY PLATFORM. A POSIX-built Claude Code names its modules
// /$bunfs/root/chunk-*.js; a WINDOWS-built one uses B:/~BUN/root/chunk-*.js — a
// drive-letter path. Measured from a real windows-amd64 leg. Anything that hardcodes
// /$bunfs/ is POSIX-only by construction, and here that would mean telling a Windows user
// their bundle contains zero modules — the least useful moment to be wrong.
// The Bun virtual-filesystem root, BOTH shapes. A POSIX-built provider names its
// modules `/$bunfs/root/...`; a WINDOWS-built one names them `B:/~BUN/root/...`.
// Exported because tests kept re-deriving the POSIX half alone and then passing on
// every platform that has no Windows provider to check them against — see
// test/build/bun-graph.test.cjs, whose real-provider assertions were `/$bunfs`-only until
// 2026-09-03 and only failed once CI's Windows job finally had a provider installed.
const BUNFS = '(?:\\/\\$bunfs|[A-Za-z]:\\/~BUN)\\/root';
const ESM_CHUNK_SPEC = new RegExp('"' + BUNFS + '\\/chunk-[A-Za-z0-9]+\\.js"', 'g');
const ESM_STATIC_IMPORT = new RegExp('from"' + BUNFS + '\\/chunk-[A-Za-z0-9]+\\.js"', 'g');
const ESM_DYNAMIC_IMPORT = new RegExp('import\\("' + BUNFS + '\\/chunk-[A-Za-z0-9]+\\.js"\\)', 'g');
// The entry chunk carries an unminified `// Version: x.y.z` line; naming the
// version in the error is what turns "format changed" into a reportable fact.
// Exported (not just used here): test/shim/node-shim-wall-tripwires.test.cjs reuses this
// SAME marker to read a staged carve's version straight out of graph.json's own
// content, without spawning the binary — see that file's determineResolvedVersion().
const BUNDLE_VERSION = /\/\/ Version: ([0-9][0-9A-Za-z.+-]{0,30})\n/;

function countMatches(re, data) {
  let n = 0;
  // Fresh lastIndex per call: these are module-level `g` regexes.
  re.lastIndex = 0;
  while (re.exec(data) !== null) n += 1;
  re.lastIndex = 0;
  return n;
}

// Describe a Bun module graph clode cannot carve, or null when the shape is not
// recognized (caller then reports the generic format-change error unchanged).
// Only called on the failure path, so its extra passes over the binary cost
// nothing in the normal case.
function describeBundleFormat(data) {
  const modules = countMatches(ESM_MODULE_MARKER, data);
  const specs = countMatches(ESM_CHUNK_SPEC, data);
  if (modules < 2 || specs < 1) return null;
  const ver = data.match(BUNDLE_VERSION);
  return 'what changed: this is a Bun CODE-SPLIT ESM bundle'
    + (ver ? ` (Claude Code ${ver[1]})` : '')
    + ` — ${modules} bare \`// @bun @bytecode\` modules wired by `
    + `${countMatches(ESM_STATIC_IMPORT, data)} static \`from"/$bunfs/root/chunk-*.js"\` `
    + `imports and ${countMatches(ESM_DYNAMIC_IMPORT, data)} dynamic \`import(...)\` calls, `
    + 'with NO CommonJS entry module. Up to 2.1.241 the whole CLI was ONE @bun-cjs '
    + 'module clode could carve into a single require()-able cli.cjs; here the entry '
    + 'is ~20 KB of imports and the CLI lives in the chunks. Carving any one block '
    + 'would produce a bundle that boots and then dies at the first missing chunk, so '
    + 'clode does not. This shape needs an ESM relinker, not a carve.';
}

// --- KEYCHAIN CAPABILITY: is the host's security(1) one upstream can drive? -----------------
// On darwin upstream keeps the login in the macOS keychain through security(1), and it needs
// exactly these from that tool (every spelling measured in the 2.1.332 darwin carve):
//   find-generic-password -a <acct> -w -s <svc>      every read (-w: print only the secret)
//   add-generic-password -U -a <acct> -s <svc> -X    every write, sent on `security -i` stdin
//                                                    (-w instead of -X for an oversized item)
//   delete-generic-password -a <acct> -s <svc>       logout, and clearing a stale item
// Every verb and option the carve passes must be in __clodeKeychainNeeds, and
// test/ci/keychain-capability.test.cjs's guard reads the carve to hold that true.
// Mac OS X 10.4's security(1) has none of -w, -U, -X or delete-generic-password (measured on a
// 10.4.11 VM, quaude 2.1.332): every read exits 2, upstream counts exit 2 as a transient read
// failure, its write path then refuses to write over a store it could not read, and login ends
// "Couldn't save your login. If your Mac's keychain is locked..." with nothing saved anywhere.
// A security(1) that lacks any of those makes the keychain UNUSABLE, and the darwin store
// selection (patchKeychainCapability, below) then takes upstream's own plaintext store —
// ~/.claude/.credentials.json, 0600 — exactly as Linux does.
//
// DECIDED BY CAPABILITY, NOT BY OS VERSION: the tool is asked, once per process, for its own
// usage of those three verbs (`-h` on each, one `security -i` spawn, which is itself how
// upstream writes) and every option upstream passes must be in the answer. `-h` touches no
// keychain, so a LOCKED keychain on a capable Mac cannot read as incapable. Anything that is
// not an answer — no security on PATH, a spawn error, a signal or timeout, empty output —
// keeps upstream's keychain path untouched: only a usage text that is missing a verb or an
// option downgrades to plaintext. Carried as text (not Function#toString) because clode itself
// runs as bytecode under tjs, where function source is not kept.
const KEYCHAIN_PRELUDE = String.raw`// security(1) capability for upstream's keychain store (extract-claude-js KEYCHAIN_PRELUDE).
globalThis.__clodeKeychainNeeds = {
  'find-generic-password': ['-a', '-s', '-w'],
  'add-generic-password': ['-a', '-s', '-U', '-w', '-X'],
  'delete-generic-password': ['-a', '-s'],
};
globalThis.__clodeKeychainVerdict = function (text) {
  var need = globalThis.__clodeKeychainNeeds;
  text = String(text || '');
  if (!/\S/.test(text)) return { usable: true, missing: [], why: 'no answer' };
  var names = Object.keys(need), at = {};
  names.forEach(function (n) {
    var m = new RegExp('(^|[^\\w-])' + n + '(?![\\w-])', 'm').exec(text);
    at[n] = m ? m.index + m[1].length : -1;
  });
  var missing = [];
  names.forEach(function (n) {
    if (at[n] < 0) { missing.push(n); return; }
    var end = text.length;
    names.forEach(function (o) { if (o !== n && at[o] > at[n] && at[o] < end) end = at[o]; });
    var section = text.slice(at[n], end);
    need[n].forEach(function (opt) {
      if (!new RegExp('(^|[\\s\\[|])' + opt + '(?![\\w-])', 'm').test(section)) missing.push(n + ' ' + opt);
    });
  });
  return { usable: missing.length === 0, missing: missing, why: missing.length ? 'missing' : 'all present' };
};
globalThis.__clodeKeychainUsable = (function () {
  var verdict;
  return function () {
    if (verdict !== undefined) return verdict;
    verdict = true;
    try {
      var r = require('child_process').spawnSync('security', ['-i'], {
        input: 'find-generic-password -h\nadd-generic-password -h\ndelete-generic-password -h\n',
        encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
      });
      if (r && !r.error && typeof r.status === 'number') {
        verdict = globalThis.__clodeKeychainVerdict(String(r.stdout || '') + '\n' + String(r.stderr || '')).usable;
      }
    } catch (e) { /* inconclusive: keep upstream's keychain path */ }
    return verdict;
  };
})();
`;

const PRELUDE =
`// ---- mavericks node-host prelude (auto-generated) ----
globalThis.Bun = globalThis.Bun || require(__dirname + '/bun-shim.cjs');
const __import_meta = {
  url: require('url').pathToFileURL(__filename).href,
  dirname: __dirname,
  filename: __filename,
  env: process.env,
  main: require.main === module,
  resolve: (s) => require('url').pathToFileURL(require.resolve(s)).href,
};
// clode's in-app autoupdater is patched (below) to CHECK for a newer upstream
// Claude Code and notify — never install/rebuild (a built target may run where
// no clode exists). This resolves the three-state check and returns the bundle's
// {wasUpdated,latestVersion,lockFailed} shape with wasUpdated ALWAYS false, plus
// a __clodeState tag the notice patch reads.
globalThis.__clodeCheckUpdate = function (current) {
  var chk = require(__dirname + '/target-update-check.cjs');
  // Bun.semver.order is what upstream's own updater asks; without it, the one version order (version-compare.cjs,
  // bun-shim's companion beside this file), never a string compare ('2.1.9' > '2.1.10').
  var semverOrder = (globalThis.Bun && globalThis.Bun.semver && globalThis.Bun.semver.order)
    ? globalThis.Bun.semver.order : require(__dirname + '/version-compare.cjs').compareVersions;
  return chk.checkUpdate({ current: current, env: process.env, semverOrder: semverOrder })
    .then(function (r) {
      return { wasUpdated: false,
        latestVersion: r.state === 'newer' ? r.latest : null,
        lockFailed: false, __clodeState: r.state };
    })
    .catch(function () { return { wasUpdated: false, latestVersion: null, lockFailed: false, __clodeState: 'unknown' }; });
};
` + KEYCHAIN_PRELUDE + `// ------------------------------------------------------
`;

// --- doctor installation-warnings contribution -------------------------------
// Contribute clode's applet-skew findings as NATIVE Claude "Installation warnings"
// data, rather than grafting our own /doctor section. The doctor diagnostics
// builder returns an object `{installationType:…,warnings:L,packageManager:…,…}`
// where `L` is the warnings array the "Installation warnings" section renders (each
// {issue,fix} -> an `issue` line + a `fix` line). We splice a contribution that
// pushes one {issue,fix} per skew finding onto L, just before that return.
//
// Anchor: `return{installationType:` is a UNIQUE, unminified marker (object keys are
// not minified); the bounded `.{0,400}?` skips the intervening fields (incl. the
// autoUpdates arrow's own `return`) to capture the warnings var from `,warnings:<id>,
// packageManager:`. Same fail-loud contract as the other doctor patches: inject only
// on an exactly-once match; never brick /doctor (skew still warns on stderr).
//
// The remedy (`fix`) is the applet-specific one bun-shim records on each finding
// (`s.fix`), so the /doctor advice matches the stderr advice exactly (e.g. bfs's
// "install bfs >= 3.3 built with Oniguruma ..."). A generic CLODE_<APPLET> hint is
// the fallback if an older shim recorded a finding without `s.fix`.
//
// The 400 cap is ~2x the real-bundle gap (~210 chars between installationType: and
// ,warnings:); a future Claude that grows past it fails the exactly-once match
// (caught by inspect-claude-bundle --strict), never silently mis-injects.
const INSTALL_WARNINGS =
  /return\{installationType:.{0,400}?,warnings:(?<arr>[A-Za-z0-9_$]{1,6}),packageManager:/gs;

// JS spliced before the diagnostics return, two steps in order:
//   1. EAGER ensure, in TWO steps, because one is provably not enough. First await
//      the snapshot bridge (globalThis.__clodeEnsureSnapshot, exposed by
//      patchSnapshotBridge below) to START snapshot generation. Then await
//      globalThis.__clodeAwaitSkewProbe (bun-shim), which resolves when the skew
//      probe has actually RUN — because upstream's shell-provider builder kicks the
//      snapshot off and returns the descriptor without awaiting it. MEASURED on a
//      real quaude built from 2.1.245: with only step one, `await bridge()` resolved
//      7ms in and read ZERO findings, and the probe's stderr line landed after. Both
//      steps are guarded and try/caught, and the second is bounded inside the shim,
//      so a missing bridge, a missing shim signal, or a session that never generates
//      a snapshot degrades to today's lazy behaviour rather than stalling. This is
//      what makes the skew visible on the FIRST open of every warnings-rendering
//      surface (the /doctor screen on <=2.1.204; `claude doctor` terminal and the
//      /status warnings list on 2.1.205+), not only after the first shell command.
//      Guarded + try/caught: a missing bridge or a failed generation degrades to
//      today's lazy behavior, never breaks diagnostics. Legal `await`: the splice
//      point is the top level of the (always-async) diagnostics builder — the
//      anchor's `return{...}` sits directly inside `async function ...({probeKeychain...`
//      (verified on 2.1.203/204/205; the functional tests in
//      test/build/extract-hooks.test.cjs run the spliced builder for real).
//   2. Defensively push each clode skew finding onto the warnings array `arr`.
//      Safe by construction: bun-shim always records `name`, `applet`, and `why`
//      as strings (CLODE_SHADOWS), so the string operations below are always
//      valid. A finding that is not a rejection (a shadow whose flags could not be
//      read) carries its own `issue` line, used instead. A no-op when there is no skew.
// The forEach callback param is deliberately UN-MINIFIABLE (>6 chars): since
// 2.1.203 the warnings array minifies to `s`, and a 1-6-char param (the old code
// used `s`) can shadow it — `s.push` then hits the finding object and throws.
function _skewContribution(arr) {
  return (
    'if(globalThis.__clodeEnsureSnapshot)try{await globalThis.__clodeEnsureSnapshot()}catch(__clodeErr){};'
    + 'if(globalThis.__clodeEnsureSnapshot&&globalThis.__clodeAwaitSkewProbe)'
    + 'try{await globalThis.__clodeAwaitSkewProbe()}catch(__clodeProbeErr){};'
    + 'globalThis.__clodeDoctor&&globalThis.__clodeDoctor.appletSkew&&'
    + 'globalThis.__clodeDoctor.appletSkew.forEach(function(__clodeSkw){' + arr + '.push({'
    + 'issue:__clodeSkw.issue||("host "+__clodeSkw.applet+" rejects flags clode\\u2019s bundled /"+__clodeSkw.name+" uses \\u2014 "+__clodeSkw.why),'
    + 'fix:__clodeSkw.fix||("set CLODE_"+__clodeSkw.applet.toUpperCase()+" to a compatible "+__clodeSkw.applet)'
    + '})});'
  );
}

// Splice the skew contribution before the doctor diagnostics return. Returns
// [newBody, applied]; applied is false (body unchanged) unless the anchor matches
// exactly once.
function patchDoctorWarnings(body) {
  const m = [...body.matchAll(INSTALL_WARNINGS)];
  if (m.length !== 1) return [body, false];
  const inject = _skewContribution(m[0].groups.arr);
  const cut = m[0].index;
  return [body.slice(0, cut) + inject + body.slice(cut), true];
}

// --- eager-snapshot bridge ----------------------------------------------------
// Make the applet-skew findings show on the FIRST open of a warnings surface, not
// only after a shell command. The skew probe (bun-shim's warnAppletSkew) runs when
// Claude generates its shell snapshot, which Claude does lazily on first Bash use —
// so a fresh /doctor (or /status, or `claude doctor`) is empty. We can't probe
// eagerly without the snapshot: the embedded flags are built dynamically
// (ARGV0=${...} "$_cc_bin" -S dfs ...), so they only exist once the snapshot script
// is generated.
//
// One anchor, best-effort + fail-loud: SNAPSHOT_GEN — the GENERATOR
// `async function G(){let h=await S();return{provider:await I(h)}}` (<=2.1.241) or
// `async function G(v){let h=await S();return{provider:await I(h,{storageV5:v})}}`
// (2.1.243+). Expose it as globalThis.__clodeEnsureSnapshot, set when its
// (eagerly-initialized) module body runs. The CONSUMER of the bridge is the
// _skewContribution splice above: the diagnostics builder awaits the bridge before
// reading findings, so generation (and the probe) completes before any surface
// renders warnings.
//
// WHY THE GENERATOR AND NOT ITS MEMOIZING WRAPPER. Right beside the generator sits
// `function W(v){return S.shellConfig??=G(v),S.shellConfig}` — the wrapper every
// upstream caller actually uses, memoized on a module-level slot. Pinning THAT
// would look tidier (one snapshot instead of two) and would be wrong: the bridge
// has no storageV5 to pass, so a pre-warm through the wrapper would plant a
// storageV5-less shellConfig in the memo and the app would then use OUR snapshot
// for the rest of the session. MEASURED on 2.1.245 (chunk-ctcq7phx.js): storageV5
// reaches the snapshot script through exactly one path — `P(shell, storageV5)`
// feeds it to the plugin-bin-path lookup and appends the result to the snapshot's
// `export PATH=`. Nothing else reads it; the rg/find/grep/pkill shadow snippets
// (the ONLY thing clode's skew probe looks at) are built from no-argument helpers.
// So wrapper-pinning trades "the probe fires early" for "plugin bin dirs may go
// missing from the PATH of every Bash command in the session" — a silent fidelity
// divergence, which is the one thing this repo will not buy convenience with.
// Pinning the generator keeps the pre-warm a THROWAWAY: `??=` still sees an unset
// slot, the app builds its own shellConfig from its own storageV5, and clode's
// snapshot is generated, probed, and unlinked at exit. That is also exactly the
// semantics this hook shipped with through 2.1.241, where the generator took no
// argument and the wrapper memoized just the same — so this is a diff-REDUCING
// re-pin, not a new design.
//
// Cost of the throwaway: one extra `$SHELL -c -l` at the moment a warnings surface
// first renders (not at every startup — the diagnostics builder is only reached by
// /status, `claude doctor`, and the <=2.1.204 /doctor screen).
//
// HISTORY: through 2.1.204 a second anchor (DOCTOR_LOAD) chained the ensure-step
// onto the /doctor command's `load:()=>Promise.resolve().then(...)`. Upstream
// 2.1.205 reworked /doctor into a prompt-driven agent command
// (`{name:"doctor",aliases:["checkup"],...,async getPromptForCommand...}`) with no
// load site, killing that anchor — the SECOND upstream rework in this area. Riding
// the diagnostics builder instead (a) needs NO doctor-command-shaped anchor at
// all, and (b) covers every surface that renders the builder's warnings, per
// version: the /doctor screen (<=2.1.204), `claude doctor` terminal + the /status
// warnings list (2.1.205+). The 2.1.205 /doctor agent itself gathers install data
// by running its own shell checks and never reads the builder, so it cannot render
// clode's findings on any design; /status and `claude doctor` carry them instead
// (and the stderr warning at snapshot time remains the always-on source of truth).
//
// If the bridge is unset when a surface opens (generator module not yet
// initialized), the builder's ensure-step is a no-op and that surface falls back
// to lazy behavior — no regression.
//
// Short minified-id bounds ({1,6}) keep the anchor a tight linear scan over
// minified names without matching across unrelated code. `arg` is {0,6} so the
// SAME anchor covers the pre-2.1.243 no-argument generator and the 2.1.243+
// one-argument one; the storageV5 tail is optional AND back-referenced to `arg`,
// so it can only match the generator that threads its own parameter through — an
// arbitrary `{storageV5:x}` in some other function will not do.
//
// THE THIRD SHAPE (2.1.278), which is why this was re-pinned on 2026-09-21 after
// upstream-drift.yml had been red for five days with
// `snapshot_generator_present = false`. Upstream stopped threading storageV5 into
// the snapshot builder directly and now derives the PLUGIN BIN PATHS from it first:
//
//   <=2.1.241  async function G(){let h=await S();return{provider:await I(h)}}
//   2.1.243+   async function G(v){let h=await S();return{provider:await I(h,{storageV5:v})}}
//   2.1.278    async function G(v){let h=await S(),p=await D(v);
//                return{provider:await I(h,{pluginBinPaths:p}),pluginBinPaths:p}}
//
// So the optional second `let` binding and the optional `,pluginBinPaths:` tail are
// added, and the object passed to the builder becomes an ALTERNATION of the two
// tails we have measured. Both halves stay back-referenced — `D(\k<arg>)` must be
// fed the generator's OWN parameter and the tail must name the binding that second
// await produced — so the anchor still cannot drift onto some other async function
// that merely returns a `provider`. VERIFIED to match exactly once against the real
// darwin-arm64 bundles for 2.1.251 (the pin until 2026-09-26), 2.1.257 and 2.1.278;
// the fixtures in test/fixtures/doctor/ are byte slices of the first and last of
// those, so this claim is a standing test rather than a note.
//
// THE THROWAWAY ARGUMENT SURVIVES THE NEW SHAPE, which is the half worth checking.
// The bridge still calls with no arguments, so on 2.1.278 `v` is undefined and the
// plugin-bin-path read runs as `D(undefined)` — and upstream's own `D` is
// `try{return await L(v)}catch{…warn…;return[]}`, so the worst case is OUR throwaway
// snapshot missing plugin bin dirs, with upstream's own warn line saying so. The
// memoizing wrapper (`function W(e,v){return e.shellConfig??=G(v),e.shellConfig}`)
// is still NOT what we expose, so the app's own first call still builds its own
// shellConfig from its own storageV5 and uses that for the session. Exactly the
// trade documented above, one upstream shape later.
const SNAPSHOT_GEN =
  /async function (?<gen>[A-Za-z0-9_$]{1,6})\((?<arg>[A-Za-z0-9_$]{0,6})\)\{let (?<h>[A-Za-z0-9_$]{1,6})=await [A-Za-z0-9_$]{1,6}\(\)(?:,(?<paths>[A-Za-z0-9_$]{1,6})=await [A-Za-z0-9_$]{1,6}\(\k<arg>\))?;return\{provider:await [A-Za-z0-9_$]{1,6}\(\k<h>(?:,\{(?:storageV5:\k<arg>|pluginBinPaths:\k<paths>)\})?\)(?:,pluginBinPaths:\k<paths>)?\}\}/g;

// THE FOURTH SHAPE (measured at 2.1.330; 2.1.283 is the third), which had upstream-drift.yml
// reporting `snapshot_generator_present = false` from 2026-10-23. Upstream now starts the bash
// snapshot AHEAD of the first command (a "head start", xgi() at 2.1.330), and the generator
// takes the session's SHELL STATE as its first parameter to record whether that happened:
//
//   async function BPi(e,o){let r=e.snapshotStartedAheadAt!==null,
//     g=Lv().snapshotSettled?"rebuild":e.snapshotHeadStartSkip??"other";
//     e.snapshotHeadStartSkip=null;let h=await cRi(e),y=await GNo(o);
//     return{provider:await iNo(h,{pluginBinPaths:y,startedAhead:r,headStartSkip:g}),pluginBinPaths:y}}
//   function qNo(e,o){return e.shellConfig??=BPi(e,o),e.shellConfig}     (the memo, on that state)
//
// `e` is the session's one shell-state object (a class whose instance fields start null:
// shellConfig, snapshotStartedAheadAt, snapshotHeadStartSkip, bashToolShellPath, ...). Calling
// the generator with no arguments, as the bridge did, would throw on `e.snapshotStartedAheadAt`.
// Passing the SESSION's state would be the wrapper-pinning mistake above by another door: the
// generator writes `e.snapshotHeadStartSkip=null` and cRi(e) memoizes the bash path on it, so a
// pre-warm would consume the session's head-start bookkeeping. So the bridge hands the generator
// a FRESH state, the two fields the anchor sees it read set as the class initialises them (null),
// and the throwaway stays a throwaway: the session's state, its memo and its head start are
// untouched, and our snapshot reports `startedAhead:false` like any snapshot not started ahead.
// cRi(fresh) resolves the bash path into the fresh object (`??=` on an absent field, as on null).
// The state and plugin-path bindings are back-referenced, so the anchor cannot drift onto another
// async function that merely returns a provider.
const SNAPSHOT_GEN_STATE =
  /async function (?<gen>[A-Za-z0-9_$]{1,6})\((?<state>[A-Za-z0-9_$]{1,6}),(?<arg>[A-Za-z0-9_$]{1,6})\)\{let (?<ahead>[A-Za-z0-9_$]{1,6})=\k<state>\.snapshotStartedAheadAt!==null,(?<skip>[A-Za-z0-9_$]{1,6})=[A-Za-z0-9_$]{1,6}\(\)\.snapshotSettled\?"rebuild":\k<state>\.snapshotHeadStartSkip\?\?"other";\k<state>\.snapshotHeadStartSkip=null;let (?<h>[A-Za-z0-9_$]{1,6})=await [A-Za-z0-9_$]{1,6}\(\k<state>\),(?<paths>[A-Za-z0-9_$]{1,6})=await [A-Za-z0-9_$]{1,6}\(\k<arg>\);return\{provider:await [A-Za-z0-9_$]{1,6}\(\k<h>,\{pluginBinPaths:\k<paths>,startedAhead:\k<ahead>,headStartSkip:\k<skip>\}\),pluginBinPaths:\k<paths>\}\}/g;

// EVERY GENERATOR SHAPE, newest first; the first whose anchor matches exactly once wins.
// libexec/inspect-claude-bundle.cjs's gate reads THIS (snapshotGeneratorSite) rather than
// restating the regexes, as it does for Remote Control.
const SNAPSHOT_GEN_SHAPES = [
  { name: 'shell-state (2.1.330)', anchor: SNAPSHOT_GEN_STATE,
    expose: (g) => 'globalThis.__clodeEnsureSnapshot=()=>' + g.gen
      + '({snapshotStartedAheadAt:null,snapshotHeadStartSkip:null});' },
  { name: 'no-arg / storageV5 / pluginBinPaths (<=2.1.283)', anchor: SNAPSHOT_GEN,
    expose: (g) => 'globalThis.__clodeEnsureSnapshot=' + g.gen + ';' },
];

function snapshotGeneratorSite(body) {
  for (const shape of SNAPSHOT_GEN_SHAPES) {
    const hits = [...body.matchAll(shape.anchor)];
    if (hits.length === 1) return { shape, match: hits[0] };
  }
  return null;
}

// Expose the snapshot generator as globalThis.__clodeEnsureSnapshot (the bridge
// the _skewContribution splice awaits). The bridge is called with no arguments, so
// on 2.1.243+ the generator sees storageV5 === undefined; see the comment above for
// why that is the correct trade (and MEASURED on a real 2.1.245 quaude: upstream's
// own first call on a plain session passes undefined too). Returns [body, applied];
// applied is false (body unchanged) unless the anchor matches exactly once.
function patchSnapshotBridge(body) {
  const site = snapshotGeneratorSite(body);
  if (!site) return [body, false];
  const g = site.match;
  const gEnd = g.index + g[0].length;
  return [body.slice(0, gEnd) + site.shape.expose(g.groups) + body.slice(gEnd), true];
}

// --- Remote Control honest gate-off under quaude -----------------------------
// Remote Control opens a `ws`/WebSocket bridge. Under tjs the ws stack can't load
// (the tjs runtime lacks the WebSocket transport `ws` module). An earlier
// node:stream .prototype TypeError is now fixed at the root, leaving `ws`
// absence as the only reason this gate persists). The bundle already has a graceful path: cBo() returns
// a reason string, Vei() renders it and never enables the bridge. We make cBo()
// return a quaude-specific reason when globalThis.__clodeWsUnavailable is set
// (bun-shim.cjs), so the crashing module never loads and the session survives.
//
// Anchor: the availability gate itself (formerly cBo, an inline
// `if(<fn>())return"...api.anthropic.com."`). Upstream (2.1.207-era) hoisted the
// api.anthropic.com reason into a `var mbr=...` returned by a helper, so that
// inline literal is gone; the gate is now a minified `async function X(){ ... }`
// that returns null when Remote Control IS available or a reason string when not.
// We pin it by its stable opening — `if(..())return null` (available), then the
// first-party helper return, then the STABLE English "not available inside a cloud
// session" literal — with minified-id wildcards (same style as the autoupdater
// anchor). `pre` captures `async function X(){`; we splice the gate-off as the
// function's FIRST statement so __clodeWsUnavailable wins before ANY available
// (`return null`) path is reached. Same exactly-once + fail-loud contract as the
// other patches; the strict gate lives in inspect-claude-bundle.cjs.
const RC_NOTICE =
  'Remote Control isn\\u2019t available in quaude yet \\u2014 its engine has no WebSocket transport.';
const REMOTE_CONTROL_GATE_ANCHOR =
  /(?<pre>async function [A-Za-z0-9_$]{1,8}\(\)\{)if\([A-Za-z0-9_$]{1,8}\(\)\)return null;if\(!?[A-Za-z0-9_$]{1,8}\(\)\)return [A-Za-z0-9_$]{1,8}\(\);if\([A-Za-z0-9_$]{1,8}\(\)\)return"Remote Control is not available inside a cloud session\."/g;
// Old shape (<=2.1.218): the api.anthropic.com reason was returned inline behind
// its own `if(<fn>())` guard; splice in front of that guard. Kept so clode still
// gates Remote Control on the last old-shape releases (same multi-shape support
// as patchDoctorWarnings's 2.1.179/2.1.205 anchors).
const REMOTE_CONTROL_INLINE_ANCHOR =
  /if\(!?[A-Za-z0-9_$]{1,8}\(\)\)return"Remote Control is only available when using Claude via api\.anthropic\.com\."/g;
// Wrapped shape (seen 2.1.270..2.1.280): the SAME async gate, but upstream hoisted a local
// `var i=(e)=>({reason:e,orgPolicyDenied:!1})` and every reason now returns i(...) —
// so the gate yields null (available) or an OBJECT, never a bare string. The
// consumers moved with it: `(await gate())?.reason ?? null` and
// `if(C.orgPolicyDenied)…{message:C.reason}`. That makes the injected VALUE part of
// the anchor's contract, not a detail: a bare-string gate-off here is truthy with an
// undefined `.reason`, so the notice vanishes and Remote Control reads as AVAILABLE —
// the exact silent no-op this hook exists to prevent. Hence a third shape with its
// own injection rather than a widened regex over one.
const REMOTE_CONTROL_WRAPPED_ANCHOR =
  /(?<pre>async function [A-Za-z0-9_$]{1,8}\(\)\{)if\([A-Za-z0-9_$]{1,8}\(\)\)return null;if\(!?[A-Za-z0-9_$]{1,8}\(\)\)return [A-Za-z0-9_$]{1,8}\([A-Za-z0-9_$]{1,8}\(\)\);if\([A-Za-z0-9_$]{1,8}\(\)\)return [A-Za-z0-9_$]{1,8}\("Remote Control is not available inside a cloud session\."\)/g;

// 2.1.281+ shape (measured: 2.1.280 is still the wrapped one): the helper gained a FIRST
// parameter, a machine code, and a field to carry it —
// `var i=(e,o)=>({reason:o,code:e,orgPolicyDenied:!1})`, called as
// `i("cloud_session","Remote Control is not available inside a cloud session.")` — so the
// wrapped anchor's one-argument `i("…")` never matches again. The consumers read `.reason`
// and `.orgPolicyDenied` as before, and the `claude remote-control` entry now also sends
// `.code` as telemetry's `error_code`.
//
// THIS ANCHOR PINS THE HELPER'S DEFINITION, which the older ones do not. The injection is an
// object LITERAL, and it is right only while it has exactly the fields upstream's own helper
// gives every other reason — 2.1.281 is precisely upstream adding one. Pinning the helper
// (field set, and which parameter is the code) means the next field upstream adds is a named
// drift-check red, not an injected object that silently lacks what the next consumer reads.
// `code` is ours and says what is true: this engine has no WebSocket transport. It matches
// the pattern upstream's telemetry keeps (/^[A-Za-z][A-Za-z0-9_-]{0,63}$/), so it is recorded
// as itself and not as "nonconforming".
const REMOTE_CONTROL_CODED_ANCHOR =
  /(?<pre>var (?<wrap>[A-Za-z0-9_$]{1,8})=\((?<code>[A-Za-z0-9_$]{1,8}),(?<reason>[A-Za-z0-9_$]{1,8})\)=>\(\{reason:\k<reason>,code:\k<code>,orgPolicyDenied:!1\}\);async function [A-Za-z0-9_$]{1,8}\(\)\{)if\([A-Za-z0-9_$]{1,8}\(\)\)return null;if\(!?[A-Za-z0-9_$]{1,8}\(\)\)return \k<wrap>\("[a-z_]{1,40}",[A-Za-z0-9_$]{1,8}\(\)\);if\([A-Za-z0-9_$]{1,8}\(\)\)return \k<wrap>\("[a-z_]{1,40}","Remote Control is not available inside a cloud session\."\)/g;
const RC_CODE = 'quaude_no_websocket_transport';

// SIGNED-IN-FIRST shape (measured at 2.1.330; 2.1.283 is still the coded shape above; the
// versions between were not measured): the same coded helper, but the gate now OPENS with a
// sign-in check and gained a REPL-mode reason before the first-party one:
//
//   var l=(e,n)=>({reason:n,code:e,orgPolicyDenied:!1});async function SFn(){
//     let e=bFn();if(e!==void 0)return l("not_signed_in",e);if(g())return null;
//     if(vi())return l("repl_mode",`Remote Control isn't available in ${Qb} yet. ${ELi()}`);
//     if(!FH())return l("not_first_party",le());
//     if(AG())return l("cloud_session","Remote Control is not available inside a cloud session.");
//
// so the coded anchor's `{if(..())return null;` opening never matches again. The helper is
// pinned exactly as the coded anchor pins it (same fields, same parameter order), so the injection
// is the coded one. The gate-off still goes FIRST, before the sign-in check: with no WebSocket
// transport Remote Control cannot work whatever the account, and "not signed in" would send the
// user to fix something that is not the reason. The sign-in binding is back-referenced (the value
// tested is the value returned), and the REPL reason's template literal is bounded.
const REMOTE_CONTROL_SIGNED_IN_ANCHOR =
  /(?<pre>var (?<wrap>[A-Za-z0-9_$]{1,8})=\((?<code>[A-Za-z0-9_$]{1,8}),(?<reason>[A-Za-z0-9_$]{1,8})\)=>\(\{reason:\k<reason>,code:\k<code>,orgPolicyDenied:!1\}\);async function [A-Za-z0-9_$]{1,8}\(\)\{)let (?<signin>[A-Za-z0-9_$]{1,8})=[A-Za-z0-9_$]{1,8}\(\);if\(\k<signin>!==void 0\)return \k<wrap>\("[a-z_]{1,40}",\k<signin>\);if\([A-Za-z0-9_$]{1,8}\(\)\)return null;if\([A-Za-z0-9_$]{1,8}\(\)\)return \k<wrap>\("[a-z_]{1,40}",`[^`]{0,200}`\);if\(!?[A-Za-z0-9_$]{1,8}\(\)\)return \k<wrap>\("[a-z_]{1,40}",[A-Za-z0-9_$]{1,8}\(\)\);if\([A-Za-z0-9_$]{1,8}\(\)\)return \k<wrap>\("[a-z_]{1,40}","Remote Control is not available inside a cloud session\."\)/g;

// EVERY SHAPE, IN ONE STATEMENT, newest first; the first whose anchor matches exactly once
// wins. libexec/inspect-claude-bundle.cjs's strict gate reads THIS (remoteControlSite) rather
// than restating the regexes — it used to mirror them, and a re-pin was two edits that had to
// agree. `pre` ends at `async function X(){`, so the gate shapes splice the gate-off as the
// function's FIRST statement; the old inline shape has no `pre` and splices before its guard.
// The value each injects is the one THAT shape's consumers read (see each anchor above).
const RC_INJECT_STRING = 'if(globalThis.__clodeWsUnavailable)return"' + RC_NOTICE + '";';
const RC_INJECT_CODED = 'if(globalThis.__clodeWsUnavailable)return{reason:"' + RC_NOTICE + '",code:"' + RC_CODE + '",orgPolicyDenied:!1};';
const REMOTE_CONTROL_SHAPES = [
  { name: 'signed-in-first (2.1.330)', anchor: REMOTE_CONTROL_SIGNED_IN_ANCHOR, inject: RC_INJECT_CODED },
  { name: 'coded (2.1.281..2.1.283)', anchor: REMOTE_CONTROL_CODED_ANCHOR, inject: RC_INJECT_CODED },
  { name: 'wrapped (seen 2.1.270..2.1.280)', anchor: REMOTE_CONTROL_WRAPPED_ANCHOR,
    inject: 'if(globalThis.__clodeWsUnavailable)return{reason:"' + RC_NOTICE + '",orgPolicyDenied:!1};' },
  { name: 'gate (seen 2.1.219..2.1.251)', anchor: REMOTE_CONTROL_GATE_ANCHOR, inject: RC_INJECT_STRING },
  { name: 'inline (<=2.1.218)', anchor: REMOTE_CONTROL_INLINE_ANCHOR, inject: RC_INJECT_STRING },
];
// An already-patched bundle carries the injection's own opening, whatever value follows it.
const REMOTE_CONTROL_PATCHED = 'globalThis.__clodeWsUnavailable)return';

// The shape whose anchor matches exactly once, and that match; null when none does.
function remoteControlSite(body) {
  for (const shape of REMOTE_CONTROL_SHAPES) {
    const hits = [...body.matchAll(shape.anchor)];
    if (hits.length === 1) return { shape, match: hits[0] };
  }
  return null;
}

function patchRemoteControlUnavailable(body) {
  const site = remoteControlSite(body);
  if (!site) return [body, false];
  const { shape, match } = site;
  const cut = match.index + (match.groups && match.groups.pre ? match.groups.pre.length : 0);
  return [body.slice(0, cut) + shape.inject + body.slice(cut), true];
}

// --- pkg-manager autoupdater INSTALLER-NEUTRALIZATION (no install, no rebuild) --
// This is NOT a notice surface. Task 6 characterization proved the ONLY surface the
// three-state notify reaches the user through is the doctor/status installation-
// warnings list (patchUpdateNotice, below) — the in-TUI autoupdater widgets (native
// AND pkg) render only install OUTCOMES and show nothing for notify-only. So this
// patch and the native one below serve ONE purpose: stop the installer from running
// and from claiming a bogus success. Claude Code's pkg-manager path spawns an
// npm/install command `cmd` (destructured as `let[a,...b]=cmd`) then treats `code===0`
// as "Update installed · Restart to apply". A built target has no npm-managed install,
// so — spliced right after the auto_updater_start telemetry and before the destructure —
// we reassign `cmd` to a non-installing no-op argv (["false"]) so the spawn cannot
// install anything AND exits non-zero: the `code===0` false-success branch is NOT taken
// (no bogus "Restart to apply"); the else branch is a debug log, not a user-facing claim.
// NEVER spawns a builder or rebuild.
//
// The override also carries a discarded `globalThis.__clodeCheckUpdate(...)` call — see
// patchAutoupdater's inline note: it is a deliberate no-op-result side-effect, kept only
// so the notify-only intent is legible at the patched site and the strict already-patched
// marker (_AUTOUPDATER_PATCHED) stays stable; the notice does NOT read it. Same identifier
// bounding rationale as the doctor anchors (short minified ids, linear scan).
//
// Three destructure shapes, alternated after `=<cmd>`:
//   - comma form  `let[a,...b]=cmd,c=await f(`            — PROVEN real <=2.1.202 (2.1.179)
//   - split form  `let[a,...b]=cmd;let x=a;let y=b;let z=await f(x,y,` — PROVEN real
//     2.1.203-2.1.205 (upstream unchained the let; backrefs \k<a>/\k<rest> pin the
//     aliases to the destructured parts so the scan can't drift to unrelated code).
//   - direct form `let[a,...b]=cmd;let z=await f(a,b,`    — PROVEN real 2.1.210
//     (2.1.207 still emits the split form; upstream dropped the intermediate
//     aliases and now passes the destructured parts straight to the call). The
//     backrefs move to the CALL ARGS (\k<a>,\k<rest>), which pins this shape at
//     least as tightly as the split form's aliases did.
// Every shape has <cmd> as a `let`-declared local, and the override splices BEFORE
// the destructure, so all three read clode's argv identically — the alternation is
// a shape CHECK, not part of the rewrite.
const AUTOUPDATER_SPAWN =
  /(?<pre>tengu_pkg_manager_auto_updater_start",[A-Za-z0-9_$]{1,6}\);)let\[(?<a>[A-Za-z0-9_$]{1,6}),\.\.\.(?<rest>[A-Za-z0-9_$]{1,6})\]=(?<cmd>[A-Za-z0-9_$]{1,6})(?:,[A-Za-z0-9_$]{1,6}=await [A-Za-z0-9_$]{1,6}\(|;let [A-Za-z0-9_$]{1,6}=\k<a>;let [A-Za-z0-9_$]{1,6}=\k<rest>;let [A-Za-z0-9_$]{1,6}=await [A-Za-z0-9_$]{1,6}\(|;let [A-Za-z0-9_$]{1,6}=await [A-Za-z0-9_$]{1,6}\(\k<a>,\k<rest>,)/g;

// Neutralize the pkg-manager autoupdater: reassign the spawn argv to a
// non-installing, non-zero-exit no-op so nothing installs and no false success is
// claimed. Never spawns a builder/rebuild. Returns [newBody, applied]; applied
// false unless exactly one match (fail-loud).
function patchAutoupdater(body) {
  const m = [...body.matchAll(AUTOUPDATER_SPAWN)];
  if (m.length !== 1) return [body, false];
  const cmd = m[0].groups.cmd;
  const pre = m[0].groups.pre;
  // `<cmd>=(<discarded check>,["false"]);` — the check result is DELIBERATELY
  // discarded (comma operator): __clodeCurrentVersion is never set (always ""), and
  // the notice rides patchUpdateNotice, not this path. The call is kept only to make
  // the notify-only intent legible here and to keep _AUTOUPDATER_PATCHED (the strict
  // already-patched marker) stable; ["false"] is the only load-bearing part.
  const override = cmd
    + '=(globalThis.__clodeCheckUpdate&&globalThis.__clodeCheckUpdate('
    + 'globalThis.__clodeCurrentVersion||""),["false"]);';
  const cut = m[0].index + pre.length;
  return [body.slice(0, cut) + override + body.slice(cut), true];
}

// --- native autoupdater INSTALLER-NEUTRALIZATION (no install, no rebuild) ------
// Like the pkg patch above, this is NOT a notice surface (Task 6: the native widget
// renders only install outcomes, nothing for notify-only). It exists to stop the
// in-process installer. Claude Code's NATIVE autoupdater installs in-process: after
// the `tengu_native_auto_updater_start` telemetry it does
// `try{let S=await <fn>(<arg>),w={...,VERSION:"x.y.z",...},…` where <fn> returns
// {wasUpdated,latestVersion,lockFailed} and the NEXT declarator binds the running
// bundle's metadata object (whose VERSION field is the current version). A built
// target runs extracted JS where no in-place native install (and no clode) exists,
// so we NEVER install. Instead we replace `await <fn>(<arg>)` with
// `await globalThis.__clodeCheckUpdate("<version>")` (installed by the PRELUDE):
// it resolves to a {wasUpdated:false, latestVersion, lockFailed:false, __clodeState}
// shape, so the bundle never renders "Restart to apply". The notice itself is
// produced separately by patchUpdateNotice (the diagnostics warnings surface); the
// <version> literal is captured here only to keep this call honest/self-consistent.
//
// How the CURRENT version reaches the check: the metadata object bound as the very
// next declarator carries `VERSION:"x.y.z"` as a STRING LITERAL. We read that
// literal via a (non-consuming) lookahead and pass it directly as the argument, so
// the compared `current` is the real running version WITHOUT a global that nothing
// reliably sets and WITHOUT reordering the declarators (the object binding is left
// verbatim). The `.{0,300}?` bound skips the fields before VERSION (~180 chars real)
// non-greedily so it can't drift to an unrelated VERSION; growth past it fails the
// exactly-once match (fail-loud skip, caught by inspect --strict) rather than
// mis-injecting. Anchor VERIFIED exactly-once (correct version captured) on real
// 2.1.204 / 2.1.210 / 2.1.218 and the 2.1.179 fixture.
//
// LEFT BOUNDARY ON `VERSION:"`: without one, the non-greedy `.{0,300}?` can lock
// onto a `VERSION:"` that is really the SUFFIX of a longer field name — e.g.
// `{ENGINE_VERSION:"9.9.9",...,VERSION:"2.1.230",...}` matches at the
// `ENGINE_VERSION:"` occurrence and silently captures "9.9.9" as `ver`
// (applied:true, WRONG version, no fail-loud skip — exactly the failure mode this
// patch exists to avoid). The negative lookbehind `(?<![A-Za-z0-9_$])` requires
// the character before `VERSION:"` to NOT be an identifier character, so the
// lookahead only matches a real standalone `VERSION:"` field (as the first field
// right after `{`, or after a `,` separator) and correctly skips past an
// `*_VERSION:"` decoy to find the real one. A decoy-only object (no standalone
// VERSION field at all) then correctly produces zero matches -> fail-loud skip,
// same contract as every other anchor here. Mirrored into
// inspect-claude-bundle.cjs's _NATIVE_AUTOUPDATER_ANCHOR so the strict gate can't
// diverge from what this patch actually accepts.
// ARGUMENT LIST, not a single argument (re-pinned 2026-08-21 for 2.1.238).
// 2.1.218 called the updater with one identifier; 2.1.238 calls
// `E3t(p,!1,o)` — three args including a `!1` boolean literal — so the
// old single-identifier form stopped matching and the redirect silently
// stopped applying (upstream-drift went red 2026-08-21; 2.1.207->2.1.210
// was the same class at the pkg-manager site). Accepts 1-5 args, each an
// identifier or !0/!1, which is what a minifier emits here; anything more
// exotic still fails the exactly-once match and skips FAIL-LOUD rather
// than mis-injecting. The `pre` anchor (telemetry marker + try{let X=await)
// keeps this from matching anywhere else.
const NATIVE_AUTOUPDATER =
  /(?<pre>tengu_native_auto_updater_start",(?:\{\}|[A-Za-z0-9_$]{1,6})\);try\{let [A-Za-z0-9_$]{1,6}=await )(?<call>[A-Za-z0-9_$]{1,6}\((?:[A-Za-z0-9_$]{1,6}|![01])(?:,(?:[A-Za-z0-9_$]{1,6}|![01])){0,4}\)),(?=[A-Za-z0-9_$]{1,6}=\{.{0,300}?(?<![A-Za-z0-9_$])VERSION:"(?<ver>[0-9][^"]{0,20})")/gs;

// Redirect the in-TUI NATIVE autoupdater to the notify-only check with the real
// running version. Replaces `await <fn>(<arg>)` with
// `await globalThis.__clodeCheckUpdate("<version>")`; never installs, never spawns
// a builder/rebuild. Returns [newBody, applied]; applied false unless exactly one
// match (fail-loud).
function patchNativeAutoupdater(body) {
  const m = [...body.matchAll(NATIVE_AUTOUPDATER)];
  if (m.length !== 1) return [body, false];
  const pre = m[0].groups.pre;
  const ver = m[0].groups.ver;   // string literal, no quotes/backslashes (regex-bounded)
  const override = pre + 'globalThis.__clodeCheckUpdate("' + ver + '"),';
  return [body.slice(0, m[0].index) + override + body.slice(m[0].index + m[0][0].length), true];
}

// --- LEGACY npm autoupdater INSTALLER-NEUTRALIZATION (the branch quaude ACTUALLY takes) --
// THE OTHER TWO PATCHES ABOVE NEUTRALIZE BRANCHES A BUILT TARGET NEVER REACHES.
// Upstream mounts ONE of THREE updater widgets, chosen by installation type
// (`AutoUpdaterWrapper`, 2.1.241 `gIr`): `package-manager` -> the pkg widget
// (patchAutoupdater's site), `native` -> the native widget
// (patchNativeAutoupdater's site), and EVERYTHING ELSE -> this one, the legacy
// npm updater (2.1.241 `GKc`, the `qT0?VKc:GKc` fallthrough). A built target
// reports installation type `unknown` — its process.argv[1] is the blobulated
// bundle entry, Bun.isStandaloneExecutable is false (bun-shim.cjs:989), and
// `npm config get prefix` is not its ancestor — so quaude/naude land HERE, on
// the one updater clode never touched. Confirmed on a real built quaude
// (2.1.218): with a fake npm/bun first on PATH it spawned
//     bun install -g @anthropic-ai/claude-code@99.0.0
// and the TUI then showed "Auto-update failed". A real bun/npm on PATH would
// have installed a stock claude over the user's global prefix and rewritten
// their ~/.claude.json `installMethod` to "global".
//
// WHY `bun` AND NOT `npm`: the package-manager resolver reads
// `isRunningWithBun() && !Bun.isStandaloneExecutable`. In a Bun-compiled provider
// `isRunningWithBun()` is a compile-time `return!0`, and the shim reports
// isStandaloneExecutable false — so a built target resolves to "bun" and spawns
// `bun install -g`. Naming npm alone in an instrument would MISS this.
//
// THE SITE. After the update check finds a newer version, the callback does:
//   let x=await <installationType>();
//   if(<log>(`AutoUpdater: Detected installation type: ${x}`),x==="development"){
//       <log>("AutoUpdater: Cannot auto-update development build"),<set>(!1);return}
//   let <a>,<b>[,<c>];if(x==="npm-local") … else if(x==="npm-global") … else { … }
// Every path out of that dispatch but `development` and `native` calls an
// INSTALLER. So the splice goes immediately after the development guard's closing
// brace — a statement boundary — and returns the same way upstream's own
// development guard does: log, clear the isUpdating flag, return. Nothing
// installs, nothing claims success, and `x` is still logged HONESTLY (we do not
// rewrite the detected type, so `--debug` still shows what was really detected).
//
// Splicing HERE and not earlier is deliberate: the update CHECK (upstream's
// `npm view … version`) still runs and `{global,latest}` is still recorded, so a
// built target's behaviour differs from the reference by exactly one thing — it
// does not install. Splicing at the top of the callback would also have killed
// the check; splicing later would leave the installer call reachable.
//
// ANCHORED ON BYTES GREPPED OUT OF REAL BUNDLES, and verified to match EXACTLY
// ONCE on twelve of them: 1.0.100, 2.1.0, 2.1.100 (pure-JS), 2.1.110, 2.1.185,
// 2.1.198, 2.1.204, 2.1.210, 2.1.215, 2.1.218, 2.1.238, 2.1.241 (native carves).
// This site has therefore existed unpatched in EVERY version clode has ever
// carved — this is not new drift, it is a hole that was always there. (Compare
// patchUpdateHint below, which was pinned to a literal upstream has never
// emitted; the rule that came out of that is the rule followed here.)
// The `let <a>,<b>[,<c>];if(<x>==="npm-local")` lookahead pins the anchor to the
// install DISPATCH specifically: 1.0.100–2.1.110 declare two temporaries there,
// 2.1.185+ declare three. Anything else fails the exactly-once match and skips
// FAIL-LOUD rather than mis-injecting, same contract as every other anchor here.
//
// Match the CARVED BODY, never the raw binary — same reason as patchUpdateHint.
const LEGACY_AUTOUPDATER =
  /(?<pre>if\((?<log>[A-Za-z0-9_$]{1,6})\(`AutoUpdater: Detected installation type: \$\{(?<x>[A-Za-z0-9_$]{1,6})\}`\),\k<x>==="development"\)\{\k<log>\("AutoUpdater: Cannot auto-update development build"\),(?<set>[A-Za-z0-9_$]{1,6})\(!1\);return\})(?=let [A-Za-z0-9_$]{1,6}(?:,[A-Za-z0-9_$]{1,6}){1,3};if\(\k<x>==="npm-local"\))/g;

// The injected log line doubles as inspect's already-patched marker
// (_LEGACY_AUTOUPDATER_PATCHED), so it must stay ASCII and stay stable.
const LEGACY_AUTOUPDATER_NOTE =
  'AutoUpdater: install skipped: this binary is managed by clode (notify-only)';

// Neutralize the LEGACY npm autoupdater: return out of the callback before the
// install dispatch, exactly as upstream's own development guard does. Never
// spawns an installer, never claims success, never spawns a builder/rebuild.
// Returns [newBody, applied]; applied false unless exactly one match (fail-loud).
function patchLegacyAutoupdater(body) {
  const m = [...body.matchAll(LEGACY_AUTOUPDATER)];
  if (m.length !== 1) return [body, false];
  const { log, set, pre } = m[0].groups;
  const override = log + '(' + JSON.stringify(LEGACY_AUTOUPDATER_NOTE) + '),' + set + '(!1);return;';
  const cut = m[0].index + pre.length;
  return [body.slice(0, cut) + override + body.slice(cut), true];
}

// --- MANUAL `update` command INSTALLER-NEUTRALIZATION -------------------------
// The SECOND caller of the same installGlobalPackage the legacy autoupdater uses,
// and the second way a built target installs upstream over itself. Observed on a
// real quaude (2.1.218) with a fake npm/bun first on PATH:
//
//   $ quaude update
//   Warning: A newer Claude Code (2.1.241) is available on your channel.
//   Fix: This binary is managed by clode — rebuild with clode build to update.
//   ...
//   Warning: Could not determine installation type
//   Attempting global update based on file detection...
//   -> bun install -g @anthropic-ai/claude-code@99.0.0
//
// i.e. clode's own update NOTICE (patchUpdateNotice) already told the user to
// `clode build`, and then the command went and installed anyway. update-guard.cjs
// does NOT cover this: it denies the MODEL a `claude update` through Bash, and a
// human typing `quaude update` never touches that hook.
//
// The command dispatches on installation type through a switch whose `default:`
// arm is upstream's own refusal — it writes `Error: Cannot update <type>
// installation` and `await`s the shutdown helper, whose tail is
// `process.exit(code)` followed by `throw Error("unreachable")`, so the arm really
// does terminate (exit 1) rather than fall through to the installer. So the whole
// patch is: make the discriminant a literal no case can match, and let upstream
// refuse in its own words. The refusal message still reads `<disc>.installationType`
// off the object, so the user is told the REAL detected type, not our sentinel.
//
// The sentinel doubles as inspect's already-patched marker
// (_MANUAL_UPDATE_PATCHED), so it must stay ASCII and stay stable.
//
// ANCHORED ON BYTES GREPPED OUT OF REAL BUNDLES, exactly-once on the same twelve
// as LEGACY_AUTOUPDATER (1.0.100 .. 2.1.241). The backrefs pin the two `case` arms
// to the SAME pair of locals the switch assigns, so this cannot drift onto some
// other switch over an installation type.
const MANUAL_UPDATE_DISPATCH =
  /switch\((?<disc>[A-Za-z0-9_$]{1,6}\.installationType)\)\{case"npm-local":(?<local>[A-Za-z0-9_$]{1,6})=!0,(?<method>[A-Za-z0-9_$]{1,6})="local";break;case"npm-global":\k<local>=!1,\k<method>="global";break;case"unknown":/g;

const MANUAL_UPDATE_SENTINEL = '"clode-managed-target"';

// Neutralize the manual `update` command: switch on a sentinel no case matches, so
// upstream's own `default:` arm refuses and exits non-zero. Never installs, never
// spawns a builder/rebuild. Returns [newBody, applied]; applied false unless
// exactly one match (fail-loud).
function patchManualUpdate(body) {
  const m = [...body.matchAll(MANUAL_UPDATE_DISPATCH)];
  if (m.length !== 1) return [body, false];
  const disc = m[0].groups.disc;
  const cut = m[0].index + 'switch('.length;
  return [body.slice(0, cut) + MANUAL_UPDATE_SENTINEL + body.slice(cut + disc.length), true];
}

// --- update remediation hint: clode wording, not npm --------------------------
// Tells a clode-managed target's user to `npm i -g @anthropic-ai/claude-code`, which
// is wrong: there is no npm-managed install here to update, and following it drops a
// stock claude over a binary clode owns. See the update-guard doc for the manual
// `claude update` deny wording this matches.
//
// THIS ANCHOR NEVER MATCHED — not "broke at 2.1.210", NEVER, in any released version
// (verified 2026-08-24 across 1.0.100, 2.0.0, 2.1.0, 2.1.50, 2.1.100 pure-JS and
// 2.1.110 through 2.1.243 native; `npm i -g @anthropic-ai/claude-code` appears zero
// times in all of them). It was written from what the TUI RENDERS rather than from a
// bundle, and its only test fed patchUpdateHint a string the test itself invented, so
// it passed for months against fiction. The old comment even guessed the reason
// ("the string is split/templated on this version") and nobody checked.
//
// Upstream never emits the package name as a literal. It inlines a build-metadata
// object and reads one property off it, in two shapes:
//
//   template:  npm i -g ${{ISSUES_EXPLAINER:"…",PACKAGE_URL:"@anthropic-ai/claude-code",…}.PACKAGE_URL}
//   JSX child: jsxs(S,{bold:!0,children:["npm i -g ",{…,PACKAGE_URL:"…",…}.PACKAGE_URL]})
//
// plus the same construction for the ~/.claude/local remediation. The bounded
// [^{}]{0,900} keeps each match inside its own metadata object — that object contains
// no nested braces, so it cannot run away across the bundle.
//
// NO exactly-once contract here, unlike the other hooks: the real count is
// version-dependent (1 on 1.0.100, 3 on 2.1.177–2.1.210, 7 on 2.1.218+). The contract
// is instead: at least one match, and ZERO residual `npm i -g ` afterwards — which is
// the property that actually matters and is what the tests assert. On every bundle
// tested TPL+JSX exactly equals the raw `npm i -g ` count, so there is no over-match
// and nothing left behind.
//
// Match the CARVED BODY, never the raw binary: 2.1.243 ships strings in a separate
// table and the raw binary carries extra hits that are not JS source.
const UPDATE_HINT_TPL = /npm i -g \$\{\{[^{}]{0,900}\}\.PACKAGE_URL\}/g;
const UPDATE_HINT_JSX = /"npm i -g ",\{[^{}]{0,900}\}\.PACKAGE_URL/g;
const UPDATE_HINT_LOCAL = /cd ~\/\.claude\/local && npm update \$\{\{[^{}]{0,900}\}\.PACKAGE_URL\}/g;
const CLODE_HINT = 'clode build (this binary is managed by clode)';

function patchUpdateHint(body) {
  let n = 0;
  const bump = () => { n += 1; };
  // TPL and LOCAL sit inside a template literal, so the replacement is bare text.
  // JSX is an array element, so it must stay a quoted string.
  body = body.replace(UPDATE_HINT_TPL, () => (bump(), CLODE_HINT));
  body = body.replace(UPDATE_HINT_LOCAL, () => (bump(), CLODE_HINT));
  body = body.replace(UPDATE_HINT_JSX, () => (bump(), JSON.stringify(CLODE_HINT)));
  return [body, n > 0, n];
}

// --- update NOTICE on the installation-warnings surface -----------------------
// Where the three-state notify actually REACHES the user. Task 6 characterization
// pinned this against the real 2.1.218 bundle: the in-TUI NATIVE autoupdater widget
// (patchNativeAutoupdater's site) is a pure auto-INSTALLER status widget — its JSX
// renders ONLY install-outcome lines ("Checking for updates" / "Update installed ·
// Restart to update" / "Auto-update failed · Run claude doctor") and returns null
// unless an install is in-flight/succeeded/failed. With notify-only (wasUpdated
// ALWAYS false, and __clodeCheckUpdate never throwing) it renders NOTHING for all
// three states, and — being gated by the bundle's own sEe()/Bmt() enable checks —
// may not run at all. So the notice cannot ride that widget.
//
// Instead it rides clode's OWN surface: the doctor/status "Installation warnings"
// list, the same {issue,fix} array the applet-skew contribution (patchDoctorWarnings
// above) pushes onto. That surface renders on `/status` and `claude doctor` (2.1.205+)
// by calling the async diagnostics builder DIRECTLY — independent of the autoupdater
// gates — so it is a reliable trigger. The builder's own return object exposes the
// current version (`version:<id>`) and the warnings array (`warnings:<id>`) in scope
// at the anchor, so the check runs self-contained with the REAL running version and
// needs no global (resolving the __clodeCurrentVersion "" gap for the notice) and no
// second call site.
//
// Three states -> three outcomes: newer -> one warning naming the version + the
// clode-managed rebuild wording; unknown (offline / channel error) -> a subtle
// "couldn't check for updates" note; current -> nothing pushed. NEVER "Auto-update
// failed" (the check resolves; it never throws into the builder). Independent,
// fail-loud, exactly-once anchor (separate from the skew patch so neither can break
// the other); the strict gate lives in inspect-claude-bundle.cjs.
//
// Anchor: `return{installationType:<id>,version:(?<ver>...)` (version is always the
// SECOND field) ... `,warnings:(?<arr>...),packageManager:`. Splice the contribution
// (an awaited check + conditional push) immediately BEFORE the `return{` — legal
// `await` because the builder is async (same splice point the skew contribution uses).
const UPDATE_NOTICE_ANCHOR =
  /return\{installationType:[A-Za-z0-9_$]{1,6},version:(?<ver>[A-Za-z0-9_$]{1,6}),.{0,400}?,warnings:(?<arr>[A-Za-z0-9_$]{1,6}),packageManager:/gs;

// JS spliced before the diagnostics return: fire the notify-only check with the
// in-scope current version and push at most one {issue,fix} onto the warnings array.
// Guarded + try/caught so a missing bridge or a check failure degrades to no notice,
// never breaks diagnostics. Un-minifiable ids (>6 chars) so they cannot shadow the
// builder's own minified locals (same rule as _skewContribution).
function _updateNoticeContribution(arr, ver) {
  return (
    'if(globalThis.__clodeCheckUpdate)try{'
    + 'var __clodeUpd=await globalThis.__clodeCheckUpdate(' + ver + ');'
    + 'if(__clodeUpd&&__clodeUpd.__clodeState==="newer")' + arr + '.push({'
    + 'issue:"A newer Claude Code ("+__clodeUpd.latestVersion+") is available on your channel.",'
    + 'fix:"This binary is managed by clode \\u2014 rebuild with `clode build` to update."});'
    + 'else if(__clodeUpd&&__clodeUpd.__clodeState==="unknown")' + arr + '.push({'
    + 'issue:"\\u24D8 couldn\\u2019t check for updates",'
    + 'fix:"Network lookup failed \\u2014 retry when online. Managed by clode (rebuild with `clode build`)."});'
    + '}catch(__clodeUpdErr){}'
  );
}

// Splice the update-notice contribution before the diagnostics return. Returns
// [newBody, applied]; applied is false (body unchanged) unless the anchor matches
// exactly once.
function patchUpdateNotice(body) {
  const m = [...body.matchAll(UPDATE_NOTICE_ANCHOR)];
  if (m.length !== 1) return [body, false];
  const inject = _updateNoticeContribution(m[0].groups.arr, m[0].groups.ver);
  const cut = m[0].index;
  return [body.slice(0, cut) + inject + body.slice(cut), true];
}

// Rewrite *body* to be Node CJS-compatible and prepend the prelude. Replaces all
// `import.meta` references with `__import_meta` (defined by the prelude), then
// contributes the clode applet-skew findings to the native installation-warnings
// data (refreshing the skew probe eagerly via the snapshot bridge), exposes that
// bridge, and redirects both autoupdaters. Replacing inside strings is harmless.
function transform(body, { prelude = PRELUDE } = {}) {
  body = body.replace(/\bimport\.meta\b/g, '__import_meta');
  let applied;
  [body, applied] = patchDoctorWarnings(body);
  if (!applied) {
    process.stderr.write(
      'clode: /doctor applet-skew hook NOT applied — installation-warnings anchor '
      + '(return{installationType:...,warnings:...}) not found exactly once (Claude '
      + 'version drift?). Skew still warns on stderr at startup; run '
      + 'inspect-claude-bundle --strict to confirm the surface.\n');
  }
  let bridge;
  [body, bridge] = patchSnapshotBridge(body);
  if (!bridge) {
    process.stderr.write(
      'clode: eager-snapshot bridge NOT applied — snapshot-generator anchor not '
      + 'found exactly once (Claude version drift?). Applet-skew findings still appear '
      + 'after the first shell command; run inspect-claude-bundle --strict.\n');
  }
  let au;
  [body, au] = patchAutoupdater(body);
  if (!au) {
    process.stderr.write(
      'clode: in-TUI autoupdater hook NOT applied — pkg-manager apply anchor not found '
      + 'exactly once (Claude version drift?). `clode fetch claude` still works; '
      + 'run inspect-claude-bundle --strict.\n');
  }
  let nau;
  [body, nau] = patchNativeAutoupdater(body);
  if (!nau) {
    process.stderr.write(
      'clode: in-TUI NATIVE autoupdater hook NOT applied — native apply anchor '
      + 'not found exactly once (Claude version drift?). `clode fetch claude` still '
      + 'works; run inspect-claude-bundle --strict.\n');
  }
  let lau;
  [body, lau] = patchLegacyAutoupdater(body);
  if (!lau) {
    process.stderr.write(
      'clode: LEGACY autoupdater hook NOT applied — the installation-type dispatch '
      + 'anchor (`AutoUpdater: Detected installation type` + npm-local/npm-global '
      + 'branches) was not found exactly once (Claude version drift?). THIS IS THE '
      + 'BRANCH A BUILT TARGET TAKES: with the hook off, a target whose installation '
      + 'type is `unknown` will run `bun/npm install -g @anthropic-ai/claude-code` '
      + 'over itself. Run inspect-claude-bundle --strict.\n');
  }
  let mu;
  [body, mu] = patchManualUpdate(body);
  if (!mu) {
    process.stderr.write(
      'clode: manual `update` command hook NOT applied — the installation-type '
      + 'switch anchor was not found exactly once (Claude version drift?). '
      + '`<target> update` will try to `bun/npm install -g @anthropic-ai/claude-code` '
      + 'over this binary instead of refusing. Run inspect-claude-bundle --strict.\n');
  }
  let uh, uhCount;
  [body, uh, uhCount] = patchUpdateHint(body);
  if (!uh) {
    process.stderr.write(
      'clode: update-hint rewrite NOT applied — no `npm i -g ${{…}.PACKAGE_URL}` or '
      + 'JSX-child remediation site found (Claude version drift?). A built target may '
      + 'tell its user to npm-install a stock claude over itself; run '
      + 'inspect-claude-bundle --strict.\n');
  } else {
    // Residual hits mean upstream grew a THIRD shape. Say so: this hook shipped
    // broken for months precisely because nobody checked the outcome.
    const left = (body.match(/npm i -g /g) || []).length;
    if (left) {
      process.stderr.write(
        `clode: update-hint rewrite applied to ${uhCount} site(s) but ${left} \`npm i -g \` `
        + 'occurrence(s) REMAIN — upstream has a shape this patch does not know. '
        + 'The remaining sites still advise npm over a clode-managed binary.\n');
    }
  }
  let un;
  [body, un] = patchUpdateNotice(body);
  if (!un) {
    process.stderr.write(
      'clode: update-notice hook NOT applied — installation-warnings anchor '
      + '(return{installationType:...,version:...,warnings:...}) not found exactly once '
      + '(Claude version drift?). The three-state update notice will not surface on '
      + '/status or `claude doctor`; run inspect-claude-bundle --strict.\n');
  }
  let rc;
  [body, rc] = patchRemoteControlUnavailable(body);
  if (!rc) {
    process.stderr.write(
      'clode: Remote Control gate-off hook NOT applied — no availability-gate shape in '
      + 'REMOTE_CONTROL_SHAPES matched exactly once (Claude version drift?). Remote Control '
      + 'may silently no-op under quaude; run inspect-claude-bundle --strict.\n');
  }
  return prelude + body + '\n';
}

// --- the same hooks, applied across a CODE-SPLIT graph ------------------------
// From 2.1.243 the CLI is not one body but ~1382 ES modules, so transform() has nothing
// to be handed. This applies the SAME patches across the graph and keeps the SAME
// contract: a hook that must apply exactly once must still apply exactly once — across
// all modules, not per module. Anything else would let a hook land twice, or land in a
// module and be reported as fine while another copy went unpatched.
//
// MEASURED on real 2.1.245 before this was written: no anchor spans a module boundary,
// so per-module matching is sufficient. Seven of the nine hooks hit exactly one module;
// patchUpdateHint legitimately hits several (it is a global replace with no exactly-once
// contract); patchSnapshotBridge hits none because its site drifted upstream — that is a
// real gap, recorded in BACKLOG, and it shows up here as a NOT-APPLIED report rather
// than being silently tolerated.
//
// Returns { sources, report } — never throws for a non-applying hook, because the
// caller decides what is fatal, exactly as transform() does today.

// --- Embedded assets are read with fs, not require(), from 2.1.251 -----------
// Through 2.1.250 the bundle reached an embedded asset with `import.meta.require(name)`, which
// both targets answer from `globalThis.__quaudeRequire` (loader.cjs for quaude, the graph runner
// below for naude). 2.1.251 added a second reader that goes through the FILESYSTEM instead —
// and a target has no filesystem holding `/$bunfs/root/...`, so every one of those reads throws:
//
//     import{readFileSync as o}from"fs";import{readFile as i}from"fs/promises";
//     var u=[40,181,47,253];
//     function s(t){return t.length>=4&&u.every((e,r)=>t[r]===e)}
//     function nt(t,e){let r=Z2t(t,e);try{let n=o(r);
//       return(s(n)?Bun.zstdDecompressSync(n):n).toString("utf8")}
//       catch(n){throw Object.assign(Error("embedded text asset is missing or corrupt",...))}}
//
// Measured on darwin-arm64 2.1.251: 101 assets are read this way and 72 the old way, and the
// build smoked green right up to the first turn, which is where the throw lands.
//
// THE PATCH IS ON THE IMPORT BINDINGS, not on the readers. Rewriting `nt` and `RX` themselves
// would mean matching minified bodies whose local names change every release; the import
// statements name the thing they bind and are stable syntax. Wrapping the bound name means every
// existing use inside the module — both readers, and any the next version adds — goes through
// the embedded lookup first and falls back to the real fs, so a caller reading an actual file
// still works.
//
// Nothing here decompresses: bun-graph.cjs already decoded the zstd frames at carve time, which
// is deliberate (`s()` above only decompresses when the magic is PRESENT, so plain text flows
// through untouched and neither target needs a zstd implementation it does not have).
//
// THE WORDS MOVE. 2.1.251..2.1.278 throw "embedded text asset is missing or corrupt"; 2.1.283 throws
// "embedded asset is missing or corrupt", and its sync reader hands back the bytes, which a text
// reader beside it turns into a string (both measured on the darwin-arm64 binaries, 2026-09-26).
// The import bindings the patch wraps did not move. Anchored on the old words, the hook found no
// module, reported the benign "no filesystem-backed embedded assets", and every 2.1.283 target
// died in the build's own PONG smoke, reading /$bunfs/root/claude-code.d.ts-*.txt.zst at module
// init. So the anchor takes both spellings, and assetReaderShape() below keeps the next change
// of words from being benign.
const ASSET_READER_ERR = /embedded (?:text )?asset is missing or corrupt/;
// The reader's STRUCTURE, independent of its words AND of the anchor's import patterns (a change
// of import form silences the anchor, so a canary built from the same patterns would go silent
// with it): the zstd frame magic it sniffs, in a module that imports or requires fs in any form.
// Measured 2026-09-26 before the hooks run, the magic alone and beside `from"fs"` alike: exactly
// one module in each carve measured from 2.1.251 to 2.1.283 (darwin-arm64 .251/.252/.257/.274/
// .275/.278/.281/.282/.283; linux .278, .283 x64, x64-musl, arm64; win32 .283 x64, arm64), none
// in .207, .215, .218, .243, .246 or .250. A module with this shape the anchor did not match is a
// dead hook.
const ASSET_READER_MAGIC = /\[40,181,47,253\]/;
const ASSET_READER_FS = /from"(?:node:)?fs(?:\/promises)?"|require\("(?:node:)?fs(?:\/promises)?"\)/;
const ASSET_FS_SYNC = /import\{readFileSync as ([A-Za-z0-9_$]+)\}from"fs";/;
const ASSET_FS_ASYNC = /import\{readFile as ([A-Za-z0-9_$]+)\}from"fs\/promises";/;
const ASSET_LOOKUP = 'const __clodeAsset=(p)=>{try{'
  + 'const v=typeof globalThis.__quaudeRequire==="function"?globalThis.__quaudeRequire(p):undefined;'
  + 'return typeof v==="string"?v:undefined;}catch(e){return undefined;}};';

function assetReaderShape(body) {
  return ASSET_READER_MAGIC.test(body) && ASSET_READER_FS.test(body);
}

function patchEmbeddedAssetReader(body) {
  if (!ASSET_READER_ERR.test(body)) return [body, false];
  const sync = ASSET_FS_SYNC.exec(body);
  const asyncRead = ASSET_FS_ASYNC.exec(body);
  if (!sync || !asyncRead) return [body, false];
  let out = body.replace(ASSET_FS_SYNC,
    'import{readFileSync as __clode_rfs}from"fs";' + ASSET_LOOKUP
    + 'const ' + sync[1] + '=(p)=>{const a=__clodeAsset(p);return a!==undefined?a:__clode_rfs(p);};');
  out = out.replace(ASSET_FS_ASYNC,
    'import{readFile as __clode_rf}from"fs/promises";'
    + 'const ' + asyncRead[1] + '=async(p)=>{const a=__clodeAsset(p);return a!==undefined?a:__clode_rf(p);};');
  return [out, true];
}

// --- BUILTIN-PLUGIN-BUNDLED: a built-in plugin's hooks module comes from the bundle ---------
// Upstream decides, per built-in plugin, where its hooks module comes from:
//
//     var $K=(e,o,r)=>Xd()?kt(o,r(),e):{module:o,folder:e};     (2.1.283; the same shape, other
//                                                                names, in 2.1.278/281/282)
//
// Xd() is `Bun.isStandaloneExecutable===true`. A Bun standalone binary takes kt(): the module's
// scan comes from the bundle, and it later loads as builtin:<name>/hooks/register.ts. Anything
// else is upstream's DEV TREE, a source folder on disk (<folder>/hooks/register.ts). Our
// targets are bundled but not Bun standalone (bun-shim says false, and other decisions depend on
// that), so they took the dev-tree branch with no folder. On 2.1.283 that is visible: the TUI
// paints "agents-md: hooks module did not load: cannot read property 'replace' of undefined"
// where native paints nothing (interactive-frame-diff, 153 cell-classes, 2026-09-26). The patch
// keeps the bundled branch alone, which is the branch native takes.
const BUILTIN_PLUGIN_DECISION = /var ([\w$]+)=\(([\w$]+),([\w$]+),([\w$]+)\)=>([\w$]+)\(\)\?([\w$]+)\(\3,\4\(\),\2\):\{module:\3,folder:\2\};/;
// The decision's STRUCTURE, without its call: a module that builds the folder descriptor, in
// either key order, and that the anchor did not match is a dead hook (the same rule as
// ASSET_READER_MAGIC's). Measured 2026-09-26 before the hooks run, over the carves listed there:
// one module in each from 2.1.274 on, none in .257 or older, none in the other key order.
function builtinPluginShape(body) {
  return /\{module:[\w$]+,folder:[\w$]+\}|\{folder:[\w$]+,module:[\w$]+\}/.test(body);
}

function patchBuiltinPluginBundled(body) {
  const m = BUILTIN_PLUGIN_DECISION.exec(body);
  if (!m) return [body, false];
  const [, name, folder, mod, scan, , bundled] = m;
  // A function, not a replacement string: a minified name like `$1` must be carried literally.
  return [body.replace(m[0], () => `var ${name}=(${folder},${mod},${scan})=>${bundled}(${mod},${scan}(),${folder});`), true];
}

// --- KEYCHAIN-CAPABILITY: an incapable security(1) gets upstream's plaintext store ----------
// Upstream picks its credential store per platform, and Bun folds that choice at build time,
// so each carve holds only its own. Verbatim from the 2.1.332 carves:
//
//   darwin: var J;function OAe(){return"keychain"}function Io(){if(J)return J;return ce(L,B,{proveWrites:!0})}
//   linux:  var k;function gCe(){return"file"}function Or(){if(k)return k;return C}
//   win32:  var K;function mRe(){return yWr()?"credential-manager":"file"}
//           function Or(){if(K)return K;if(yWr())return ee(L,T);return T}
//
// (OAe names the store for upstream's messages and flows; Io returns it: the keychain with the
// plaintext store as its fallback leg.) The darwin carve has no "keychain unusable" branch, so a
// security(1) that cannot do what upstream asks (see KEYCHAIN_PRELUDE) leaves login unable to
// stick. The rewrite gives darwin the SHAPE upstream already ships for win32 — a capability
// test choosing between the OS store and the plaintext store, with the name following the same
// test — and on the incapable side the VALUES upstream ships for linux ("file", the bare
// plaintext store). A capable Mac takes exactly upstream's darwin path. The seam is here and
// not process.platform, which must never lie: the platform IS darwin, only its tool is old.
// Only darwin carves name the store "keychain"; a module that does and that the anchor did not
// match is a dead hook (KEYCHAIN_STORE_SHAPE).
// 2.1.337 dropped the test override from darwin's selection, verbatim:
//   function YFe(){return"keychain"}function or(){return se(L,B,{proveWrites:!0})}
// so the override is optional; when present it must be the variable the selection tests first.
const KEYCHAIN_STORE_SELECTION = /(?:var ([\w$]+);)?function ([\w$]+)\(\)\{return"keychain"\}function ([\w$]+)\(\)\{(?:if\(([\w$]+)\)return \4;)?return ([\w$]+)\(([\w$]+),([\w$]+),\{proveWrites:!0\}\)\}/;
const KEYCHAIN_STORE_SHAPE = /function [\w$]+\(\)\{return"keychain"\}/;
const KEYCHAIN_USABLE = '(typeof globalThis.__clodeKeychainUsable!=="function"||globalThis.__clodeKeychainUsable())';

function keychainStoreShape(body) {
  return KEYCHAIN_STORE_SHAPE.test(body);
}

function patchKeychainCapability(body) {
  const m = KEYCHAIN_STORE_SELECTION.exec(body);
  if (!m) return [body, false];
  const [, declared, name, select, tested, compose, keychain, plaintext] = m;
  if (declared !== tested) return [body, false];   // a declared override not tested (or the reverse): not this shape
  const override = declared;
  const out = `${override ? `var ${override};` : ''}function ${name}(){return ${KEYCHAIN_USABLE}?"keychain":"file"}`
    + `function ${select}(){${override ? `if(${override})return ${override};` : ''}if(!${KEYCHAIN_USABLE})return ${plaintext};`
    + `return ${compose}(${keychain},${plaintext},{proveWrites:!0})}`;
  // A function, not a replacement string: a minified name like `$1` must be carried literally.
  return [body.replace(m[0], () => out), true];
}

// --- LEAD-SCRUB-POSSESSIVE: RETIRED 2026-11-21 ---------------------------------------------------
// From 2.1.278 the artifact-lead scrub pattern (bracketedLeadScrubPattern) had more capture groups
// than QuickJS allowed (559 at 2.1.283, 588 at 2.1.327; QuickJS stopped at 254), and this hook
// rewrote its builder's atomic separators to a group-free possessive form. The ENGINE now accepts
// native's limit, 32,768 groups (engine/patches/quickjs-ng-regexp-capture-u16.patch,
// test/runtimes/tjs/engine-regexp-captures.test.cjs), so quaude builds upstream's own pattern text and no
// rewrite is needed: matching upstream by default. The hook's anchor had also stopped matching
// at 2.1.327, when upstream added a LEAD_OPEN_END token to the builder; it never covered the
// builder's siblings (the h6() harness-tag patterns, 251 and 229 groups at 2.1.283), which the
// engine fix covers too. test/fidelity/regexp-capture-census.test.cjs counts every pattern a real
// turn builds against the engine's limit.

// if-present hooks: the structure that says the hook's subject IS present, and what an absent
// subject means. A present subject the anchor missed is reported as a dead hook, never benign.
const IF_PRESENT_SHAPES = {
  embedded_asset_reader: [assetReaderShape,
    'a module reads embedded assets through fs (zstd magic beside both fs imports), but the '
      + 'anchor did not match it: upstream changed the reader',
    'this provider has no filesystem-backed embedded assets (pre-2.1.251)'],
  builtin_plugin_bundled: [builtinPluginShape,
    'a module builds a built-in plugin folder descriptor, but the anchor did not match its '
      + 'decision: upstream changed it',
    'this provider has no built-in plugin hooks modules (2.1.251 had none)'],
  keychain_capability: [keychainStoreShape,
    'a module names the credential store "keychain", but the anchor did not match its store '
      + 'selection: upstream changed it',
    'this carve keeps no macOS keychain store (not darwin)'],
};

const GRAPH_HOOKS = [
  ['doctor', patchDoctorWarnings, 'once'],
  ['snapshot_bridge', patchSnapshotBridge, 'once'],
  ['autoupdater', patchAutoupdater, 'once'],
  ['native_autoupdater', patchNativeAutoupdater, 'once'],
  ['legacy_autoupdater', patchLegacyAutoupdater, 'once'],
  ['manual_update', patchManualUpdate, 'once'],
  ['update_notice', patchUpdateNotice, 'once'],
  ['remote_control', patchRemoteControlUnavailable, 'once'],
  // No exactly-once contract by design: the npm remediation appears a
  // version-dependent number of times. The contract is at-least-one and zero residual.
  ['update_hint', patchUpdateHint, 'many'],
  // 'if-present': zero hits is CORRECT for any provider that does not read assets through the
  // filesystem (everything up to 2.1.250), so it must not warn; two or more still fails loud.
  ['embedded_asset_reader', patchEmbeddedAssetReader, 'if-present'],
  ['builtin_plugin_bundled', patchBuiltinPluginBundled, 'if-present'],
  // 'if-present': only a darwin carve keeps the keychain store; linux and win32 carves have none.
  ['keychain_capability', patchKeychainCapability, 'if-present'],
];

function transformGraph(sources) {
  const out = Object.create(null);
  const report = [];
  for (const name of Object.keys(sources)) out[name] = sources[name];

  for (const [key, fn, arity] of GRAPH_HOOKS) {
    const hits = [];
    for (const name of Object.keys(out)) {
      let res;
      try { res = fn(out[name]); } catch (e) { continue; }
      if (res && res[1]) hits.push([name, res[0]]);
    }
    if (arity === 'once' && hits.length !== 1) {
      // Same fail-loud shape as transform(): unchanged, and say so.
      report.push({ key, applied: false, modules: hits.map((h) => h[0]),
        why: hits.length === 0 ? 'anchor not found in any module'
          : `anchor matched ${hits.length} modules; expected exactly one` });
      continue;
    }
    if (arity === 'if-present' && hits.length === 0) {
      // Benign only when the subject is truly absent. A module with its structure that the
      // anchor did not match is the dead hook 2.1.283 produced (see ASSET_READER_ERR): loud.
      const [shape, deadWhy, absentWhy] = IF_PRESENT_SHAPES[key];
      const shaped = Object.keys(out).filter((name) => shape(out[name]));
      if (shaped.length) {
        report.push({ key, applied: false, modules: shaped, why: deadWhy });
        continue;
      }
      report.push({ key, applied: false, benign: true, modules: [], why: absentWhy });
      continue;
    }
    if (arity === 'if-present' && hits.length > 1) {
      report.push({ key, applied: false, modules: hits.map((h) => h[0]),
        why: `anchor matched ${hits.length} modules; expected at most one` });
      continue;
    }
    if (arity === 'many' && hits.length === 0) {
      report.push({ key, applied: false, modules: [], why: 'anchor not found in any module' });
      continue;
    }
    for (const [name, patched] of hits) out[name] = patched;
    report.push({ key, applied: true, modules: hits.map((h) => h[0]) });
  }
  return { sources: out, report };
}

function verify(outText) {
  const problems = [];
  if (outText.includes('\x00')) {
    problems.push('output contains NUL bytes (bad carve boundary)');
  }
  if (outText.includes('import.meta')) {
    problems.push('output still contains import.meta (rewrite missed a form)');
  }
  return problems;
}

function contentChecks(outText) {
  const problems = [];
  if (outText.length < MIN_OUTPUT_BYTES) {
    problems.push(`output too small: ${outText.length} bytes (< ${MIN_OUTPUT_BYTES} size floor)`);
  }
  if (!SENTINELS.some((s) => outText.includes(s))) {
    problems.push('no expected sentinel token found (not the cli bundle?)');
  }
  return problems;
}

// Extract the CLI bundle from *binpath* and write the Node-CJS-runnable cli.cjs to
// *out*. The reusable core of main(): read latin1 -> carve -> pickEntry -> transform
// -> write Buffer(latin1) -> verify + contentChecks. Removes a bad partial output and
// THROWS on any verification/content problem (loud failure the in-process caller can
// catch), rather than calling process.exit — so it is safe to require() and call from
// clode-extract without tearing the whole launcher down. Returns { name, bytes } for
// the caller's progress line. Byte-for-byte identical to what the CLI wrote before.
function extractToFile(binpath, out) {
  const data = fs.readFileSync(binpath, 'latin1');
  let entry;
  try {
    entry = pickEntry(carveBlocks(data));
  } catch (e) {
    // Same refusal, better reason: when the graph is a shape we recognize but
    // cannot carve (see describeBundleFormat), append what it actually is. Never
    // downgrade the failure — the throw still happens, with more truth in it.
    const shape = describeBundleFormat(data);
    if (!shape) throw e;
    throw new Error(e.message + '\n  ' + shape);
  }
  const text = transform(entry.body, { prelude: preludeFor(providerBunOf(binpath)) });
  fs.writeFileSync(out, Buffer.from(text, 'latin1'));
  const problems = verify(text).concat(contentChecks(text));
  if (problems.length) {
    try { fs.rmSync(out); } catch (e) { /* ignore */ }
    throw new Error('extraction failed verification:\n  - ' + problems.join('\n  - '));
  }
  return { name: entry.name, bytes: text.length };
}

// --- staging a CODE-SPLIT bundle ----------------------------------------------
// The CJS path above produces one cli.cjs. A split bundle (2.1.243+) produces a GRAPH:
// every module's patched source, the compile order, and the entry name. The blobulate worker
// compiles that under the target engine; nothing here evaluates anything.
//
// The output is JSON rather than a directory of files on purpose: the staging cache, the
// member archive and the naude builder all move ONE artifact, and 1400 small files would
// be 1400 chances for a partial write to look like a complete stage.
//
// isSplitBundle() reads the CONTAINER, not the source text: module_format is a field in
// Bun's own table (1 = ESM, 2 = CJS), so the carve-vs-graph decision is a fact rather
// than a guess about what "@bun-cjs" appearing somewhere means.
function isSplitBundle(binpath) {
  const { loadGraphFull, TRAILER } = require('./bun-graph.cjs');
  let g;
  try {
    g = loadGraphFull(binpath);
  } catch (e) {
    // A DECODE FAILURE IS NOT AN ANSWER. This used to swallow every exception and report
    // "not a split bundle", which is only true when the file is not a Bun container at
    // all. For a file that IS one, it turned "we cannot read this" into "this is the old
    // CommonJS shape" — so clode went on to attempt the carve and failed with "bundle
    // format may have changed", naming the wrong cause. That is exactly what 2.1.246 did
    // to us: the graph was readable, our layout assertions were not.
    //
    // So: no trailer means genuinely not a Bun container (synthetic fixtures, the mock
    // bundle, anything else we are handed) and false is the truth. A trailer that we then
    // fail to decode is OUR problem and says so, with the decoder's own message.
    let hasTrailer = false;
    try {
      hasTrailer = fs.readFileSync(binpath, 'latin1').lastIndexOf(TRAILER) >= 0;
    } catch (e2) { /* unreadable file: fall through to the throw below */ }
    if (!hasTrailer) return false;
    throw new Error(`${binpath} is a Bun container clode could not decode: ${e.message}\n`
      + '  This is a clode bug or an upstream format change, NOT a pre-2.1.243 bundle. '
      + 'Do not fall back to the CommonJS carve — its diagnosis would name the wrong cause.');
  }
  const js = g.rows.filter((r) => r.loader === 1);
  if (!js.length) return false;
  return js[0].moduleFormat === 1;
}

// Turn each SAFE CJS require of a graph module into a static import plus a namespace binding.
//
// WHY. Upstream 2.1.248+ require()s graph modules from CJS wrappers (in practice always as
// import.meta.require(...), Bun's CJS-interop-from-ESM form — see the prefix handling below).
// Under tjs that call lands in the node-shim, which cannot resolve a path that exists only
// inside the provider — every leg died on it. 245 of 278 such edges (2.1.250, classified
// incrementally so accepted edges can't compose into a new cycle) point at a module with no
// static path back, so an ordinary import closes no cycle and the engine resolves it natively.
// One import per (module, target) pair; the call sites become references to its namespace.
function rewriteSafeRequires(sources, safeEdges) {
  if (!safeEdges.length) return sources;
  const byModule = new Map();
  for (const [from, to] of safeEdges) {
    if (!byModule.has(from)) byModule.set(from, []);
    if (!byModule.get(from).includes(to)) byModule.get(from).push(to);
  }
  const out = Object.assign({}, sources);
  for (const [from, targets] of byModule) {
    let t = String(out[from]);
    let head = '';
    targets.forEach((target, i) => {
      const local = '__clodeReq' + i;
      head += 'import * as ' + local + ' from ' + JSON.stringify(target) + ';\n';
      // Upstream 2.1.248+ emits Bun's CJS-interop-from-ESM form, import.meta.require(...), not
      // bare require(...) — measured 358/358 occurrences on 2.1.250 carry the prefix. Consume it
      // when present, LONGEST MATCH FIRST: replacing the bare form first would leave
      // "import.meta." stranded in front of the new local binding (import.meta.__clodeReq0,
      // which is undefined — the exact crash this fix addresses, `--help` died on it).
      for (const q of ['"', "'"]) {
        t = t.split('import.meta.require(' + q + target + q + ')').join(local);
        t = t.split('require(' + q + target + q + ')').join(local);
      }
    });
    out[from] = head + t;
  }
  return out;
}

// ---- what the graph REFERENCES vs what it SERVES -----------------------------
// TWICE NOW, UPSTREAM HAS MOVED CONTENT BETWEEN BUN LOADERS AND SILENTLY BROKEN A TARGET:
//
//   2.1.246  moved 164 files (118 .md — prompt preambles, quickrefs) out of JS into
//            loader 13 (text). A graph carrying only JS produced a target that booted and
//            died on its first turn: "cannot resolve /$bunfs/root/loopAutonomousPreamble-*.md".
//   2.1.251  moved 94 of those rows again, into loader 5 (file), zstd-compressed. Same
//            shape, worse: the shipped node-free builder could not carve upstream at all.
//   2.1.250  had four loader-5 rows — mermaid/hljs/chart/payload — that were REFERENCED AND
//            UNSERVED IN EVERY TARGET EVER BUILT. They are read only when a chart or diagram
//            renders, which is why no smoke, no PONG and no --version ever caught them.
//
// Every one of those was invisible to the build and visible only to a user. The cross-check
// below is the thing that would have made all three loud at carve time: the names the staged
// graph REFERENCES, against the names it SERVES.
//
// SCOPE — this is load-bearing, and it is a POLICY PER LOADER, not a filter. Each loader the
// carve meets is in exactly one of three states, and a row is a finding only in the third:
//
//   'module'   staged into doc.sources                       (1 = js)
//   'asset'    staged into doc.assets                        (13 = text, 5 = file)
//   'excluded' deliberately dropped, a measured decision      (10 = napi)
//   undefined  A LOADER NOBODY HAS DECIDED ABOUT — the finding
//
// Loader 10 is the reason 'excluded' exists rather than a bare "is it in the graph" check.
// scripts/probe/make-min-provider.cjs drops napi rows on purpose — native .node modules the tjs
// targets have never had and cannot load — and every CI leg builds from a minimised provider.
// A gate that refused on those would turn a correct, measured exclusion into a hard failure on
// every leg. So an excluded loader is SERVED BY DECISION and stays silent.
//
// The undefined case is the half that earns the ratchet its keep. Scoping to only the loaders
// we already serve would have been silent on 2.1.246 AND on 2.1.251 — both were moves INTO a
// loader we did not yet handle. A new loader number is precisely the event this must refuse.
const LOADER_POLICY = {
  1: 'module',    // js   -> doc.sources
  5: 'asset',     // file -> doc.assets (zstd frames, decoded at carve time)
  13: 'asset',    // text -> doc.assets
  10: 'excluded', // napi -> dropped on purpose; see above
};

// A reference is a container name appearing verbatim in a module's source. That is how
// upstream names them — `import ... from"/$bunfs/root/chunk-*.js"` for modules,
// `readFileSync("/$bunfs/root/SKILL-*.md")` for assets — and measured on the real
// 2.1.246/248/251 providers every single non-JS row is referenced exactly once by literal
// name. One regex pass over the staged sources: 33 MB in ~35 ms, so this is free.
const BUNFS_REF = new RegExp(BUNFS + '\\/[^"\'`\\s\\\\)]+', 'g');

function graphReferences(sources) {
  const refs = new Set();
  for (const name of Object.keys(sources)) {
    const src = sources[name];
    if (typeof src !== 'string') continue;
    for (const m of src.matchAll(BUNFS_REF)) refs.add(m[0]);
  }
  return refs;
}

// Pure, so the policy it encodes is testable without a 200MB provider on disk.
// rows: the container's module table (loadGraphFull().rows — name + loader).
// sources/assets: what the staged graph will actually hand the target.
//
// A referenced name with NO row is not a finding: the carve cannot serve something the
// container does not contain, and upstream reading a path that isn't there is upstream's
// business. Only rows we HAD and dropped count.
function unservedReferences({ rows, sources, assets }) {
  const refs = graphReferences(sources);
  const served = new Set(Object.keys(sources));
  const assetNames = Object.keys(assets || {});
  for (const n of assetNames) served.add(n);
  const findings = [];
  let excludedByDecision = 0;
  for (const r of rows) {
    if (!refs.has(r.name) || served.has(r.name)) continue;
    if (LOADER_POLICY[r.loader] === 'excluded') { excludedByDecision += 1; continue; }
    findings.push({ name: r.name, loader: r.loader, policy: LOADER_POLICY[r.loader] || null });
  }
  return {
    references: refs.size,
    servedAssets: assetNames.length,
    referencedAssets: assetNames.filter((n) => refs.has(n)).length,
    excludedByDecision,
    findings,
  };
}

// ZERO FINDINGS MUST NOT BE A FREE PASS. This whole gate rests on one regex, and a regex that
// matches nothing reports a clean bill of health forever — the exact defect it exists to catch,
// wearing the gate's own uniform. So the scan has to prove it can still see before its silence
// means anything: a code-split graph wires its modules together with thousands of
// "/$bunfs/root/chunk-*.js" specifiers, and a provider that staged assets at all must be seen
// referencing at least one of them (measured: 166/166 on 2.1.250, 164/164 on 2.1.246).
function assertGraphServesWhatItReferences(res) {
  if (res.references === 0) {
    throw new Error('clode: the reference scan found no /$bunfs/root/... specifier anywhere in '
      + 'the staged graph. A code-split bundle is wired together by thousands of them, so this '
      + 'is the scanner going blind, not a clean bundle — refusing rather than reporting a pass '
      + 'it cannot back up.');
  }
  if (res.servedAssets > 0 && res.referencedAssets === 0) {
    throw new Error(`clode: the staged graph serves ${res.servedAssets} embedded asset(s) and the `
      + 'reference scan saw NONE of them referenced. Upstream has changed how it names assets (or '
      + 'the scan has gone blind); either way this gate can no longer tell a served row from a '
      + 'dropped one, so it refuses instead of passing.');
  }
  if (!res.findings.length) return;
  const { LOADER } = require('./bun-graph.cjs');
  const byLoader = new Map();
  for (const f of res.findings) {
    if (!byLoader.has(f.loader)) byLoader.set(f.loader, []);
    byLoader.get(f.loader).push(f.name);
  }
  const lines = [];
  for (const [loader, names] of byLoader) {
    lines.push(`  loader ${loader} (${LOADER[loader] || 'unknown to clode'}): ${names.length} row(s)`);
    for (const n of names.slice(0, 5)) lines.push(`    ${n}`);
    if (names.length > 5) lines.push(`    ... and ${names.length - 5} more`);
  }
  throw new Error(`clode: ${res.findings.length} row(s) are REFERENCED by the module graph but `
    + 'NOT SERVED by it:\n' + lines.join('\n')
    + '\n  A target built from this graph boots and then dies the first time one of these is read'
    + ' — which is what 2.1.246 (loader 13) and 2.1.251 (loader 5) each did to us.\n'
    + '  Declare the loader in LOADER_POLICY above — as served, or as an excluded-by-decision'
    + ' loader with the measurement that justifies it — and teach libexec/bun-graph.cjs'
    + ' (loadAssetsFromBytes) to stage it. scripts/probe/make-min-provider.cjs derives its kept set'
    + ' from LOADER_POLICY and needs no edit.');
}

function extractGraphToFile(binpath, out) {
  const { loadGraph, loadGraphFull, loadAssets } = require('./bun-graph.cjs');
  const { planGraph, classifyRequires } = require('./bun-graph-plan.cjs');
  const mods = loadGraph(binpath);
  const full = loadGraphFull(binpath);
  const assets = {};
  for (const [name, text] of loadAssets(binpath)) assets[name] = text;
  // Rewrite the safe CJS requires BEFORE planning, so planOrder sees the new import edges and
  // orders the targets ahead of their requirers. Doing it after planning would leave the order
  // stale and the compile would fail with "could not load" naming a module that is fine.
  const requireClasses = classifyRequires(mods);
  if (requireClasses.safe.length) {
    const rewritten = rewriteSafeRequires(
      Object.fromEntries([...mods.entries()]), requireClasses.safe);
    for (const [name, src] of Object.entries(rewritten)) mods.set(name, src);
  }
  const plan = planGraph(mods, full.entryName);
  const { sources, report } = transformGraph(plan.sources);

  // Same fail-loud contract as transform(): a hook that did not apply is REPORTED, on
  // stderr, every build. It is not fatal here for the same reason it is not fatal there
  // — the caller decides — but it is never silent. That distinction is the entire
  // reason patchUpdateHint went unnoticed for months.
  for (const r of report) {
    if (r.applied || r.benign) continue;
    process.stderr.write(`clode: hook ${r.key} NOT applied to the module graph — ${r.why}. `
      + 'The built target loses that behaviour; run inspect-claude-bundle --strict.\n');
  }

  const doc = {
    format: 'clode-bun-graph-v1',
    // The SAME prelude the CJS path prepends to cli.cjs (preludeFor: the provider's Bun, then PRELUDE). It installs globalThis.Bun and
    // __clodeCheckUpdate — the latter is what the autoupdater hooks call, so without it a
    // built target's update path is broken in a way that only shows up when a user
    // updates. Carried as data rather than re-derived, so the two paths cannot drift.
    prelude: preludeFor(providerBunOf(binpath)),
    entry: plan.entry,
    // TEXT ASSETS the bundle require()s by name — 164 of them in 2.1.246 (118 .md), zero
    // before it. Upstream moved prompt preambles and quickrefs out of JS into embedded
    // files, so a graph carrying only modules produces a target that boots and then dies
    // on its first turn: "cannot resolve /$bunfs/root/loopAutonomousPreamble-*.md".
    // They are NOT modules — nothing compiles or imports them — so they ride beside the
    // sources rather than in the compile order.
    assets: assets,
    order: plan.order,
    // Require edges that could NOT be converted: turning them into imports would close a
    // cycle. Recorded so the build can refuse on them by name rather than failing at runtime
    // on a leg. Always present; [] means there are none.
    cyclicRequires: requireClasses.cyclic,
    externals: plan.externals,
    moduleCount: plan.moduleCount,
    // The platform this graph was CARVED FOR, from the provider binary's container bytes.
    // Bun folds process.platform at carve time, so a graph is per-platform; recording it is
    // what lets a build refuse a darwin target blobulated from a linux carve rather than ship one
    // with the macOS credential store dead-coded away.
    providerPlatform: providerPlatformOf(binpath),
    sources,
  };
  // AFTER STAGING, BEFORE ANYTHING CONSUMES IT: every row this graph still points at must be
  // one this graph can hand over. See unservedReferences() above for the three releases that
  // shipped past this check because it did not exist.
  assertGraphServesWhatItReferences(unservedReferences({ rows: full.rows, sources, assets }));
  writeGraphJson(doc, out);                            // GRAPH-WRITE-PIECEWISE: JSON.stringify(doc)'s bytes, a module at a time
  return {
    name: plan.entry,
    units: plan.order.length,
    modules: plan.moduleCount,
    externals: plan.externals.length,
    hooks: report,
  };
}

// --- a code-split graph as ONE RUNNABLE FILE -----------------------------------
// extractGraphToFile() above stages a graph for the BLOBULATE path, which compiles each
// module to bytecode and preregisters it — that is how quaude gets its load-time win.
// Everything else that consumes an extracted bundle wants what the CJS path always
// gave it: `extract-claude-js <bin> <out>` produces ONE file you can run. About twenty
// test files and scripts/build-naude.mjs depend on exactly that contract.
//
// WHY THIS EXISTS AT ALL. When 2.1.243 went code-split, the blobulate path learned the new
// shape and nothing else did, so `clode build` went green while naude AND the entire
// oracle apparatus went dead — the agentic round-trips, the shim parity gate, and the
// tjs-vs-node extractor differential all stage a single file. The build path was
// verified by the thing it had broken.
//
// UPSTREAM'S MODULES ARE NOT REWRITTEN — that is the whole point, and the reason this
// is a loader rather than a bundler. A bundler would have to turn ESM into a CJS
// registry, which means editing minified text that is full of strings that look like
// code (see bun-graph-plan.cjs: prose containing `import`, a vendored JS parser, CSS in
// template literals). Get that wrong and a prompt string is silently mangled — in the
// binary whose JOB is to be the trusted reference. So the graph is carried verbatim and
// each host is told how to resolve it:
//
//   node  module.registerHooks() — synchronous resolve/load, v22.15+/v24+. naude
//         already requires >= v24 (scripts/build-naude.mjs:478).
//   tjs   compile in topological order (which registers each module), then evaluate
//         the entry. Identical to what the blobulate worker does, minus serialization.
//
// The graph is EMBEDDED rather than written beside the file, so the output is still
// exactly one path in and one runnable path out. That is what lets naude's SEA embed it
// unchanged and every existing caller keep working without being touched.
// EVERY GRAPH MODULE NEEDS AN import.meta THAT CARRIES `require`, and neither host
// supplies one to a module it did not evaluate:
//
//   tjs   attaches meta at DESERIALIZE (src/modules.c, fixupImportMetaRequire). quaude
//         only ever deserializes, so quaude is fine — but a runner that compiles the
//         graph in-process registers module defs that never went through that path, and
//         the entry's imports bind to THOSE. Measured: a non-entry module sees
//         import.meta.url === undefined and import.meta.require === undefined, while the
//         entry sees both.
//   node  has no import.meta.require at all. Nothing to attach it.
//
// Upstream's runtime chunk does `C = import.meta.require` at module scope and calls it as
// `S("stream")`, so on both hosts that failed with the engine's nameless "not a function"
// — the same shape as the FileHandle.chmod gap, and just as unhelpful.
//
// So we supply it, identically on both hosts: ONE generated line per module, using `??=`
// so a host that already did the right thing (tjs, for the entry and for anything
// deserialized) keeps its own value. This is a PREPEND of code we wrote, not an edit of
// upstream's text — the distinction bun-graph-plan.cjs's header draws, and the reason
// this is safe where a regex over minified source would not be. test/build/graph-runner.test.cjs
// asserts every module's body is byte-identical from line 2 on.
//
// COST, stated because it is real: upstream line N is line N+1 in a stack trace from a
// runner-hosted module. quaude's bytecode path is unaffected, so the two targets' traces
// differ by that one line.
function moduleWithMeta(name, src) {
  // The URL a Bun-built module would report. modules.c derives the same string from the
  // module name; deriving it here from the SAME name keeps the two in agreement.
  // ASSIGNED, NOT DEFAULTED, and that is the whole point of doing it here. `??=` left
  // each host to win where it already had an opinion, and their opinions differ: tjs
  // reports file:///$bunfs/root/chunk-x.js (what Bun reports, which is what upstream
  // parses) while node reported the runner's own clode-graph: URL — and upstream calls
  // fileURLToPath(import.meta.url) on it. One derived value, same on every host, is the
  // only version of this that cannot drift. It is also EXACTLY what the engine derives
  // from the same module name (src/modules.c), so tjs sees no change.
  //
  // RUNNER-META-DIR: and the module's DIRECTORY, as import.meta.dirname and Bun's alias
  // import.meta.dir, derived from the same name (`/$bunfs/root/chunk-x.js` -> `/$bunfs/root`).
  // Neither host supplies them to a runner-hosted module (measured 2026-09-26: node and tjs
  // both report undefined for both). Upstream reads them at startup (2.1.282 and 2.1.283 do;
  // 2.1.278 does not reach them): builtin plugins register `$K(import.meta.dir, ...)` and
  // resolve their home from `import.meta.dirname`, and node's path.join/resolve throw on
  // undefined, so the runner under node answered `-p` with nothing and exit 0 -- its command
  // loading never settled, after HEAD /api/hello and no POST -- and so did every naude built
  // from them. (tjs's shim path.join accepts undefined, which is why quaude did not notice.)
  // The derivation lives in libexec/module-meta.cjs, shared with quaude's blob (which had no dirname until 2026-11-25).
  return 'import.meta.require = globalThis.__quaudeRequire;' + moduleMetaAssignments(name)
    + '\n' + src;
}

// The inverse of moduleWithMeta's url: the module NAME a generated header's import.meta.url was
// derived from, which is the spelling every other module's `from"..."` uses for it. A POSIX carve
// names its modules /$bunfs/root/x.js (url file:///$bunfs/root/x.js); a win32 carve names them
// B:/~BUN/root/x.js, and the url gains a '/' before the drive (file:///B:/~BUN/root/x.js), which a
// reader that only strips "file://" keeps -- so its /B:/... matched no import and every cross-chunk
// resolution in a win32 carve came up empty (CI 44443821699: rg-resolution-accounted and
// every-tool-driven BROKEN on windows-latest only). Readers of a decoded carve use this, not
// their own strip. null for anything that is not a file:// url.
function moduleNameOfMetaUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('file://')) return null;
  const body = url.slice('file://'.length);
  return /^\/[A-Za-z]:/.test(body) ? body.slice(1) : body;
}

// GRAPH-WRITE-PIECEWISE (found by netbsd-sparc at 2.1.330: the 512MB guest's clode-builder was killed "out of
// swap" in the write that follows the SCC merge). A staged graph's JSON, and the runner that carries it as a string
// literal, used to be built WHOLE: JSON.stringify(doc) for graph.json, then a copy of every source with its meta
// header, its JSON, the JSON of that JSON and two replace() copies for cli.cjs, all alive at once beside the doc.
// That is several times the graph (2.1.283's 52.9MB provider already peaked past 1.4GB of RSS + swap there;
// 2.1.330's 76.4MB one could not fit). The same bytes are now produced piece by piece, one module (or one asset) at
// a time, and written as they are made: JSON's text of a string is each character's own escape, so the JSON of a
// concatenation is the concatenation of each piece's escapes, as long as no piece boundary splits a surrogate pair
// (every boundary here falls between ASCII punctuation). graphRunnerSource() is the same pieces joined, and
// test/build/graph-runner.test.cjs holds both writers byte-identical to the whole-string formulas.
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
// JSON.stringify(obj)'s text, in pieces: one per entry down to `depth` levels of plain objects, each entry's value
// whole below that. `mapSources` (name, src) -> src rewrites the top level's `sources` entries on the way.
function* jsonPieces(obj, depth, mapSources) {
  yield '{';
  let first = true;
  for (const k of Object.keys(obj)) {
    let v = obj[k];
    if (mapSources && k === 'sources' && isPlainObject(v)) {
      yield `${first ? '' : ','}${JSON.stringify(k)}:{`;
      first = false;
      let f = true;
      for (const n of Object.keys(v)) {
        const s = JSON.stringify(mapSources(n, v[n]));
        if (s === undefined) continue;
        yield `${f ? '' : ','}${JSON.stringify(n)}:${s}`;
        f = false;
      }
      yield '}';
      continue;
    }
    if (v !== null && typeof v === 'object' && typeof v.toJSON === 'function') v = v.toJSON(k);
    if (depth > 0 && isPlainObject(v)) {
      yield `${first ? '' : ','}${JSON.stringify(k)}:`;
      first = false;
      yield* jsonPieces(v, depth - 1, null);
      continue;
    }
    const s = JSON.stringify(v);
    if (s === undefined) continue;                     // undefined, a function, a symbol: JSON leaves the key out
    yield `${first ? '' : ','}${JSON.stringify(k)}:${s}`;
    first = false;
  }
  yield '}';
}
// graph.json's text: JSON.stringify(doc), in pieces.
const graphJsonPieces = (doc) => jsonPieces(doc, 1, (n, src) => src);
// Each piece of a generator written to `file` as it is made.
function writePieces(file, pieces) {
  const fd = fs.openSync(file, 'w');
  try { for (const p of pieces) fs.writeSync(fd, p); } finally { fs.closeSync(fd); }
}
function writeGraphJson(doc, file) { writePieces(file, graphJsonPieces(doc)); }
function writeGraphRunner(doc, file) { writePieces(file, graphRunnerPieces(doc)); }

function graphRunnerSource(doc) {
  return Array.from(graphRunnerPieces(doc)).join('');
}

function* graphRunnerPieces(doc) {
  // JSON.stringify twice = a valid JS string literal. U+2028/2029 are legal in JS
  // strings since ES2019 but not in every engine this output may meet, so escape them.
  // GRAPH-WRITE-PIECEWISE (above): the literal is JSON.stringify(JSON.stringify(doc with every source behind its
  // meta header)), made one piece at a time.
  const LIT = '\u0000clode-graph-literal\u0000';
  // FIRST LINE IS A CONTRACT, not decoration: node-shim's loader applies CJS text
  // transforms (`import(` rewriting, regex-flag fixups) to every CJS it evaluates, and
  // those would edit the 34MB of UPSTREAM SOURCE carried below. This marker turns them
  // off. Keep it byte-identical to GRAPH_RUNNER_MARKER in libexec/node-shim/loader.cjs;
  // test/build/graph-runner.test.cjs asserts they match.
  const text = `//clode:graph-runner:1
'use strict';
// GENERATED BY clode — a Claude Code code-split module graph, carried verbatim, plus
// the ~40 lines that make it runnable. Do not edit: rebuild with extract-claude-js.
const __CLODE_GRAPH = JSON.parse(${LIT});
(function () {
  const doc = __CLODE_GRAPH;
  const has = (n) => Object.prototype.hasOwnProperty.call(doc.sources, n);

  // The generated per-specifier shims call this to reach node builtins. It must NOT go
  // back through the graph: on node the resolve hook below intercepts require() too, so
  // a shim named "path" asking for "path" resolves to itself ("Cannot require() ES
  // Module ... in a cycle"). Asking for "node:path" is the escape hatch, and it is the
  // same module either way.
  let isBuiltin = null;
  try { isBuiltin = require('node:module').isBuiltin; } catch (e) { /* not node */ }
  const assets = doc.assets || {};
  globalThis.__quaudeRequire = function (n) {
    // Embedded text assets first: the bundle require()s these by their container name and
    // no host can resolve them from disk — they only exist inside the provider.
    if (Object.prototype.hasOwnProperty.call(assets, n)) return assets[n];
    if (isBuiltin && isBuiltin(n)) return require('node:' + String(n).replace(/^node:/, ''));
    return require(n);
  };

  // Upstream's modules reference \`Bun\` as a bare global and the autoupdater hooks call
  // __clodeCheckUpdate; both come from the prelude, which the CJS path got by being
  // prepended to cli.cjs. A graph has no single text to prepend to, so run it here —
  // from the SAME PRELUDE constant, carried as data, so the two paths cannot drift.
  (new Function('require', 'module', 'exports', '__filename', '__dirname', doc.prelude))(
    require, module, module.exports, __filename, __dirname);

  const tjs = globalThis.tjs;
  if (tjs && tjs.engine && typeof tjs.engine.compile === 'function') {
    // compile() resolves imports as it compiles and registers what it compiled, so a
    // topological order makes every import resolve with no filesystem access. Same
    // property the blobulate worker relies on (libexec/quaude-blobulate.js).
    const enc = new TextEncoder();
    let entry = null;
    for (const name of doc.order) {
      if (!has(name)) throw new Error('clode graph: no source for ' + name);
      let obj;
      try {
        obj = tjs.engine.compile(enc.encode(doc.sources[name]), name);
      } catch (e) {
        throw new Error('clode graph: compiling ' + name + ' failed: ' + e.message
          + ' (a "could not load" here means the staged order is not topological)');
      }
      // SERIALIZE THEN DESERIALIZE, exactly as the blobulate worker does. Handing
      // evalBytecode() a freshly COMPILED module aborts the engine (SIGABRT, no
      // diagnostic) once the graph is big enough to matter: \`--version\` survived it
      // and \`-p\` did not. The round-trip is the proven path (libexec/quaude-blobulate.js
      // compiles, serializes, and the loader deserializes), so the runner takes it too
      // rather than relying on a path nothing else exercises. Tracked in BACKLOG as an
      // engine bug in its own right — this is the workaround, not the fix.
      obj = tjs.engine.deserialize(tjs.engine.serialize(obj));
      if (name === doc.entry) entry = obj;
    }
    if (!entry) throw new Error('clode graph: entry ' + doc.entry + ' is not in the order');
    tjs.engine.evalBytecode(entry);
    return;
  }

  const SCHEME = 'clode-graph:';
  const url = (n) => SCHEME + encodeURIComponent(n);
  require('node:module').registerHooks({
    resolve(spec, ctx, next) {
      if (has(spec)) return { url: url(spec), shortCircuit: true };
      return next(spec, ctx);
    },
    load(u, ctx, next) {
      if (typeof u === 'string' && u.startsWith(SCHEME)) {
        return { format: 'module', source: doc.sources[decodeURIComponent(u.slice(SCHEME.length))], shortCircuit: true };
      }
      return next(u, ctx);
    },
  });
  // Evaluating the entry pulls in the whole graph in correct ESM order. A rejection
  // here must not become an unhandled rejection with exit 0 — a failed run reporting
  // success is a bug we have already shipped once.
  // BUILT BY INTERPOLATION RATHER THAN WRITTEN OUT, and this is not a style choice.
  // node-shim's loader rewrites the dynamic-import keyword to __tjsDynImport in every CJS
  // it evaluates — including THIS FILE, when clode itself runs under tjs. Spelled out
  // here, a clode-on-tjs emitted a runner whose node branch called __tjsDynImport, which
  // does not exist on node: a naude built by a tjs-hosted clode would have been dead on
  // arrival. Caught by test/shim/node-shim-bundle-extract.test.cjs, which requires the
  // extractor to produce byte-identical output on both hosts — 8 bytes in 39MB. The same
  // trap applies to any prose here that spells the keyword followed by a parenthesis.
  ${'import'}(url(doc.entry)).catch((e) => {
    // Message THEN frames: QuickJS's Error#stack carries no message line (V8's does), so
    // printing the stack alone leaves a quaude that died at startup saying only where, not
    // what. The startsWith guard keeps node from doubling it.
    var __st = e && e.stack ? String(e.stack) : '';
    var __head = String(e);
    console.error(__st ? (__st.indexOf(__head) === 0 ? __st : __head + '\\n' + __st) : __head);
    process.exit(1);
  });
})();
`;
  const at = text.indexOf(LIT);
  yield text.slice(0, at);
  yield '"';
  for (const p of jsonPieces(doc, 1, moduleWithMeta)) {
    yield JSON.stringify(p).slice(1, -1).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  }
  yield '"';
  yield text.slice(at + LIT.length);
}

// Same inputs as extractGraphToFile, same hooks, same fail-loud reporting — one file out.
function extractGraphRunnerToFile(binpath, out) {
  const tmp = out + '.graph-tmp.json';
  const res = extractGraphToFile(binpath, tmp);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(tmp, 'utf8'));
  } finally {
    try { fs.rmSync(tmp); } catch (e) { /* best effort */ }
  }
  writeGraphRunner(doc, out);
  return Object.assign({}, res, { bytes: fs.statSync(out).size });
}

function main(argv) {
  const pos = argv.filter((a) => !a.startsWith('-'));
  if (pos.length !== 2) {
    die(DOC);
  }
  const [binpath, out] = pos;
  let res;
  try {
    // ONE CONTRACT, BOTH SHAPES: callers ask for a runnable file and get one. Which
    // shape the provider is, is our problem, not theirs.
    res = isSplitBundle(binpath) ? extractGraphRunnerToFile(binpath, out) : extractToFile(binpath, out);
  } catch (e) {
    // Preserve the CLI's exact stderr + exit-1 contract (die's 'error: ' prefix +
    // the verification detail extractToFile carries in its message).
    die('error: ' + e.message);
  }
  process.stderr.write(`entry=${res.name || '<unknown>'}\nwrote ${out} (${res.bytes} bytes)\n`);
}

if (require.main === module) {
  main(process.argv.slice(2));
}

// WHICH PLATFORM'S BRANCHES SURVIVE IN A CARVE — read from the CONTAINER, never from the
// host, the filename, or a version string. Bun constant-folds `process.platform` at carve
// time, so a provider binary does not yield a portable graph: it yields a graph for ITS
// platform, with every other platform's branches dead-coded away. A darwin target blobulated
// from a linux carve is missing upstream's whole macOS credential store, which is how the
// 2026-08-27 quaude shipped unable to read the login Keychain — see
// test/build/provider-platform.test.cjs for the full account.
//
// Returns null on anything unrecognized rather than falling back to the host. Defaulting to
// the host is precisely how a linux carve passes for darwin: the caller has to be able to
// tell "not a container I know" apart from "a container for this platform".
// THE PROVIDER'S OWN BUN: its version and full revision, read out of the binary, for the shim's Bun.version and
// Bun.revision (and process.versions.bun, which the shim sets from Bun.version). Native answers what it was built with
// (2.1.337: 1.4.6, 1ed812db0cf7...); a hand-written value goes stale at the first bump that moves Bun. Every provider
// says it in one banner, `Bun v<version> (<first 9 of the revision>)`, and holds the whole revision elsewhere; both
// are found by a chunked scan (a provider is ~400 MB, so never read whole for this). -> { version, revision } or null.
// (The banner pattern lives inside: this file's CLI entry runs above its later top-level consts.)
function providerBunOf(binpath, { chunk = 8 << 20 } = {}) {
  const BUN_BANNER = /Bun v(\d+\.\d+\.\d+) \(([0-9a-f]{9})\)/;
  let fd;
  try { fd = fs.openSync(binpath, 'r'); } catch { return null; }
  try {
    const scan = (find) => {
      const buf = Buffer.alloc(chunk + 256);
      let carry = '';
      for (let pos = 0; ; pos += chunk) {
        const n = fs.readSync(fd, buf, 0, chunk, pos);
        if (n <= 0) return null;
        const text = carry + buf.toString('latin1', 0, n);
        const hit = find(text);
        if (hit) return hit;
        carry = text.slice(-256);
      }
    };
    const banner = scan((t) => BUN_BANNER.exec(t));
    if (!banner) return null;
    const full = new RegExp(banner[2] + '[0-9a-f]{31}');
    const rev = scan((t) => full.exec(t));
    return { version: banner[1], revision: rev ? rev[0] : null };
  } finally {
    try { fs.closeSync(fd); } catch { /* already failing */ }
  }
}

// The PRELUDE for one carve: the provider's Bun (above) first, so bun-shim reads it as it loads; then the shared text.
// A provider with no banner keeps the bare PRELUDE, said on stderr: the shim then answers its fallback, which is wrong.
function preludeFor(bun) {
  if (!bun) {
    process.stderr.write('clode: no `Bun v<version> (<revision>)` banner in the provider; Bun.version and '
      + 'process.versions.bun answer bun-shim.cjs\'s fallback, not the provider\'s. Run inspect-claude-bundle --strict.\n');
    return PRELUDE;
  }
  return `globalThis.__clodeProviderBun = ${JSON.stringify(bun)};\n` + PRELUDE;
}

function providerPlatformOf(binpath) {
  const buf = Buffer.alloc(16);
  let fd;
  try {
    fd = fs.openSync(binpath, 'r');
    if (fs.readSync(fd, buf, 0, 16, 0) < 8) return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already failing */ } }
  }
  // Mach-O thin (both endiannesses) and universal/fat. 0xcafebabe is also Java's class-file
  // magic, but a provider is an executable and on macOS that word is a fat binary.
  const magic = buf.readUInt32BE(0);
  if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe
    || magic === 0xcafebabe || magic === 0xcafebabf || magic === 0xbebafeca || magic === 0xbfbafeca) {
    return 'darwin';
  }
  if (buf[0] === 0x4d && buf[1] === 0x5a) return 'win32'; // PE/COFF 'MZ'
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    // ELF: e_ident[EI_OSABI]. Linux overwhelmingly ships SysV(0) rather than LINUX(3), so 0
    // reads as linux. That default is pragmatic WITHIN elf and can never produce 'darwin',
    // which is the distinction this gate exists to protect.
    switch (buf[7]) {
      case 2: return 'netbsd';
      case 6: return 'sunos';
      case 9: return 'freebsd';
      case 12: return 'openbsd';
      default: return 'linux';
    }
  }
  return null;
}

// WHICH ARCH'S CODE IS IN THE CONTAINER — the sibling of providerPlatformOf above, on the
// same terms: read from the container's own header, never from the host, the filename or a
// version string. Answers in NODE's arch vocabulary ('x64'/'arm64'/'ia32'/...), matching
// providerPlatformOf's node OS vocabulary, so ONE canonicalizer
// (scripts/canonical-name.cjs targetFromNode) turns the pair into our `<os>-<arch>` word
// and neither half grows a private spelling.
//
// WHY THE STORE NEEDS IT. The provider store's key is version x platform x arch. At fetch
// time both halves are known for free (the manifest platform string says them), but an
// EXISTING store holds version-only entries whose only remaining witness is the bytes. This
// is what lets those be re-keyed in place instead of re-downloaded, and — for a container
// we cannot identify — what lets us decline to invent a key rather than guess one.
//
// Returns null on anything unrecognized, INCLUDING a universal/fat Mach-O: a fat binary is
// not one arch, and claiming one of its slices would be the same lie as defaulting to the
// host.
const MACHO_CPU = {
  7: 'ia32', 0x01000007: 'x64', 12: 'arm', 0x0100000c: 'arm64',
  18: 'ppc', 0x01000012: 'ppc64', 0x0100000e: 'sparc64',
};
const ELF_MACHINE = {
  0x02: 'sparc', 0x03: 'ia32', 0x08: 'mips', 0x14: 'ppc', 0x15: 'ppc64',
  0x16: 's390x', 0x28: 'arm', 0x2b: 'sparc64', 0x3e: 'x64', 0xb7: 'arm64', 0xf3: 'riscv64',
};
const PE_MACHINE = { 0x014c: 'ia32', 0x8664: 'x64', 0xaa64: 'arm64', 0x01c4: 'arm' };
function providerArchOf(binpath) {
  let fd;
  const head = Buffer.alloc(64);
  try {
    fd = fs.openSync(binpath, 'r');
    if (fs.readSync(fd, head, 0, 64, 0) < 20) return null;
    const be = head.readUInt32BE(0);
    // Mach-O thin. feedface/feedfacf are host-order-as-written (fields BE here);
    // cefaedfe/cffaedfe are the byte-swapped spellings (fields LE). cafebabe/cafebabf and
    // their swaps are FAT — deliberately not answered.
    if (be === 0xfeedface || be === 0xfeedfacf) return MACHO_CPU[head.readUInt32BE(4)] || null;
    if (be === 0xcefaedfe || be === 0xcffaedfe) return MACHO_CPU[head.readUInt32LE(4)] || null;
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
      const m = head[5] === 2 ? head.readUInt16BE(18) : head.readUInt16LE(18); // EI_DATA
      return ELF_MACHINE[m] || null;
    }
    if (head[0] === 0x4d && head[1] === 0x5a) {
      // PE: e_lfanew at 0x3c points at the 'PE\0\0' signature; Machine is the u16 after it.
      const off = head.readUInt32LE(0x3c);
      const pe = Buffer.alloc(6);
      if (fs.readSync(fd, pe, 0, 6, off) < 6) return null;
      if (pe.readUInt32LE(0) !== 0x00004550) return null;
      return PE_MACHINE[pe.readUInt16LE(4)] || null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already failing */ } }
  }
}

// THE BYTES THOSE TWO READ, for a writer that must carry them (scripts/probe/make-min-provider.cjs
// prefixes a minimised provider with its source's header so both still answer). The first 64
// bytes hold Mach-O's and ELF's answers and PE's 'MZ'; PE's Machine sits at e_lfanew + 4, past
// them (0x7c in upstream's claude.exe), so a 64-byte prefix carried the platform but not the
// arch: a minimised win32 provider answered null to providerArchOf, and windows-latest's
// RG-VERSION-SIMD test read 'unknown' for an x64 native (CI 44443821699). For a PE the header
// runs through the Machine field; e_lfanew past 4KB is not a header we carry.
function containerHeader(buf) {
  let n = Math.min(64, buf.length);
  if (n === 64 && buf[0] === 0x4d && buf[1] === 0x5a) {
    const off = buf.readUInt32LE(0x3c);
    if (off <= 4096 && off + 6 <= buf.length) n = Math.max(n, off + 6);
  }
  return Buffer.from(buf.subarray(0, n));
}

// EVERY FACT THE BUILD READS OUT OF A PROVIDER BINARY ITSELF (not its module graph): the platform and arch (the
// container header) and its Bun (the banner). A minimised provider (scripts/probe/make-min-provider.cjs, which every CI leg
// builds from) must answer each the same as its source: it lost the arch once (CI 44443821699) and the Bun until
// 2026-12-07, each found by a consumer, late. make-min-provider's self-check compares this whole object, so a fact
// added here and not carried there fails it by name.
function providerFacts(binpath) {
  return { platform: providerPlatformOf(binpath), arch: providerArchOf(binpath), bun: providerBunOf(binpath) };
}

// The prefix a minimised provider carries so providerFacts answers for it as for its source: the container header,
// then the Bun banner and full revision as the source spells them, each NUL-ended (nothing that scans for a `...js\0`
// name can end in one: the banner ends ")" and the revision is hex).
function providerFactsHeader(srcPath) {
  const head = Buffer.alloc(4096 + 6);
  const fd = fs.openSync(srcPath, 'r');
  let n;
  try { n = fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  const parts = [containerHeader(head.subarray(0, n))];
  const bun = providerBunOf(srcPath);
  if (bun && bun.revision) {
    parts.push(Buffer.from(`\0Bun v${bun.version} (${bun.revision.slice(0, 9)})\0${bun.revision}\0`, 'latin1'));
  }
  return Buffer.concat(parts);
}

module.exports = {
  BUNFS,
  containerHeader,
  providerFacts,
  providerFactsHeader,
  BUNDLE_VERSION,
  moduleWithMeta,
  moduleNameOfMetaUrl,
  pickEntry,
  describeBundleFormat,
  patchDoctorWarnings,
  patchSnapshotBridge,
  patchAutoupdater,
  patchNativeAutoupdater,
  patchLegacyAutoupdater,
  patchManualUpdate,
  patchUpdateHint,
  patchUpdateNotice,
  patchRemoteControlUnavailable,
  remoteControlSite,
  snapshotGeneratorSite,
  REMOTE_CONTROL_PATCHED,
  transform,
  transformGraph,
  rewriteSafeRequires,
  verify,
  contentChecks,
  patchEmbeddedAssetReader,
  patchBuiltinPluginBundled,
  patchKeychainCapability,
  KEYCHAIN_PRELUDE,
  graphReferences,
  unservedReferences,
  assertGraphServesWhatItReferences,
  LOADER_POLICY,
  providerPlatformOf,
  providerArchOf,
  providerBunOf,
  preludeFor,
  extractToFile,
  extractGraphToFile,
  extractGraphRunnerToFile,
  graphRunnerSource,
  writeGraphJson,
  writeGraphRunner,
  isSplitBundle,
  main,
  PRELUDE,
};
