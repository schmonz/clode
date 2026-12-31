'use strict';
// BUILD-PATH INDEPENDENCE — make the absolute path a build ran from stop appearing in the
// engine it produces, decided by probing the compiler the build will actually run.
//
// THE MEASURED PROBLEM. As of 2026-09-20 the engine was byte-reproducible only when built
// from an IDENTICAL ABSOLUTE PATH. Two runs of test/lib/repro-double-build.cjs differing solely
// in their mkdtemp suffix -- same length, different characters -- produced 559224b9... and
// 5901f0fe..., and moving CLODE_TJS_OUT/CLODE_TJS_BUILD between two otherwise-identical
// builds changed 47 of 372 objects and the linked size (5,464,448 -> 5,466,496). The
// darwin-arm64 verdict therefore carried a caveat: "reproducible AT A FIXED BUILD PATH".
//
// That is enough for the property a cache threatens (same host, same place, twice), and it
// forecloses the stronger one: DIFFERENT MACHINE, SAME BYTES, which is what a
// rebuild-and-verify attestation would have to rest on. Two builds on two machines never
// share a build directory, so a verdict conditional on the build directory cannot travel.
//
// THE LEVER is reproducible-builds.org's: -ffile-prefix-map=OLD=NEW rewrites the path in
// BOTH the debug info and the preprocessor's __FILE__, so an object stops recording where
// it was compiled. Supported by gcc >= 8 and by clang; the older halves are
// -fdebug-prefix-map (gcc >= 4.3, debug info only) and -fmacro-prefix-map (gcc >= 8,
// __FILE__ only), and taking one without the other is the silent partial fix this repo
// keeps finding. It appeared NOWHERE here before this file.
//
// CAPABILITY PROBE, NOT A PLATFORM BRANCH -- house doctrine, and load-bearing rather than
// stylistic. This repo compiles the engine with Apple clang, six vintages of GNU gcc across
// eleven operating systems, MSVC cl, cosmocc and a NetBSD cross-toolchain built from source
// during the job. Whether a given one of those takes this flag turns on its version AND its
// vendor AND its driver mode, which no platform token reports. So: run it and ask.
//
// SIX OUTCOMES, deliberately not three: "refused the flag", "refused BOTH spellings",
// "could not be run at all" and "a toolchain file owns the flags" have different
// consequences, and an MSVC leg must land in a state that changes NOTHING rather than
// reaching for a lever it has never heard of.
//
//     file-prefix-map    cc takes -ffile-prefix-map        -> one flag per mapping
//     split-prefix-map   it takes the older PAIR instead   -> two flags per mapping
//     unsupported        it takes neither (this is cl)     -> nothing added
//     unavailable        it cannot be run at all           -> nothing added
//     opted-out          CLODE_TJS_FILE_PREFIX_MAP=0       -> nothing added, nothing run
//     cross-toolchain    a cmake toolchain file is in play -> nothing added, nothing run
//
// THAT LAST ONE IS NOT A PLATFORM BRANCH EITHER, and it is not timidity: it is the one
// place where ADDING this flag SUBTRACTS others. cmake seeds the CMAKE_<LANG>_FLAGS cache
// entry from CMAKE_<LANG>_FLAGS_INIT only when that entry does not already exist, so
// passing `-DCMAKE_C_FLAGS=` on the command line where the argv had none throws away
// everything the toolchain file set through _INIT -- netbsd's `--sysroot`, cosmo's
// `-isystem scripts/cosmo-compat`, the three darwin files' `-mmacosx-version-min` compat
// floor. CI run 35530707866 (2026-09-20) partitioned exactly on that: every leg with a
// toolchain file failed or was pending, every leg without one passed. Declining costs those
// legs nothing they had -- all 40 are `unproven` for path independence in
// test/lib/repro-verdicts.cjs -- and the way to give them the property is to deliver the
// mapping through the configure's CFLAGS/LDFLAGS environment, which cmake APPENDS to _INIT
// instead of replacing. That also reaches cmake's own try_compile probes, so it is its own
// piece of work.
//
// WHAT IS MAPPED, and what that costs. Two roots, to two fixed sentinels: the vendored
// source tree and the build directory. Mapping to a sentinel rather than to `.` is the
// reproducible-builds convention and it keeps __FILE__ ABSOLUTE, which matters because the
// only runtime reader of __FILE__ in this engine is txiki's assertion macro
// (src/utils.h:83) -- a relative path there would resolve against whatever directory the
// user happened to run quaude from. The visible cost is exactly that: an assertion failure
// now prints /clode/tjs/src/foo.c instead of a path on the build machine. Nothing in the
// engine OPENS a __FILE__ path, so nothing breaks; a build-machine path in a user-facing
// assertion was never useful to that user anyway.
//
// SHAPE: the same house pattern as scripts/build/ccache-launcher.cjs and
// scripts/build/ar-determinism.cjs -- pure decision functions plus injectable I/O seams, so a
// test can exercise every branch (including the ones this host cannot reach) without
// require()ing scripts/build-tjs.cjs, which runs a whole engine build the moment it loads.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { findTool } = require('../../libexec/clode-hosttools.cjs');

// The two fixed destinations. Absolute (see the __FILE__ note above), distinct from each
// other (which tree a file came from is information worth keeping; the property wanted is
// that the path is FIXED, not that it is gone), and obviously not a real directory on any
// machine, so a path that leaks through the mapping is recognisable on sight.
const SOURCE_SENTINEL = '/clode/tjs';
const BUILD_SENTINEL = '/clode/build';

function filePrefixMapOptedOut(env = process.env) {
  return env.CLODE_TJS_FILE_PREFIX_MAP === '0';
}

// Pure. The compile flags for a kind and a list of [from, to] mappings.
//
// ORDER: the caller passes the BUILD mapping first. If a build directory is placed inside
// the source tree the two prefixes overlap, and gcc and clang do not agree on whether the
// first or the last match wins; most-specific-first is correct under the "first match" rule
// and harmless under the other, because the sentinels are distinct either way.
function prefixMapFlags(kind, mappings) {
  const out = [];
  for (const [from, to] of mappings || []) {
    if (kind === 'file-prefix-map') {
      out.push(`-ffile-prefix-map=${from}=${to}`);
    } else if (kind === 'split-prefix-map') {
      // BOTH halves, always. -fdebug-prefix-map alone leaves __FILE__ carrying the build
      // path; -fmacro-prefix-map alone leaves the debug info carrying it. Half of this is
      // a fix that reads as done and is not.
      out.push(`-fdebug-prefix-map=${from}=${to}`);
      out.push(`-fmacro-prefix-map=${from}=${to}`);
    } else {
      throw new Error(`prefixMapFlags: unknown kind '${kind}'`);
    }
  }
  return out;
}

// BOTH SPELLINGS OF EACH ROOT: the path as this build names it, and the path the operating
// system resolves it to.
//
// MEASURED 2026-09-20, and this is the whole reason the first attempt at this feature
// measured as a no-op on txiki's own 46 objects. On macOS /var is a symlink to /private/var;
// the compiler records DWARF's DW_AT_comp_dir from getcwd(), which resolves it, while
// build-tjs.cjs composes its build dir from CLODE_TJS_BUILD, which does not. Two different
// strings for one directory, and a prefix map only ever matches a string. The flag was
// present, accepted and logged, and rewrote nothing.
//
// PORTABLE, not a darwin branch: any host whose build path goes through a symlink -- a
// /home -> /usr/home BSD, an automounted network path, a container bind mount -- has the
// same shape, and asking the OS which is which costs one lstat.
//
// REALPATH FIRST, then the literal: they are different strings so order cannot change the
// outcome here, but it keeps the more-resolved form ahead of the less-resolved one, which
// is the direction any future nesting would want.
function expandMappings(pairs, { realpathFn = fs.realpathSync } = {}) {
  const out = [];
  const seen = new Set();
  for (const [from, to] of pairs || []) {
    let real = from;
    try { real = realpathFn(from); } catch { /* not created yet: the literal is all there is */ }
    for (const candidate of [real, from]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      out.push([candidate, to]);
    }
  }
  return out;
}

function defaultMkdtemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// THE PROBE. It COMPILES -- there is no other honest way to know, since the answer turns on
// the driver's own argument table. Cheap: one (at most two) compiles of a four-line file.
//
// -Werror is on the probe line deliberately: several drivers report an unrecognised -f
// argument as a WARNING and carry on, which would otherwise read as acceptance while the
// flag did nothing at all. With -Werror that warning is a non-zero exit, i.e. the same
// answer as a refusal, which is the answer that leads to the safe behaviour.
//
// Exit 0 is still not quite enough on its own -- a driver that shrugged without producing
// anything would look like success -- so the object has to EXIST. Same trap
// ar-determinism.cjs closes for `ar qcD`.
function probeFilePrefixMap({
  cc = 'cc', execFileSyncFn = execFileSync, mkdtempFn = defaultMkdtemp, existsFn = fs.existsSync,
} = {}) {
  const dir = mkdtempFn('clode-fpm-probe-');
  try {
    const src = path.join(dir, 'probe.c');
    fs.writeFileSync(src, 'int clode_file_prefix_map_probe(void) { return 0; }\n');
    const mapping = [[dir, '/clode/probe']];
    let sawEnoent = false;
    for (const kind of ['file-prefix-map', 'split-prefix-map']) {
      const obj = path.join(dir, `${kind}.o`);
      try {
        execFileSyncFn(cc, [...prefixMapFlags(kind, mapping), '-Werror', '-c', src, '-o', obj],
          { stdio: 'ignore' });
      } catch (e) {
        if (e && e.code === 'ENOENT') sawEnoent = true;
        continue;
      }
      if (existsFn(obj)) return kind;
    }
    return sawEnoent ? 'unavailable' : 'unsupported';
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// ---- WHICH compiler to probe ------------------------------------------------------------
//
// Same four-way resolution, and the same honest limit, as scripts/build/ar-determinism.cjs's
// resolveArchivers: `cmake-args` and `toolchain-file` are readings, `path` is an assumption,
// and the assumption is CHECKED after the configure against what cmake actually recorded
// (cacheMismatchWarning below) rather than merely documented.
//
// Unlike the archiver case, a wrong guess here is not bounded to a hard build failure: a
// compiler that would have taken the flag but was not probed simply keeps baking paths in,
// silently. That is why the mismatch warning exists and why the log line names its source.
function compilerFromToolchainFile(toolchainFile, {
  execFileSyncFn = execFileSync, mkdtempFn = defaultMkdtemp, env = process.env,
} = {}) {
  if (!toolchainFile) return null;
  const dir = mkdtempFn('clode-fpm-toolchain-');
  try {
    const script = path.join(dir, 'resolve-cc.cmake');
    const answer = path.join(dir, 'answer.txt');
    const asCmakePath = String(toolchainFile).split(path.sep).join('/');
    const asAnswerPath = answer.split(path.sep).join('/');
    fs.writeFileSync(script, `include("${asCmakePath}")\n`
      + `file(WRITE "${asAnswerPath}" "CLODE_CC=\${CMAKE_C_COMPILER}\n")\n`);
    execFileSyncFn('cmake', ['-P', script], { encoding: 'utf8', stdio: 'ignore', env });
    const text = fs.readFileSync(answer, 'utf8');
    const line = text.split('\n').reverse().find((l) => l.trim().startsWith('CLODE_CC='));
    const cc = line ? line.trim().slice('CLODE_CC='.length).trim() : '';
    return cc ? { cc } : null;
  } catch {
    return null;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function resolveCompiler({
  cmakeArgs = [], toolchainFile = '', env = process.env,
  findToolFn = findTool, toolchainResolver = compilerFromToolchainFile,
} = {}) {
  const prefix = '-DCMAKE_C_COMPILER=';
  const explicit = (cmakeArgs || []).filter((a) => typeof a === 'string' && a.startsWith(prefix));
  if (explicit.length) {
    return { cc: explicit[explicit.length - 1].slice(prefix.length), source: 'cmake-args' };
  }
  if (toolchainFile) {
    const fromFile = toolchainResolver(toolchainFile, { env });
    if (fromFile && fromFile.cc) return { cc: fromFile.cc, source: 'toolchain-file' };
    return { cc: findToolFn('cc', { env }) || 'cc', source: 'path-after-toolchain-file-failed' };
  }
  return { cc: findToolFn('cc', { env }) || 'cc', source: 'path' };
}

// ---- the decision, as ONE value ---------------------------------------------------------
//
// THE NEGATIVE PROPERTY, same as ccache's and ar-determinism's: every state except
// file-prefix-map and split-prefix-map must leave the cmake argument list byte-identical to
// its pre-feature self. There is no clearing flag: the flags ride inside CMAKE_C_FLAGS,
// which build-tjs.cjs passes explicitly on every configure, so a build dir configured once
// WITH them and reconfigured by an opted-out run gets the opted-out value.
function filePrefixMapDecision({
  cc = 'cc', source = 'path', mappings = [], env = process.env, probeFn = probeFilePrefixMap,
  crossFile = '',
} = {}) {
  if (filePrefixMapOptedOut(env)) {
    return { state: 'opted-out', cc, source, mappings, flags: [] };
  }
  // Before the probe, not after: an answer this decision cannot use is not worth a compile.
  if (crossFile) {
    return { state: 'cross-toolchain', cc, source, mappings, crossFile, flags: [] };
  }
  const state = probeFn({ cc });
  const base = { state, cc, source, mappings };
  if (state === 'file-prefix-map' || state === 'split-prefix-map') {
    return { ...base, flags: prefixMapFlags(state, mappings) };
  }
  return { ...base, flags: [] };
}

// The ONE line scripts/build-tjs.cjs prints on every configure, whichever way it went.
// PLAIN ASCII and a fixed `build-tjs: file-prefix-map: ` prefix, asserted exactly in
// test/build/file-prefix-map.test.cjs: CI logs get grepped for it, and the Windows console
// mangles anything else.
//
// A STATE THIS FUNCTION DOES NOT KNOW IS AN ERROR, not an empty string. A blank line reads
// as "no decision was made", which is the failure mode the whole log-the-decision pattern
// exists to prevent, and it would be introduced by the most likely future edit.
function describeFilePrefixMapDecision(decision) {
  const { state, cc, source, mappings, crossFile } = decision || {};
  const where = `cc=${cc} source=${source}`;
  const maps = (mappings || []).map(([from, to]) => `${from}=${to}`).join(' ');
  if (state === 'file-prefix-map') {
    return `build-tjs: file-prefix-map: FILE ${where} (-ffile-prefix-map accepted; ${maps})`;
  }
  if (state === 'split-prefix-map') {
    return `build-tjs: file-prefix-map: SPLIT ${where} (-ffile-prefix-map refused, the older `
      + `-fdebug-prefix-map/-fmacro-prefix-map pair accepted; ${maps})`;
  }
  if (state === 'unsupported') {
    return `build-tjs: file-prefix-map: NONE ${where} (this compiler takes neither `
      + '-ffile-prefix-map nor the -fdebug-prefix-map/-fmacro-prefix-map pair, so the '
      + 'absolute build path stays baked into these objects and this leg is NOT '
      + 'path-independent. MSVC cl is the known case; its own lever is /PATHMAP plus '
      + 'link.exe /Brepro, neither of which this repo uses yet)';
  }
  if (state === 'unavailable') {
    return `build-tjs: file-prefix-map: NONE ${where} (could not run it, so no compile `
      + 'flags were changed)';
  }
  if (state === 'opted-out') {
    return 'build-tjs: file-prefix-map: NONE (opted out: CLODE_TJS_FILE_PREFIX_MAP=0)';
  }
  if (state === 'cross-toolchain') {
    return `build-tjs: file-prefix-map: NONE ${where} (DECLINED: ${crossFile} is in play, `
      + 'and a -DCMAKE_C_FLAGS= on the command line where there was none would DISCARD that '
      + "file's CMAKE_C_FLAGS_INIT -- cmake seeds the cache entry from _INIT only when it "
      + 'does not already exist. That is the --sysroot, the -isystem and the '
      + '-mmacosx-version-min floor. This leg keeps baking its build path into its objects '
      + 'and is NOT path-independent; giving it the property means routing the mapping '
      + 'through the configure environment, which cmake appends to _INIT)';
  }
  throw new Error(`unknown file-prefix-map state '${state}' — describeFilePrefixMapDecision `
    + 'must be taught every state filePrefixMapDecision can return, or a build silently logs '
    + 'nothing about a decision that changes whether its bytes depend on where it ran');
}

// The call site's single move, so the decision that was LOGGED is the decision that is
// APPLIED.
//
// INTO CMAKE_C_FLAGS, and appended to whatever is already there. That variable is the one
// place a flag reaches all nine add_subdirectory() projects (quickjs, mimalloc, libuv,
// sqlite3, wurl, miniz, mbedtls, libwebsockets, wamr) as well as txiki's own targets:
// cmake initialises each subdirectory's scope from it, and every subproject here that
// touches it APPENDS (`set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} ...")`) rather than replacing.
// A target_compile_options on `tjs` would have reached one project of ten. Reach is
// VERIFIED after the configure by scanning the generated build.ninja, not assumed -- the
// archive work found a cache-level setting reaching only 11 of 14 archives.
//
// The LAST -DCMAKE_C_FLAGS is the one extended, because that is the one cmake obeys.
function applyFilePrefixMapDecision(cmakeArgs, decision) {
  return appendToCmakeFlag(cmakeArgs, '-DCMAKE_C_FLAGS=', (decision && decision.flags) || []);
}

// Shared by both apply functions. Extends the LAST occurrence of a `-D<VAR>=` argument,
// which is the one cmake obeys, and creates it only when there is none — so the static
// leg's `-DCMAKE_EXE_LINKER_FLAGS=-static` and the non-Apple legs' -Wno-error demotions
// survive, instead of being shadowed by a second copy of the same -D.
function appendToCmakeFlag(cmakeArgs, prefix, flags) {
  if (!flags || flags.length === 0) return cmakeArgs;
  let last = -1;
  for (let i = 0; i < cmakeArgs.length; i++) {
    if (typeof cmakeArgs[i] === 'string' && cmakeArgs[i].startsWith(prefix)) last = i;
  }
  if (last === -1) cmakeArgs.push(prefix + flags.join(' '));
  else cmakeArgs[last] = `${cmakeArgs[last]} ${flags.join(' ')}`;
  return cmakeArgs;
}

// ---- THE LINKER'S OWN COPY OF THE PATHS -------------------------------------------------
//
// MEASURED 2026-09-20. With every object byte-identical across two build paths, the linked
// engine still differed by 1040 bytes, all of it in the symbol table: 46 N_OSO stabs, which
// is ld64's DEBUG MAP. With -g on (txiki's own CMakeLists adds it) the linker records the
// ABSOLUTE PATH of every object it read, so a longer build directory makes a longer binary.
//
// -ffile-prefix-map cannot reach this: it is a COMPILER flag, and these paths are written by
// the linker from its own command line. ld64's lever is `-oso_prefix <path>`, which STRIPS
// that prefix, leaving `CMakeFiles/tjs.dir/src/foo.c.o`. GNU ld does not record object paths
// at all and rejects the option — the right outcome there is to add nothing.
//
// SAME PROBE SHAPE, and one extra trap: ld64 ACCEPTS a prefix that matches nothing, exits 0
// and strips nothing (measured by hand: `-Wl,-oso_prefix,/tmp/osotest/` left
// `OSO /private/tmp/osotest/m.o` untouched). So the prefix is resolved through the same
// realpath move the compiler mapping needed, and it carries a trailing separator so a
// sibling directory cannot be half-stripped.
function probeOsoPrefix({
  cc = 'cc', execFileSyncFn = execFileSync, mkdtempFn = defaultMkdtemp, existsFn = fs.existsSync,
} = {}) {
  const dir = mkdtempFn('clode-oso-probe-');
  try {
    const src = path.join(dir, 'probe.c');
    fs.writeFileSync(src, 'int main(void) { return 0; }\n');
    const exe = path.join(dir, 'probe.out');
    try {
      execFileSyncFn(cc, ['-g', `-Wl,-oso_prefix,${dir}/`, src, '-o', exe], { stdio: 'ignore' });
    } catch (e) {
      return e && e.code === 'ENOENT' ? 'unavailable' : 'unsupported';
    }
    return existsFn(exe) ? 'oso-prefix' : 'unsupported';
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// ONE KNOB for both levers: CLODE_TJS_FILE_PREFIX_MAP=0 turns off the compiler mapping AND
// this. They are two halves of one property, and a build that maps its objects but not its
// debug map is the silent partial fix in a new costume.
function osoPrefixDecision({
  cc = 'cc', source = 'path', prefix = '', env = process.env,
  probeFn = probeOsoPrefix, realpathFn = fs.realpathSync, crossFile = '',
} = {}) {
  if (filePrefixMapOptedOut(env)) {
    return { state: 'opted-out', cc, source, prefix, flags: [] };
  }
  // BOTH halves decline together, for the same reason the opt-out turns off both: the
  // darwin toolchain files carry the compat floor in CMAKE_EXE_LINKER_FLAGS_INIT too, so
  // declining only the compiler half would still take the floor out of the link line.
  if (crossFile) {
    return { state: 'cross-toolchain', cc, source, prefix, crossFile, flags: [] };
  }
  const state = probeFn({ cc });
  let resolved = prefix;
  try { resolved = realpathFn(prefix); } catch { /* not created yet: use the literal */ }
  const withSep = resolved.endsWith(path.sep) || resolved.endsWith('/') ? resolved : `${resolved}/`;
  const base = { state, cc, source, prefix: withSep };
  if (state !== 'oso-prefix') return { ...base, flags: [] };
  return { ...base, flags: [`-Wl,-oso_prefix,${withSep}`] };
}

function describeOsoPrefixDecision(decision) {
  const { state, cc, source, prefix, crossFile } = decision || {};
  if (state === 'oso-prefix') {
    return `build-tjs: oso-prefix: STRIP cc=${cc} source=${source} (ld accepts -oso_prefix; `
      + `the debug map will record object names relative to ${prefix})`;
  }
  if (state === 'unsupported') {
    return `build-tjs: oso-prefix: NONE cc=${cc} source=${source} (this linker rejects `
      + '-oso_prefix. On GNU ld that is correct and costs nothing, because it does not '
      + 'record object paths in the linked output at all)';
  }
  if (state === 'unavailable') {
    return `build-tjs: oso-prefix: NONE cc=${cc} source=${source} (could not run it, so no `
      + 'linker flags were changed)';
  }
  if (state === 'opted-out') {
    return 'build-tjs: oso-prefix: NONE (opted out: CLODE_TJS_FILE_PREFIX_MAP=0)';
  }
  if (state === 'cross-toolchain') {
    return `build-tjs: oso-prefix: NONE cc=${cc} source=${source} (DECLINED: ${crossFile} `
      + 'is in play, and a -DCMAKE_EXE_LINKER_FLAGS= created here would DISCARD that file\'s '
      + 'CMAKE_EXE_LINKER_FLAGS_INIT -- on the darwin cross files that is the '
      + '-mmacosx-version-min compat floor, and losing it BUILDS GREEN)';
  }
  throw new Error(`unknown oso-prefix state '${state}' — describeOsoPrefixDecision must be `
    + 'taught every state osoPrefixDecision can return');
}

function applyOsoPrefixDecision(cmakeArgs, decision) {
  return appendToCmakeFlag(cmakeArgs, '-DCMAKE_EXE_LINKER_FLAGS=',
    (decision && decision.flags) || []);
}

// ---- after the configure: did cmake agree with the compiler this probed? -----------------
//
// Pure. '' when they agree or there is nothing to compare, otherwise the loud line. Compared
// by basename without .exe, the same normalisation ccache-launcher.cjs uses: `/usr/bin/cc`
// and `cc` are the same fact, `cc` and `clang` are not.
function ccCacheMismatchWarning({ decision, cacheCc } = {}) {
  if (!decision || !cacheCc) return '';
  const norm = (p) => String(p || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
  if (norm(decision.cc) === norm(cacheCc)) return '';
  return `build-tjs: file-prefix-map: WARNING probed ${decision.cc} but cmake chose ${cacheCc} `
    + `(state=${decision.state} source=${decision.source}) -- the path-mapping decision was `
    + 'made about a different program than the build will run';
}

function cmakeCacheCc(buildDir, { fsm = fs } = {}) {
  try {
    const text = fsm.readFileSync(path.join(buildDir, 'CMakeCache.txt'), 'utf8');
    const line = text.split('\n').find((l) => l.startsWith('CMAKE_C_COMPILER:'));
    return line ? line.slice(line.indexOf('=') + 1).trim() : '';
  } catch {
    return '';
  }
}

module.exports = {
  SOURCE_SENTINEL, BUILD_SENTINEL,
  filePrefixMapOptedOut, prefixMapFlags, expandMappings, probeFilePrefixMap,
  compilerFromToolchainFile, resolveCompiler,
  filePrefixMapDecision, describeFilePrefixMapDecision, applyFilePrefixMapDecision,
  probeOsoPrefix, osoPrefixDecision, describeOsoPrefixDecision, applyOsoPrefixDecision,
  ccCacheMismatchWarning, cmakeCacheCc,
};
