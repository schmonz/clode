'use strict';
// clode-launch: the launcher's pure core. Upstream's own updater writes `versions/<version>` (an executable per
// release); clode chooses the newest, prepares it (runs it as-is, or blobulates it into a baude), sets the launch
// environment, and prunes old versions. Nothing here writes into upstream's versions dir except to delete in prune.
// The baude route keeps its inputs (upstream's linux-x64-musl builds) in `${clodeDataDir}/baude-inputs/` and its
// outputs in `${clodeDataDir}/baude/`, never in upstream's versions/ (inputsDir says why).
const fs = require('node:fs');
const path = require('node:path');
const { compareVersions } = require('./version-compare.cjs');
const { clodeDataDir } = require('./clode-paths.cjs');
// The one home of "is this an executable file" (X_OK does not answer that on Windows; test/windows-path-ratchet).
const { isExecutableFile } = require('./path-lookup.cjs');
const { checkLauncherFloor } = require('./machine-code-policy.cjs');
const { payloadHash, blobulateBaude, readTrailerFromFile, carriesBlink, hostTag } = require('./baude-blobulate.cjs');
const { elfFacts } = require('./upstream-format.cjs');

const KEEP_NEWEST = 2;

// Upstream's own location, per its "externally managed launcher" message.
function versionsDir(env = process.env) {
  const xdg = env.XDG_DATA_HOME || path.join(env.HOME || require('node:os').homedir(), '.local', 'share');
  return path.join(xdg, 'claude', 'versions');
}

// WHERE A ROUTE'S VERSIONS LIVE. The upstream route: upstream's own versions/, which its updater fills (mode B). The
// baude route: ${clodeDataDir}/baude-inputs, which only `clode update` (and the first launch's fetch) fills (mode A).
// Kept apart because the baude input is the linux-x64-musl build whatever the host is: on a glibc Linux host opted in
// with CLODE_FORCE_ROUTE=baude, a musl build in the SHARED versions/ would be the newest version there, and once the
// opt-in is dropped the upstream route would run it natively on a host with no /lib/ld-musl-x86_64.so.1. Keeping baude's
// inputs out of versions/ leaves the upstream route exactly as it is for native users (it gains no check and never
// sees a musl file), where the other fix, the upstream route refusing a musl build on a glibc host, would add an ELF
// read to every native launch and still leave the user stuck until they deleted the file.
function baudeInputsDir(env) { return path.join(clodeDataDir(env), 'baude-inputs'); }
function inputsDir(route, env) { return route === 'baude' ? baudeInputsDir(env) : versionsDir(env); }

function isVersion(name) {
  try { compareVersions(name, '0'); return true; } catch { return false; }
}

// Valid entries, newest first. A name that is not a version (`2.1.353.tmp`, a partial download) or a file that is
// not executable is not a candidate.
function validVersions(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names
    .filter((n) => isVersion(n) && isExecutableFile(path.join(dir, n)))
    .sort((a, b) => compareVersions(b, a))
    .map((n) => ({ version: n, path: path.join(dir, n) }));
}

function selectVersion(dir) {
  return validVersions(dir)[0] || null;
}

// Is process `pid` alive on this host? kill(pid, 0) sends nothing: ESRCH means no such process; EPERM means one
// exists that we may not signal (alive). Anything else is answered "alive", so a sweep never removes on a guess.
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// Removes the regular files in `dir` whose name matches `pattern` (its first group is the pid of the process that
// wrote them) and whose writer is dead: a temp file a killed fetch or blobulate left behind (Ctrl-C during the first
// ~324 MB fetch, for one). A live writer's file is its work in progress and is left alone. Returns the removed paths.
// ONLY THIS HOST'S: a temp name ends in <host>.<pid> (baude-blobulate.cjs partialOwner), and `kind` matches only names
// whose host is this one, because a pid means nothing on another host sharing the directory over NFS. A temp that
// cannot be removed (a permission, a busy NFS file) is skipped with a note on stderr: a sweep is tidying, and must not
// stop the fetch or blobulate that asked for it.
function sweepDeadPartials(dir, kind, { host = hostTag(), stderr = process.stderr } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const pattern = kind(host);
  const removed = [];
  for (const n of names) {
    const m = pattern.exec(n);
    if (!m) continue;
    const pid = Number(m[1]);
    const p = path.join(dir, n);
    if (!(pid > 0) || pid === process.pid || pidAlive(pid)) continue;
    try { if (!fs.lstatSync(p).isFile()) continue; } catch { continue; }
    try { fs.rmSync(p, { force: true }); } catch (e) {
      stderr.write(`clode: leaving ${p}, a temp file a stopped clode left, which cannot be removed (${e.message})\n`);
      continue;
    }
    removed.push(p);
  }
  return removed;
}
// What fetchIntoVersions (clode-launcher.cjs) and blobulateBaude (baude-blobulate.cjs) name their temp files, for the
// given host tag (no dots, so it is matched whole). The group is the pid. Also matched: the names from before the host
// tag (`.<ver>.clode-partial.<pid>`, `<ver>.tmp.<pid>`), whose host cannot be told, so a dead pid on this host is
// taken as theirs; without this a ~324 MB partial left by an earlier clode would never be swept.
const FETCH_PARTIAL = (host) => new RegExp(`^\\..+\\.clode-partial\\.(?:${host}\\.)?(\\d+)$`);
const BLOBULATE_PARTIAL = (host) => new RegExp(`^.+\\.tmp\\.(?:${host}\\.)?(\\d+)$`);

// THE BAUDE INPUT IS linux-x64-musl ONLY (a Global Constraint): baude carries the musl loader, and Blink runs claude
// against it. On a glibc Linux host versions/ holds upstream's linux-x64 build (fetched by clode, or by upstream's
// own updater). Blobulating that one would hand a glibc program baude's musl loader (patch 0005 points the cached
// claude's PT_INTERP at it): what that does is UNVERIFIED, and never intended.
// Told apart by PT_INTERP, MEASURED 2026-12-19 on 2.1.353 (first 64 KiB of each build, read by elfFacts and by
// readelf -l): linux-x64 -> /lib64/ld-linux-x86-64.so.2, linux-x64-musl -> /lib/ld-musl-x86_64.so.1.
// null when `file` is the musl build, else the refusal, naming what was found.
const MUSL_LOADER = 'ld-musl-x86_64.so.1';
function baudeInputProblem(file) {
  let facts;
  try { facts = elfFacts(file); } catch (e) { return refuseInput(file, `it cannot be read as ELF: ${e.message}`); }
  if (!facts) return refuseInput(file, 'it is not an ELF executable');
  if (facts.cls !== 2 || facts.data !== 1 || facts.machine !== 62) {
    return refuseInput(file, `it is an ELF for machine ${facts.machine} (class ${facts.cls}, data ${facts.data}), `
      + 'not 64-bit x86-64');
  }
  if (!facts.interp) return refuseInput(file, 'it names no ELF interpreter (a static build)');
  if (path.posix.basename(facts.interp) === MUSL_LOADER) return null;
  const what = /ld-linux/.test(facts.interp) ? ', the glibc build' : '';
  return refuseInput(file, `its ELF interpreter is ${facts.interp}${what}`);
}
function refuseInput(file, found) {
  return `clode: ${file} is not upstream's linux-x64-musl build (${found}); baude runs only linux-x64-musl. `
    + 'Remove it, then run `clode update` to fetch the musl build';
}

// Paths relative to scripts/build-blink.sh's output. Only these files may
// travel with a native builder. Build logs and private translations stay out.
const BLINK_BUNDLE_FILES = Object.freeze([
  'blink', 'LICENSE.blink', 'musl/lib/ld-musl-x86_64.so.1', 'musl/LICENSE.musl',
]);

function kitHash(bytes) {
  return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
}

// Wrapper dispatch only needs the current kit's name, without extraction.
// The builder manifest has already been verified by quaude-bootstrap.
function blinkKitId(vfs) {
  if (vfs?.manifest?.role !== 'builder') return null;
  const names = BLINK_BUNDLE_FILES.map(file => 'blink/' + file);
  const members = vfs.manifest.members || {};
  if (!names.some(name => members[name] || vfs.files.has(name))) return null;
  return kitHash(names.map(name => {
    const digest = members[name]?.sha256;
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('clode: embedded ' + name + ' failed integrity check');
    return digest;
  }).join(':'));
}

function baudeOutputDir(env, vfs = globalThis.__quaudeVFS) {
  const base = path.join(clodeDataDir(env), 'baude');
  const kit = blinkKitId(vfs);
  return kit ? path.join(base, kit) : base;
}

function checkOutputDir(dir, create) {
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (st && (!st.isDirectory() || (typeof process.getuid === 'function' &&
      (st.uid !== process.getuid() || (st.mode & 0o002)))))
    throw new Error('clode: unsafe baude output directory ' + dir);
}

function embeddedBlink(env = process.env, vfs = globalThis.__quaudeVFS) {
  const id = blinkKitId(vfs);
  if (!id) return null;
  const kit = BLINK_BUNDLE_FILES.map(file => {
    const name = 'blink/' + file;
    const data = vfs.files.get(name);
    const expected = vfs.manifest.members[name];
    if (!data?.length || data.length !== expected.len || kitHash(data) !== expected.sha256)
      throw new Error('clode: embedded ' + name + ' failed integrity check');
    return { file, data, digest: expected.sha256, mode: path.basename(file).startsWith('LICENSE.') ? 0o600 : 0o700 };
  });

  // A shared home can see builders from several hosts. A digest names an
  // immutable set so a second builder cannot swap Blink out under a launch.
  const dataDir = clodeDataDir(env);
  const base = path.join(dataDir, 'blink-bundles');
  const root = path.join(base, id);
  const uid = process.getuid();
  // Match baudeShellPrefix's ownership rule for the user's data directory.
  for (const dir of [dataDir, base, root, path.join(root, 'musl'), path.join(root, 'musl', 'lib')]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = dir === dataDir ? fs.statSync(dir) : fs.lstatSync(dir);
    if (!st.isDirectory() || st.uid !== uid || (st.mode & (dir === dataDir ? 0o002 : 0o077)))
      throw new Error('clode: unsafe Blink cache directory ' + dir);
  }
  // Publish only verified bytes, via same-filesystem rename. A concurrent
  // launcher preparing this exact kit can only publish the same bytes.
  for (const { file, data, digest, mode } of kit) {
    const dest = path.join(root, file);
    const st = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (st) {
      if (!st.isFile() || st.uid !== uid) throw new Error('clode: unsafe Blink cache file ' + dest);
      if ((st.mode & 0o7777) === mode && st.size === data.length && kitHash(fs.readFileSync(dest)) === digest)
        continue;
    }
    const tmp = fs.mkdtempSync(path.join(root, '.write-'));
    try {
      const staged = path.join(tmp, 'member');
      fs.writeFileSync(staged, data, { mode, flag: 'wx' });
      fs.chmodSync(staged, mode);
      if (kitHash(fs.readFileSync(staged)) !== digest) throw new Error('clode: bad Blink cache write ' + dest);
      fs.renameSync(staged, dest);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return blobulateInputs(root);
}

function blobulateInputs(root) {
  return { root, blink: path.join(root, 'blink'), loader: path.join(root, 'musl', 'lib', 'ld-musl-x86_64.so.1') };
}

// The checkout translator selects by digest, so its packaged version
// must also match after an equal-length guest or loader replacement.
function blobulatedFrom(out, { blink, loader, claude, verifyPayload, hash = payloadHash }) {
  if (!carriesBlink(out, blink)) return false;
  const t = readTrailerFromFile(out);
  try {
    return !!t && t.loaderLen === fs.statSync(loader).size && t.claudeLen === fs.statSync(claude).size &&
      (!verifyPayload || t.sha256 === hash(loader, claude));
  } catch { return false; }
}

// The executable to run for `versionPath` on `route`. The floor is checked first, before anything is written.
// baude route: blobulates into `${clodeDataDir}/baude/[<kit>/]<version>`, once per version and Blink: an existing output is
// reused only when it was blobulated from the Blink there now, and from inputs of the sizes there now
// (blobulatedFrom), so a rebuilt Blink or a replaced input reaches every version at its next launch. (The blobulator
// writes atomically, so an existing output is a complete one; replacing it leaves
// a session running the old one undisturbed.) The input must be the linux-x64-musl build; that is checked
// every time, also when the baude already exists (an earlier clode blobulated without checking). opts.blobulate
// replaces blobulateBaude and opts.checkInput replaces baudeInputProblem (tests: shell-script stand-ins, which have no
// trailer and so are made again at every prepare).
async function prepare(versionPath, route, env = process.env, opts = {}) {
  const version = path.basename(versionPath);
  if (!isVersion(version)) {
    throw new Error(`clode: ${versionPath} is not named for a Claude Code version (its name must be one, like 2.1.353)`);
  }
  const refusal = checkLauncherFloor(version);
  if (refusal) throw new Error(refusal);
  if (route === 'upstream') return versionPath;
  if (route === 'compat') throw new Error('clode: the compat route is not in the first release');
  if (route !== 'baude') throw new Error(`clode: unknown route ${JSON.stringify(route)}`);
  const wrong = (opts.checkInput || baudeInputProblem)(versionPath);
  if (wrong) throw new Error(wrong);
  const bundled = !(opts.blink && opts.loader) && embeddedBlink(env, opts.vfs);
  const def = bundled || blobulateInputs(path.join(clodeDataDir(env), 'blink'));
  const blink = opts.blink || def.blink;
  const loader = opts.loader || def.loader;
  for (const p of [blink, loader]) {
    if (!fs.existsSync(p)) throw new Error(`clode: baude needs ${p}, which does not exist (build it with scripts/build-blink.sh)`);
  }
  const dir = baudeOutputDir(env, opts.vfs);
  const out = path.join(dir, version);
  if (bundled) {
    checkOutputDir(path.dirname(dir), true);
    checkOutputDir(dir, true);
    const st = fs.lstatSync(out, { throwIfNoEntry: false });
    if (st && (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o022)))
      throw new Error('clode: unsafe cached baude ' + out);
  }
  if (fs.existsSync(out) && blobulatedFrom(out, { blink, loader, claude: versionPath, verifyPayload: !!bundled || opts.verifyPayload, hash: opts.payloadHash })) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  sweepDeadPartials(path.dirname(out), BLOBULATE_PARTIAL);
  await (opts.blobulate || blobulateBaude)({ blink, loader, claude: versionPath, version, out });
  return out;
}

// THE BASH TOOL'S grep, rg AND find UNDER BAUDE. Claude Code (2.1.353) sources a shell snapshot before each Bash tool
// command, and the snapshot defines grep, rg and find as functions that run the first of process.execPath (under
// baude: the unpacked x86-64 claude) and ~/.local/bin/claude that `[[ -x ]]` passes. The Bash tool's shell is the
// host's own, which cannot exec the x86-64 claude: on NetBSD 11 arm64 every grep, find and rg there failed `exec format
// error` (rc 126, MEASURED 2026-12-23, mock API). No environment variable of upstream's changes those functions
// (EMBEDDED_SEARCH_TOOLS, USE_BUILTIN_RIPGREP, CLAUDE_CODE_USE_NATIVE_FILE_SEARCH, CLAUDE_CODE_EXECPATH, MEASURED on
// linux-x64 the same day), and a non-executable guest stops baude itself (Blink: "command not found", rc 127).
// So the baude route sets CLAUDE_CODE_SHELL_PREFIX to this script. MEASURED (2.1.353, native linux-x64, mock API,
// 2026-12-23):
//   - the Bash tool's shell runs `<prefix> <command>` with ONE argument, the whole command, which begins
//     `source <HOME>/.claude/shell-snapshots/snapshot-<bash|zsh>-<id>.sh 2>/dev/null || true && ` and ends
//     ` && pwd -P >| <TMPDIR>/claude-<hex>-cwd`;
//   - a hook runs as `/bin/sh -c '<prefix> <hook command, quoted>'`, and a stdio MCP server is spawned as the prefix
//     itself with ONE argument, its command line, quoted (`/bin/echo 'mcp hi' x`);
//   - for the Bash tool (and hooks), a prefix is split at its LAST " -": `/p/log.sh -x -y` ran `'/p/log.sh -x' -y`
//     ("/p/log.sh -x: No such file or directory"), and `/p/a -b/log.sh` ran `/p/a` ("No such file"), while the MCP
//     spawn used the whole value as the program;
//   - the Bash tool's commands see CLAUDE_CODE_SHELL_PREFIX in their environment (`env | grep SHELL_PREFIX`).
// The script unaliases and unsets the three right after the snapshot's source (a host without rg answers rc 127),
// runs every other command unchanged, and runs each command through the user's own prefix (CLODE_BAUDE_USER_PREFIX,
// kept by launchEnv, split as upstream splits it) or else a shell. POSIX sh: the host's /bin/sh runs it.
//
// pkill AND pgrep CANNOT REACH THE SESSION OR THE COMMAND'S OWN SHELL (drop netbsd/gi/design-pkill-guard.md, Revision
// 1). MEASURED, NetBSD 11 arm64, 2026-12-24: a Bash tool `pkill -f '<the session's own unpack path>'` killed that
// Claude Code session (report-pks-nb-arm64.txt: no tool result, the next step never ran); NetBSD's pkill -f kills its
// own `sh -c` and the caller's ancestors (rc 143), and its pgrep -f lists them (report-pkp-nb-arm64.txt). Under baude
// CLAUDE_PID is the host's blink, an ancestor of the Bash tool's shell, and no /proc/<pid>/comm there turns the
// snapshot's own pkill guard off. Two parts:
//   1. A Bash tool command (with the snapshot or without) is not in its shell's argv. The shell runs a fixed `-c`
//      script, and the command travels in
//      CLODE_BAUDE_COMMAND, which that script unsets before it evals the command, so the command's own processes do
//      not inherit it. Then `pkill -f <a word of the command>` matches no shell of the command, however it is run
//      (xargs pkill, /usr/bin/pkill, timeout pkill), and no concurrent Bash tool shell or background task. MEASURED
//      (review-pkill-guard-design.md, Mac zsh): with the command in argv `pgrep -af tag | grep -cx $$` gave 1, with it
//      in the environment 0. Hooks and MCP servers are NOT carried so: they run `exec "$sh" -c "$c"` as before.
//      MEASURED (this Mac, 2026-12-24): bash 3.2/5.3, zsh 5.0/5.9 and ksh run the last command of a plain `-c` in place
//      of themselves, and do not under eval, so carried that way an MCP server would run as a child of its sh, and
//      Claude Code's SIGTERM would reach the sh (dash, Debian's /bin/sh, did not either way). A Bash tool command is
//      a compound command, which no shell runs in its own place. A syntax error is rc 1 under bash 3.2's eval, where
//      its `-c` gave 2. The user's own prefix is OUT OF SCOPE: it gets the command as its argument, as upstream hands
//      it one, since what it does with it is its own.
//   2. BAUDE_PKILL_GUARD, spliced in after the snapshot's source (and the grep/rg/find group) for a bash or zsh
//      snapshot: refuse-only pkill and pgrep functions, on every host (Linux too, in place of the snapshot's).
//      Protected: the process running the function (`$(exec sh -c 'echo $PPID')`; in a pipeline or a subshell that is
//      not $$), its ancestors from ONE `ps -A -o pid= -o ppid=` table (busybox has no `ps -p`), walked at most 64 steps
//      and stopping at pid 1 or a repeat, $$ and its ancestors, and CLAUDE_PID. pkill first asks `command pgrep` with
//      its arguments less a FIRST argument that is a signal (BSD pkill reads one only there, MEASURED by the review),
//      `--signal X`/`--signal=X`, `-e`/`--echo`, and -n and -o (newest, oldest: the probe must see EVERY match, or
//      `pkill -n bash` could pass on the probe's own transient shell and then signal this command's shell), all
//      before any `--`. A cluster holding n or o loses them only when its other letters are all flags (aAfiIlLvwx);
//      any other (it may hold an option's value) is refused, as -c, -d and -q are, whose answers are not one pid per
//      line. So is a long option not in PKILL_LONG_OPTS by its full name: procps takes an abbreviation (--new for
//      --newest, --coun for --count), which the probe could not strip or refuse by name (re-review N1). It refuses,
//      signalling nothing, rc 1, when the probe fails, lists a protected pid, or answers in another shape, printing
//      none of the probe's answer (it can hold the session's pid, re-review N2). A probe that finds nothing returns 1
//      without running the host's pkill (ruling, fix round 1): the host's pkill, selecting as pgrep does, would find
//      nothing either, and not running it closes the window in which a process started since the probe (this
//      command's own, say) could be signalled unchecked. Else it runs
//      `command pkill "$@"` UNCHANGED, so the host's own options (-n, -o, -l, -I, -a) choose what is signalled.
//      pgrep drops protected lines from a one-pid-per-line answer (rc 1 if none are left); -c and -d answers, and any
//      other shape, pass as they are, and so does everything when ps or awk fails (pgrep only reads: hiding every
//      process would mislead more than showing the session). The refusal names no pid (a model told the session's
//      pid may kill it by hand). Defined through eval after pkill and pgrep are unaliased (an alias of either breaks
//      `pkill() {` in bash, MEASURED), with `function NAME {`, \builtin and \command, and every `local` value quoted
//      (through \builtin, local is an ordinary command, whose arguments split under zsh's SH_WORD_SPLIT and in bash);
//      a definition that fails (a readonly function, a disabled `function`) is said on stderr. Not covered (recorded
//      in the design): killall, kill with hand-written pids, pkill in a child shell or by path, a Bash tool command
//      with no snapshot (it gets no guard, only the env carriage), and hooks and MCP servers (they have no snapshot).
const SIGNAL_NAMES = ['HUP', 'INT', 'QUIT', 'ILL', 'TRAP', 'ABRT', 'IOT', 'EMT', 'FPE', 'KILL', 'BUS', 'SEGV', 'SYS',
  'PIPE', 'ALRM', 'TERM', 'URG', 'STOP', 'TSTP', 'CONT', 'CHLD', 'CLD', 'TTIN', 'TTOU', 'IO', 'POLL', 'XCPU', 'XFSZ',
  'VTALRM', 'PROF', 'WINCH', 'INFO', 'USR1', 'USR2', 'PWR', 'STKFLT', 'LOST', 'THR', 'LIBRT', 'RTMIN', 'RTMAX'];
// A case pattern for a signal name in any case (the hosts' pkill take -term and -TERM alike, or refuse it).
const anyCase = (w) => w.replace(/[A-Z]/g, (ch) => `[${ch}${ch.toLowerCase()}]`);
const SIG_CASE = ['[0-9]', '[0-9][0-9]', '[0-9][0-9][0-9]', ...SIGNAL_NAMES.map(anyCase)].join(' | ');
// The long options of procps pkill (MEASURED: `pkill --help` of procps-ng 4.0.4, 2026-12-24, lists these plus the
// handled ones below; list-name, list-full, inverse, lightweight and env are pgrep's, kept harmlessly) that the probe passes on as
// they are, each by its full name, alone or with =VALUE. --signal, --echo, --newest and --oldest are dropped from the
// probe and --count, --quiet and --delimiter refused before this list is consulted; any other --NAME is refused.
const PKILL_LONG_OPTS = ['list-name', 'list-full', 'inverse', 'lightweight', 'ignore-case', 'older', 'parent', 'pgroup',
  'group', 'session', 'terminal', 'euid', 'uid', 'exact', 'full', 'pidfile', 'logpidfile', 'runstates', 'ns', 'nslist',
  'cgroup', 'env', 'require-handler', 'queue', 'ignore-ancestors', 'help', 'version'];
const LONG_CASE = PKILL_LONG_OPTS.map((o) => `--${o} | --${o}=*`).join(' | ');
const REFUSED = 'pkill: clode refused this pkill: ';
const BAD_OPTS = `${REFUSED}with -c, -d or -q, with -n or -o next to the value of an option, or with a long option it `
  + 'does not know by its full name, it cannot check that the pattern spares the Claude Code session and the shell '
  + 'running this command, so nothing was signalled. Drop them, or spell long options in full.';
const FAILED = `${REFUSED}pgrep could not check these arguments (it said why, above), so nothing was signalled.`;
const NO_PROT = `${REFUSED}it could not list the processes of this host (ps -A -o pid= -o ppid=, or awk, failed), so `
  + 'nothing was signalled.';
const SHAPE = `${REFUSED}pgrep did not answer one process per line for these arguments, so nothing was signalled.`;
const EMPTY = `${REFUSED}pgrep reported a match for these arguments but named no process, so nothing was signalled.`;
const MATCHED = 'pkill: clode refused this pkill: the pattern also matches the Claude Code session or the shell running '
  + 'this command, so nothing was signalled. Narrow the pattern, or signal your own background jobs: pkill -P \\$\\$';
// The functions, as eval's argument: no single quote in them.
const PKILL_GUARD_DEFS = [
  'function __clode_baude_protected {',
  '  \\builtin local __cb_me= __cb_t=',
  '  __cb_me=$(exec sh -c "echo \\$PPID") || __cb_me=',
  '  __cb_t=$(\\command ps -A -o pid= -o ppid=) || \\builtin return 2',
  '  \\builtin printf "%s\\n" "$__cb_t" | \\command awk -v me="$__cb_me" -v top="$$" -v cp="${CLAUDE_PID-}" -v sp=" " "',
  '    { pp[\\$1] = \\$2 }',
  '    END { s = sp; if (length(cp)) s = s cp sp',
  '      for (k = 0; k < 2; k++) { p = k ? top : me',
  '        for (i = 0; i < 64 && length(p); i++) { if (p + 0 <= 1 || (p in seen)) break',
  '          seen[p] = 1; s = s p sp; if (!(p in pp)) break; p = pp[p] } }',
  '      print s }"',
  '} &&',
  'function __clode_baude_probe {',
  '  \\builtin local __cb_n="$#" __cb_i=0 __cb_a= __cb_end= __cb_skip= __cb_s="${1-}" __cb_t= __cb_o= __cb_ch=',
  '  case $__cb_s in',
  '    -?*) __cb_s=${__cb_s#-}; __cb_s=${__cb_s#[Ss][Ii][Gg]}',
  `      case $__cb_s in ${SIG_CASE}) \\builtin shift; __cb_n=$# ;; esac ;;`,
  '  esac',
  '  while [ "$__cb_i" -lt "$__cb_n" ]; do',
  '    __cb_a=$1; \\builtin shift; __cb_i=$((__cb_i + 1))',
  '    if [ -n "$__cb_end" ]; then \\builtin set -- "$@" "$__cb_a"; continue; fi',
  '    if [ -n "$__cb_skip" ]; then __cb_skip=; continue; fi',
  '    case $__cb_a in',
  '      --) __cb_end=1; \\builtin set -- "$@" "$__cb_a" ;;',
  '      --signal) __cb_skip=1 ;;',
  '      --signal=* | -e | --echo) ;;',
  '      --count | --quiet | --delimiter | --delimiter=*) \\builtin return 97 ;;',
  '      --newest | --oldest) ;;',
  `      ${LONG_CASE}) \\builtin set -- "$@" "$__cb_a" ;;`,
  '      --*) \\builtin return 97 ;;',
  '      -*[cdq]*) \\builtin return 97 ;;',
  '      -*[no]*)',
  '        case $__cb_a in -*[!aAfiIlLnovwx]*) \\builtin return 97 ;; esac',
  '        __cb_t="${__cb_a#-}"; __cb_o=-',
  '        while [ -n "$__cb_t" ]; do',
  '          __cb_ch="${__cb_t%"${__cb_t#?}"}"; __cb_t="${__cb_t#?}"',
  '          case $__cb_ch in n | o) ;; *) __cb_o="$__cb_o$__cb_ch" ;; esac',
  '        done',
  '        if [ "$__cb_o" != - ]; then \\builtin set -- "$@" "$__cb_o"; fi ;;',
  '      *) \\builtin set -- "$@" "$__cb_a" ;;',
  '    esac',
  '  done',
  '  \\command pgrep "$@"',
  '} &&',
  'function pkill {',
  '  \\builtin local __cb_out= __cb_rc=0 __cb_prot= __cb_r= __cb_l= __cb_p= __cb_why= __cb_nl="',
  '"',
  '  __cb_out=$(__clode_baude_probe "$@") || __cb_rc=$?',
  '  if [ "$__cb_rc" -eq 97 ]; then __cb_why=opts',
  '  elif [ "$__cb_rc" -ge 2 ]; then __cb_why=failed',
  '  elif [ "$__cb_rc" -eq 1 ]; then \\builtin return 1',
  '  elif [ "$__cb_rc" -eq 0 ]; then',
  '    if [ -z "$__cb_out" ]; then __cb_why=empty',
  '    elif __cb_prot=$(__clode_baude_protected); then',
  '      __cb_r=$__cb_out$__cb_nl',
  '      while [ -n "$__cb_r" ]; do',
  '        __cb_l=${__cb_r%%"$__cb_nl"*}; __cb_r=${__cb_r#*"$__cb_nl"}; __cb_p=${__cb_l%% *}',
  '        case $__cb_p in "" | *[!0-9]*) __cb_why=shape; break ;; esac',
  '        case $__cb_prot in *" $__cb_p "*) __cb_why=matched ;; esac',
  '      done',
  '    else __cb_why=noprot',
  '    fi',
  '  fi',
  '  case $__cb_why in',
  `    matched) \\builtin printf "%s\\n" "${MATCHED}" >&2; \\builtin return 1 ;;`,
  `    opts) \\builtin printf "%s\\n" "${BAD_OPTS}" >&2; \\builtin return 1 ;;`,
  `    noprot) \\builtin printf "%s\\n" "${NO_PROT}" >&2; \\builtin return 1 ;;`,
  `    failed) \\builtin printf "%s\\n" "${FAILED}" >&2; \\builtin return 1 ;;`,
  `    shape) \\builtin printf "%s\\n" "${SHAPE}" >&2; \\builtin return 1 ;;`,
  `    empty) \\builtin printf "%s\\n" "${EMPTY}" >&2; \\builtin return 1 ;;`,
  '  esac',
  '  \\command pkill "$@"',
  '} &&',
  'function pgrep {',
  '  \\builtin local __cb_out= __cb_rc=0 __cb_prot= __cb_r= __cb_l= __cb_p= __cb_keep= __cb_a= __cb_bad= __cb_nl="',
  '"',
  '  __cb_out=$(\\command pgrep "$@") || __cb_rc=$?',
  '  if [ -z "$__cb_out" ]; then \\builtin return "$__cb_rc"; fi',
  '  for __cb_a in "$@"; do',
  '    case $__cb_a in',
  '      --) break ;;',
  '      --count | --delimiter | --delimiter=*) __cb_bad=1; break ;;',
  '      --*) ;;',
  '      -*[cd]*) __cb_bad=1; break ;;',
  '    esac',
  '  done',
  '  if [ -z "$__cb_bad" ] && __cb_prot=$(__clode_baude_protected); then',
  '    __cb_r=$__cb_out$__cb_nl',
  '    while [ -n "$__cb_r" ]; do',
  '      __cb_l=${__cb_r%%"$__cb_nl"*}; __cb_r=${__cb_r#*"$__cb_nl"}; __cb_p=${__cb_l%% *}',
  '      case $__cb_p in "" | *[!0-9]*) __cb_bad=1; break ;; esac',
  '      case $__cb_prot in *" $__cb_p "*) ;; *) __cb_keep=$__cb_keep$__cb_l$__cb_nl ;; esac',
  '    done',
  '    if [ -z "$__cb_bad" ]; then',
  '      if [ -z "$__cb_keep" ]; then \\builtin return 1; fi',
  '      \\builtin printf "%s" "$__cb_keep"; \\builtin return "$__cb_rc"',
  '    fi',
  '  fi',
  '  \\builtin printf "%s\\n" "$__cb_out"; \\builtin return "$__cb_rc"',
  '}',
].join('\n');
if (PKILL_GUARD_DEFS.includes("'")) throw new Error('clode: PKILL_GUARD_DEFS must hold no single quote (it is eval\'s argument)');
// What the script splices in after the snapshot's source and the grep/rg/find group: one and-or element, like that one.
const BAUDE_PKILL_GUARD = "{ { \\builtin unalias pkill; \\builtin unalias pgrep; } >/dev/null 2>&1; \\builtin eval '"
  + PKILL_GUARD_DEFS + "' || \\builtin printf '%s\\n' \"clode: the pkill/pgrep guard could not be defined; pkill and pgrep "
  + "are not guarded and can reach the Claude Code session\" >&2; } || true && ";
const shQuote = (t) => `'${t.replace(/'/g, "'\\''")}'`;
const BAUDE_SHELL_PREFIX = [
  "#!/bin/sh",
  "# clode's baude shell prefix: Claude Code's CLAUDE_CODE_SHELL_PREFIX on the baude route. Written by clode",
  "# (libexec/clode-launch.cjs, BAUDE_SHELL_PREFIX), which rewrites it whenever its bytes differ: edits here are lost.",
  "# Claude Code runs its Bash tool's commands, its hooks and its stdio MCP servers as `<this file> <command>`.",
  "# A Bash tool command first sources Claude Code's shell snapshot, whose grep, rg and find run the x86-64 claude,",
  "# which this host's shell cannot exec. So they are unaliased and unset right after the snapshot is sourced, and",
  "# grep, rg and find are the host's own. After them, a bash or zsh snapshot's command gets pkill and pgrep functions",
  "# that refuse to signal (or list) the Claude Code session or the shell running the command (clode-launch.cjs,",
  "# BAUDE_PKILL_GUARD, says how). Every other command is run unchanged. A shell gets the command in",
  "# CLODE_BAUDE_COMMAND, not in its argv, so pkill -f and pgrep -f cannot match the command's own shell; a hook",
  "# or an MCP server's command is its shell's -c argument, as before.",
  "c=${1-}",
  "m=' 2>/dev/null || true && '",
  "u='{ \\builtin unalias grep; \\builtin unalias rg; \\builtin unalias find; \\builtin unset -f grep rg find; }'",
  "u=\"$u >/dev/null 2>&1 || true && \"",
  `g=${shQuote(BAUDE_PKILL_GUARD)}`,
  "head=",
  "rest=",
  "want=",
  "ok=",
  "case $c in",
  "  \"source \"*\"$m\"*)",
  "    head=${c%%\"$m\"*}",
  "    case $head in",
  "      \"source \"*/shell-snapshots/snapshot-*)",
  "        case ${head##*/shell-snapshots/snapshot-} in",
  "          zsh-*) want=zsh ;;",
  "          bash-*) want=bash ;;",
  "        esac",
  "        rest=${c#*\"$m\"}",
  "        c=$head$m$u$rest",
  "        ok=1 ;;",
  "    esac ;;",
  "esac",
  "# A Bash tool command ends by writing its cwd; a hook or an MCP server's command does not, and is not warned about.",
  "bt=",
  "if [ -z \"$ok\" ]; then",
  "  case $c in",
  "    *\" && pwd -P >| \"*/claude-*-cwd)",
  "      bt=1",
  "      w=\"clode: the Bash tool's command did not start with its shell snapshot;\"",
  "      echo \"$w grep, rg and find may fail under baude\" >&2 ;;  # echo: OpenBSD's ksh has no printf builtin",
  "  esac",
  "fi",
  "# A user's own prefix, split as Claude Code splits one: from its last \" -\" on, the rest is options.",
  "p=${CLODE_BAUDE_USER_PREFIX-}",
  "o=",
  "case $p in",
  "  ?*\" -\"*) o=-${p##* -}; p=${p% -*} ;;",
  "esac",
  "# It gets the command as its argument, as upstream hands it one (and the guard, when the snapshot is bash's or",
  "# zsh's: the command's text is that shell's). Keeping the command out of argv there is out of scope: the user's",
  "# program decides what it does with it.",
  "case $p in",
  "  '' | \"$0\") ;;",
  "  *)",
  "    if [ -n \"$want\" ]; then c=$head$m$u$g$rest; fi",
  "    eval \"exec \\\"\\$p\\\" $o \\\"\\$c\\\"\" ;;",
  "esac",
  "# The shell: a Bash tool command that sources the snapshot runs under the snapshot's shell (bash or zsh),",
  "# as CLAUDE_CODE_SHELL or SHELL name it, else on PATH. A Bash tool command without the source (its text is",
  "# still bash or zsh's) runs under CLAUDE_CODE_SHELL or SHELL when that is bash or zsh, else bash or zsh on",
  "# PATH. Every other command (a hook, an MCP server) runs under sh: Claude Code ran a hook's outer shell as",
  "# /bin/sh -c, with SHELL unset and with SHELL=/bin/bash (measured, 2.1.353).",
  "is() { case ${1##*/} in \"$2\") return 0 ;; esac; return 1; }",
  "sh=",
  "if [ -n \"$want\" ]; then",
  "  if [ -n \"${CLAUDE_CODE_SHELL-}\" ] && is \"$CLAUDE_CODE_SHELL\" \"$want\"; then sh=$CLAUDE_CODE_SHELL",
  "  elif [ -n \"${SHELL-}\" ] && is \"$SHELL\" \"$want\"; then sh=$SHELL",
  "  elif command -v \"$want\" >/dev/null 2>&1; then sh=$want",
  "  fi",
  "elif [ -n \"$bt\" ]; then",
  "  for s in \"${CLAUDE_CODE_SHELL-}\" \"${SHELL-}\"; do",
  "    if [ -n \"$s\" ] && { is \"$s\" bash || is \"$s\" zsh; }; then sh=$s; break; fi",
  "  done",
  "  if [ -z \"$sh\" ]; then",
  "    for s in bash zsh; do",
  "      if command -v \"$s\" >/dev/null 2>&1; then sh=$s; break; fi",
  "    done",
  "  fi",
  "fi",
  "if [ -z \"$sh\" ]; then",
  "  if command -v sh >/dev/null 2>&1; then sh=sh; else sh=/bin/sh; fi",
  "fi",
  "# The guard only where the snapshot's own shell runs it (its text is bash's and zsh's).",
  "if [ -n \"$want\" ] && is \"$sh\" \"$want\"; then c=$head$m$u$g$rest; fi",
  "# A hook's or an MCP server's command: the shell's argument, so the shell may run its last command in its place.",
  "if [ -z \"$ok\" ] && [ -z \"$bt\" ]; then exec \"$sh\" -c \"$c\"; fi",
  "# A Bash tool command travels in the environment; the shell's fixed script unsets it before it runs the command.",
  "CLODE_BAUDE_COMMAND=$c",
  "export CLODE_BAUDE_COMMAND",
  "exec \"$sh\" -c 'eval \"unset CLODE_BAUDE_COMMAND; $CLODE_BAUDE_COMMAND\"'",
].join('\n') + '\n';
const SHELL_PREFIX_NAME = 'baude-shell-prefix';
const SHELL_PREFIX_DIR = 'baude-shell';

// The baude shell prefix's path: ${clodeDataDir}/baude-shell/baude-shell-prefix.
function baudeShellPrefixPath(env) { return path.join(clodeDataDir(env), SHELL_PREFIX_DIR, SHELL_PREFIX_NAME); }

// { path } with the baude shell prefix's bytes in place, or { path, refusal } saying why it may not be used. Refused:
//   - a path with " -" in it, which Claude Code would split into a program and options (MEASURED above);
//   - a data dir (clodeDataDir) that is not this uid's or is writable by others;
//   - a baude-shell/ subdirectory (made 0700 by clode) that is not this uid's or is open to group or others;
//   - a file that is not a regular file, not this uid's, or writable by group or others.
// WHAT THAT PROTECTS: it is checked at launch, and the script is run for every command all session. Whoever can
// write the data dir (or an ancestor of it) can replace baude-shell/ in between; so the data dir and its ancestors are
// trusted as the home directory is, and a group-writable data dir is accepted only because, where that is common
// (user-private groups), the group is the user alone.
// Written only when its bytes or mode differ, through a temp file in the same directory and a rename, so a session
// reading it never sees half of it. `uid` replaces this process's (tests).
function baudeShellPrefix(env, { uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  const file = baudeShellPrefixPath(env);
  const sub = path.dirname(file);
  const data = path.dirname(sub);
  const owner = (st, what) => (uid !== null && st.uid !== uid ? `${what} is owned by uid ${st.uid}, not ${uid}` : null);
  const mode = (st) => (st.mode & 0o777).toString(8);
  const refuse = (why) => ({ path: file, refusal: why });
  if (file.includes(' -')) {
    return refuse(`${file} contains " -", where Claude Code would split it into a program and its options`);
  }
  let why;
  try {
    fs.mkdirSync(data, { recursive: true });
    const d = fs.statSync(data);
    if (!d.isDirectory()) return refuse(`${data} is not a directory`);
    if ((why = owner(d, data))) return refuse(why);
    if (d.mode & 0o002) return refuse(`${data} is writable by every user (mode ${mode(d)})`);
    try { fs.mkdirSync(sub, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const s = fs.lstatSync(sub);
    if (!s.isDirectory()) return refuse(`${sub} is not a directory`);
    if ((why = owner(s, sub))) return refuse(why);
    if (s.mode & 0o077) return refuse(`${sub} is open to group or others (mode ${mode(s)}, not 700)`);
    let st = null;
    try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st) {
      if (!st.isFile()) return refuse(`${file} is not a regular file`);
      if ((why = owner(st, file))) return refuse(why);
      if (st.mode & 0o022) return refuse(`${file} is writable by group or others (mode ${mode(st)})`);
      if ((st.mode & 0o777) === 0o755 && fs.readFileSync(file, 'utf8') === BAUDE_SHELL_PREFIX) return { path: file };
    }
    const tmp = path.join(sub, `.${SHELL_PREFIX_NAME}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmp, BAUDE_SHELL_PREFIX, { mode: 0o755, flag: 'wx' });
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* not there */ }
      throw e;
    }
    return { path: file };
  } catch (e) {
    return refuse(`${file} could not be written (${e.message})`);
  }
}

// CLAUDE_CODE_PROCESS_WRAPPER makes upstream's self-spawns go back through clode (ignored on Windows upstream).
// The baude route (`route`, not inferred from updateMode) adds DISABLE_UPDATES (mode A, updateModeFor says why) and the
// baude shell prefix (BAUDE_SHELL_PREFIX says why). Setting it, clode also exports the pair CLODE_BAUDE_SHELL_SCRIPT
// (the script's exact path) and CLODE_BAUDE_USER_PREFIX (the user's own prefix, '' for none), which the script runs
// each command through, split as upstream splits a prefix (so its options apply to MCP spawns too, where upstream
// would not split).
// CLAUDE_CODE_SHELL_PREFIX is clode's script, not the user's, when it is exactly this data dir's script or equals
// CLODE_BAUDE_SHELL_SCRIPT (a self-spawn's or a nested clode's environment, whatever its data dir); then the user's
// prefix is CLODE_BAUDE_USER_PREFIX, so an outer clode's script never becomes a nested one's user prefix. Any other
// value, whatever its file is called, is the user's; a stale CLODE_BAUDE_SHELL_SCRIPT that does not equal it is
// ignored. A user's prefix that is one file whose path contains " -" cannot survive the split, so it is refused: the
// user's prefix stays as it is, and clode's is not set.
// A refusal is said once on stderr, and then no clode script is the prefix: an inherited one is replaced by the user's
// own (or removed), so a script that failed the check is never run. The session still runs; only the Bash tool's
// grep, rg and find fail. `shellPrefix` replaces baudeShellPrefix (tests).
// Any other route sets neither variable; an inherited clode script (the prefix equals CLODE_BAUDE_SHELL_SCRIPT: a
// clode started from a baude session's Bash tool, which inherits them, MEASURED above) is undone, the user's prefix
// put back, so a non-baude child never runs the baude script. Anything else is left as it came.
function launchEnv(env, { self, platform, updateMode, route, stderr = process.stderr,
  shellPrefix = baudeShellPrefix }) {
  const out = { ...env };
  if (platform !== 'win32') out.CLAUDE_CODE_PROCESS_WRAPPER = self;
  if (updateMode === 'A') out.DISABLE_UPDATES = '1';
  const pfx = env.CLAUDE_CODE_SHELL_PREFIX;
  const marked = !!env.CLODE_BAUDE_SHELL_SCRIPT && pfx === env.CLODE_BAUDE_SHELL_SCRIPT;
  const restore = (user) => {
    if (user) out.CLAUDE_CODE_SHELL_PREFIX = user; else delete out.CLAUDE_CODE_SHELL_PREFIX;
  };
  if (route !== 'baude' || platform === 'win32') {
    if (marked) {
      restore(env.CLODE_BAUDE_USER_PREFIX);
      delete out.CLODE_BAUDE_SHELL_SCRIPT;
      delete out.CLODE_BAUDE_USER_PREFIX;
    }
    return out;
  }
  const got = shellPrefix(env);
  const inherited = marked || pfx === got.path;
  const user = (inherited ? env.CLODE_BAUDE_USER_PREFIX : pfx) || '';
  delete out.CLODE_BAUDE_SHELL_SCRIPT;
  delete out.CLODE_BAUDE_USER_PREFIX;
  const refusal = got.refusal || (user.includes(' -') && isExecutableFile(user)
    ? `the user's CLAUDE_CODE_SHELL_PREFIX ${user} is a path containing " -", which Claude Code and clode would split `
      + 'into a program and its options'
    : null);
  if (refusal) {
    let what = '';
    if (inherited) {
      restore(user);
      what = user ? `, and runs the Bash tool through ${user} again instead of ${pfx}`
        : `, and removes the inherited ${pfx}`;
    }
    stderr.write(`clode: not setting CLAUDE_CODE_SHELL_PREFIX: ${refusal}${what}; grep, rg and find in the `
      + 'Bash tool may fail under baude\n');
  } else {
    out.CLAUDE_CODE_SHELL_PREFIX = got.path;
    out.CLODE_BAUDE_SHELL_SCRIPT = got.path;
    out.CLODE_BAUDE_USER_PREFIX = user;
  }
  return out;
}

// Who updates: 'B' upstream's own updater writes versions/ (clode selects, prepares, prunes); 'A' upstream's updater
// is off (DISABLE_UPDATES=1) and `clode update` fetches into versions/ and prepares instead.
// The baude route is A: what upstream's updater writes is upstream's own bytes, which this host cannot run as they
// are. A baude version runs only once clode has prepared it (blobulated it, so baude's unpacker can give the cached
// claude a PT_INTERP naming the cached musl loader); upstream's claude names /lib/ld-musl-x86_64.so.1. MEASURED
// 2026-12-20 (plan 2a spike B: no overlay, `-C /`, PT_INTERP edited, run as the cache's claude): `update` from
// 2.1.352 reported "Successfully updated from 2.1.352 to version 2.1.353" and wrote the host's
// ~/.local/share/claude/versions/2.1.353 with the manifest's sha256, i.e. stock bytes, unprepared.
// History: under plan 1's `-C <root>:` overlay (MEASURED 2026-12-19, task 8) the update never reached the host at all;
// Blink's overlay sent it into ${XDG_CACHE_HOME}/clode/baude/<sha256>/root/. baude has had no overlay since plan 2a
// task 2.
function updateModeFor(route) {
  return route === 'baude' ? 'A' : 'B';
}

// WHAT RUNS NOW, read ONCE per scan: { runs(path), payloads }. runs(path) says whether some process is running that
// file; payloads holds the sha256 of every baude payload a running process carries, so its unpacked <sha256>/ is not
// pruned out from under it (pruneUnpackCache) when its baude file is gone from the baude dir (deleted, replaced or
// moved by hand). Only view 1 fills payloads: the trailer is read through /proc/<pid>/exe of every process, whatever
// its link text says (no " (deleted)" parsing). Which hosts that covers, MEASURED: Linux, where the link still opens
// a deleted or moved executable (test/launcher/clode-launch.test.cjs, real /proc, both cases, plan 2e final fixes); NOT NetBSD
// 11.1 with procfs, where the link of a deleted or moved executable keeps the old path and no longer opens (ENOENT;
// baude-arm64-drop/openbsd/report-tfix-nb-deleted-exe.txt), so a session there whose baude file was deleted or moved
// by hand can have its <sha256>/ pruned. Views 2 and 3 leave payloads empty: fstat's text rows give an inode, and no
// call opens a file by inode, so OpenBSD is not covered either. Throws when the process table cannot be read at all,
// when the scan does not see the process making it, or (view 1) when a trailer read fails after its open (EIO; the
// message names the pid and file): the caller must not then guess.
// Which view, by what the host offers (the first that applies), and why:
//   1. /proc/<pid>/exe, wherever this process's own opens (Linux always; NetBSD with procfs mounted): the kernel's own
//      answer, whatever argv[0] was. A path runs when it is the link's text (Linux: absolute, resolved) or when it is
//      the same file, dev and inode, as the link's target: NetBSD gives the path as exec'd, unnormalised
//      (`/home/u/fp/./2.1.340` for a ./ launch, measured, plan 2e Task 5), so its text alone would miss it. A process
//      we cannot read (EACCES, or gone by the time we look: ENOENT) is skipped; not reading our own is a failed scan.
//      Linux has no fallback: no /proc there fails the scan, as it always has.
//   2. OpenBSD (no /proc): plain `fstat`'s `text` rows, the inode of the file each process runs, whatever its argv[0],
//      as well as ps (3). An inode number from another filesystem can match too, which only keeps a file. fstat
//      failing, or listing no text row for this process, is a failed scan (`fstat -u USER` lists no text rows there:
//      an invocation or format change must not quietly leave ps alone). MEASURED 2026-12-22 on OpenBSD 8.0 amd64
//      (report-t2e5-ob-amd64.txt): a baude run by bare name, ./relative path or a symlink is seen this way, not by ps.
//      Not on the other BSDs: NetBSD 11.1's fstat lists no text rows, and node v26.12.1 there aborts (SIGABRT, core)
//      spawning fstat with its output on a pipe (measured); FreeBSD's fstat is UNVERIFIED.
//   3. Otherwise (macOS; a BSD with neither): `ps -axww -o pid= -o command=`, and a path runs when a command line is
//      that path, alone or followed by a space. clode spawns versions and baudes by absolute path, so that path is
//      their argv[0] (measured on OpenBSD 8.0: clode's user launch and its wrapper mode's daemon are seen); a guest's
//      execve of a Linux program under Blink loads it in the same process (Blink's ExecveBlink and blink.c Exec; read,
//      not measured), so the command line stays the baude's. The format, MEASURED 2026-12-19 on Darwin 13 and Ubuntu
//      24.04 procps, 2026-12-22 on OpenBSD 8.0 and NetBSD 11.1: one process per line, the pid right-aligned, a space,
//      the full command line. Two -o options, not `-o pid=,command=`: NetBSD 11.1 reads that as one column, pid,
//      headed ",command=" (measured). ps failing, or listing nothing, is a failed scan. The weakest view: a baude
//      started by a bare name on PATH, by ./relative path or through a symlink (patch 0005 runs all three) has a
//      command line that is not its path and is NOT seen, nor a process that rewrites its argv; payloads is empty.
function runningProcs(platform = process.platform, { ps = runPs, fstat = runFstat, hasProc = ownProcExeOpens } = {}) {
  if (platform === 'linux' || hasProc()) return procScan();
  const listed = psScan(ps());
  if (platform !== 'openbsd') return listed;
  const texts = fstatTexts(fstat(), process.pid);
  return { runs: (p) => listed.runs(p) || texts.has(inodeOf(p)), payloads: listed.payloads };
}

function ownProcExeOpens() {
  try { fs.statSync(`/proc/${process.pid}/exe`); return true; } catch { return false; }
}

function fileId(st) { return `${st.dev}:${st.ino}`; }

function procScan() {
  const exes = new Set();
  const ids = new Set();
  const payloads = new Set();
  let self = false;
  for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    let exe;
    try { exe = fs.readlinkSync(`/proc/${pid}/exe`); } catch (e) {
      if (e.code !== 'EACCES' && e.code !== 'ENOENT') throw e;
      continue;
    }
    if (Number(pid) === process.pid) self = true;
    exes.add(exe.replace(/ \(deleted\)$/, '')); // Linux's text for a gone file: its old path still counts as running
    try { ids.add(fileId(fs.statSync(`/proc/${pid}/exe`))); } catch { /* gone since, or not ours to stat */ }
    // A read that fails after the open (EIO) fails the scan, as an unreadable /proc does; the message says which.
    let t;
    try { t = readTrailerFromFile(`/proc/${pid}/exe`); } catch (e) {
      throw new Error(`cannot read the trailer of /proc/${pid}/exe: ${e.message}`);
    }
    if (t) payloads.add(t.sha256);
  }
  if (!self) throw new Error('the /proc scan did not see this process (not even itself)');
  return { runs: (p) => exes.has(p) || ids.has(idOf(p)), payloads };
}

function idOf(p) { try { return fileId(fs.statSync(p)); } catch { return null; } }

// ps and fstat are both run by absolute path, the base system's: what they list decides what a prune may delete, and
// only those were measured. /bin/ps is where every host that asks keeps it (Darwin 13, OpenBSD 8.0, NetBSD 11.1;
// Ubuntu 24.04 too, though Linux reads /proc), MEASURED W2; FreeBSD's is UNVERIFIED.
function runPs() {
  const r = require('node:child_process').spawnSync('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'command='],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`ps -axww failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ps -axww exited ${r.status}: ${String(r.stderr).trim()}`);
  return r.stdout;
}

// fstat(1) of every process it can see (OpenBSD). Its failing is a failed scan, as ps's is. By absolute path, as ps.
function runFstat() {
  const r = require('node:child_process').spawnSync('/usr/bin/fstat', [],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`fstat failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`fstat exited ${r.status}: ${String(r.stderr).trim()}`);
  return r.stdout;
}

// The inode numbers in fstat's `text` rows: the files processes are running. A row is USER CMD PID text MOUNT INUM
// MODE R/W SZ, as plain `fstat` prints it on OpenBSD 8.0, MEASURED W2 (tw2/ob-fstat-layout.txt): no NAME column; USER
// cut to 8; CMD not cut, so a long one pushes the rest right; CMD and MOUNT may hold spaces (a process "sl eep x" on
// a mount_mfs at "/mnt/a b" was listed as such). So PID is the number before `text`, and INUM is read from the right:
// the fourth field from the end, before MODE, R/W and SZ, which hold no spaces. A process running a file since deleted
// has a `*` after its INUM (MEASURED W2b, tw2/ob-amd64/w2b-1: "1530665*"); its inode is kept like any other, which
// can only keep a file (a reused inode). Throws when no text row is this
// process's own (`self`): fstat always lists its asker; and when a row whose FD is `text` (a number, then `text`) does
// not read that way (a layout change, an empty field): whose file that process runs is then unknown, and skipping the
// row would let its file be pruned.
function fstatTexts(text, self) {
  const inos = new Set();
  let seen = false;
  for (const line of String(text || '').split('\n')) {
    const m = /\s(\d+)\s+text\s+\S.*?\s+(\d+)\*?\s+\S+\s+\S+\s+\d+\s*$/.exec(line);
    if (!m) {
      if (/\s\d+\s+text(\s|$)/.test(line)) throw new Error(`fstat printed a text row it cannot read: ${line.trim()}`);
      continue;
    }
    inos.add(m[2]);
    if (Number(m[1]) === self) seen = true;
  }
  if (!seen) throw new Error(`fstat listed no text row for this process, pid ${self} (not even itself)`);
  return inos;
}

function inodeOf(p) { try { return String(fs.statSync(p).ino); } catch { return null; } }

function psScan(text) {
  const commands = [];
  for (const line of String(text).split('\n')) {
    const m = /^\s*\d+ (.*)$/.exec(line);
    if (m) commands.push(m[1]);
  }
  if (commands.length === 0) throw new Error('ps listed no processes (not even itself)');
  return { runs: (p) => commands.some((c) => c === p || c.startsWith(p + ' ')), payloads: new Set() };
}

function realOrSelf(p) { try { return fs.realpathSync(p); } catch { return p; } }

// Removes every version in `dir` except the newest two, those named in `keep`, and any in use. The newest (what
// selectVersion would pick) is therefore never removed. Returns the removed paths.
function pruneDir(dir, keep, inUse) {
  const all = validVersions(dir);
  const removed = [];
  all.forEach((v, i) => {
    if (i < KEEP_NEWEST || keep.includes(v.version) || keep.includes(v.path) || inUse(v.path)) return;
    fs.rmSync(v.path, { force: true });
    removed.push(v.path);
  });
  return removed;
}

// The baude unpack cache, as blink/patches/0005-baude-payload.patch computes it: ${XDG_CACHE_HOME:-$HOME/.cache}/
// clode/baude/<sha256-hex>/. A relative XDG_CACHE_HOME is ignored there, so here too; and as there, with neither an
// absolute XDG_CACHE_HOME nor an absolute HOME there is none (null).
function baudeUnpackDir(env) {
  const xdg = env.XDG_CACHE_HOME && path.isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : null;
  const home = env.HOME && path.isAbsolute(env.HOME) ? path.join(env.HOME, '.cache') : null;
  return xdg || home ? path.join(xdg || home, 'clode', 'baude') : null;
}

// Each unpacked payload is ~324 MB, one per baude ever run, so the unpack cache is pruned with the baudes: once the
// baude prune is done, remove
//   - <sha256>/ that no remaining baude's trailer names (no baude can run it again) and no running process carries
//     (look.payloads(): a session whose baude file was deleted or moved by hand still runs from it; Linux only, see
//     runningProcs), and
//   - .tmp.<sha256>.XXXXXX/, an unpack the C side had not finished, when nothing that could be doing that unpack is
//     running: no remaining baude names it, or none that does is in use or in `keep`. (A signal mid-unpack leaves
//     one; the launcher prunes right after spawning, while the just-spawned baude may still be unpacking.)
// A baude in use is never pruned, so its <sha256>/ is always kept. Only real directories this uid owns are removed.
// FAILS CLOSED: a version-named file in the baude dir that is not a readable baude, or a baude dir that cannot be
// listed, throws before anything here is removed (which payloads are still wanted cannot be told). The removal plan,
// with every inUse call, is made before the first removal.
// RESCANNED FOR THE UNFINISHED ONES: an earlier answer (the scan made for the versions prune) can predate a baude that
// another clode started since, which is unpacking now. So the cache is listed first, and only then `look.rescan()`
// gives the inUse that judges each .tmp entry: whatever made a listed .tmp existed before the listing, so if it still
// runs the rescan sees it, and if it does not, its .tmp is a leftover.
function pruneUnpackCache(env, keep, look, active) {
  const cache = baudeUnpackDir(env);
  if (!cache) return [];
  let entries;
  try { entries = fs.readdirSync(cache); } catch { return []; }
  // An unpack cache is shared by all kits and the legacy flat layout.
  // Count every holder, even if this host cannot execute its Blink.
  const base = baudeOutputDir(env, null);
  const holders = new Map();
  const dirs = [base];
  for (const dir of dirs) {
    checkOutputDir(dir, false);
    let names;
    try { names = fs.readdirSync(dir); } catch (e) {
      if (dir === base && e.code === 'ENOENT') continue;
      throw new Error(`not pruning the baude unpack cache: cannot list ${dir} (${e.message})`);
    }
    for (const n of names) {
      const p = path.join(dir, n);
      if (dir === base && /^[0-9a-f]{64}$/.test(n)) dirs.push(p);
      if (!isVersion(n)) continue;
      const t = readTrailerFromFile(p);
      if (!t) {
        throw new Error(`not pruning the baude unpack cache: ${p} is not a readable baude, so which unpacked payloads `
          + 'are still wanted is unknown');
      }
      holders.set(t.sha256, (holders.get(t.sha256) || []).concat(p));
    }
  }
  let now = null;
  // A local process scan cannot rule out a foreign kit still unpacking.
  const running = p => path.dirname(p) !== active || keep.includes(path.basename(p)) ||
    keep.includes(p) || (now || (now = look.rescan()))(p);
  let carried = null;
  const plan = [];
  for (const n of entries) {
    let m;
    if (/^[0-9a-f]{64}$/.test(n)) {
      if (!holders.has(n) && !(carried || (carried = look.payloads())).has(n)) plan.push(n);
    } else if ((m = /^\.tmp\.([0-9a-f]{64})\./.exec(n))) {
      if (!(holders.get(m[1]) || []).some(running)) plan.push(n);
    }
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const removed = [];
  for (const n of plan) {
    const p = path.join(cache, n);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (!st.isDirectory() || (uid !== null && st.uid !== uid)) continue;
    fs.rmSync(p, { recursive: true, force: true });
    removed.push(p);
  }
  return removed;
}

// `env` is the launch environment, and is required: it says where versions, baudes and the unpack cache are, and a
// silent process.env would prune a different HOME's than the launcher chose.
// With no `inUse` given, the default scans the process table (runningProcs) once, and only when something is a
// candidate for removal (the launcher prunes on every launch, and the /proc scan costs ~200 ms in a busy process table,
// measured in the Linux dev container 2026-12-19). If that first scan fails, prune FAILS CLOSED: it removes nothing and
// says why on stderr, because deleting a version a session may be running is worse than keeping an old one. The first
// scan comes before the first removal, so a failing one has removed nothing. The unpack cache's unfinished entries get
// a scan of their own, made after the cache is listed (pruneUnpackCache); that one failing, or the unpack cache
// failing closed, throws with its own message. `scan` replaces runningProcs (tests).
function pruneVersions(dir, { keep = [], inUse, env, scan = runningProcs, vfs } = {}) {
  if (!env) throw new Error('clode: pruneVersions needs the launch environment (env)');
  const active = baudeOutputDir(env, vfs);
  const base = baudeOutputDir(env, null);
  checkOutputDir(base, false);
  if (active !== base) checkOutputDir(active, false);
  if (!inUse) {
    let procs = null;
    let scans = 0;
    const current = () => {
      if (!procs) {
        scans += 1;
        try { procs = scan(); } catch (e) { throw Object.assign(new Error(e.message), { scanFailed: true }); }
      }
      return procs;
    };
    const scanned = (p) => current().runs(p) || current().runs(realOrSelf(p));
    const look = { rescan: () => { procs = null; current(); return scanned; }, payloads: () => current().payloads };
    try {
      return pruneDir(dir, keep, scanned).concat(pruneDir(active, keep, scanned),
        pruneUnpackCache(env, keep, look, active));
    } catch (e) {
      if (!e.scanFailed) throw e;
      if (scans > 1) throw new Error(`cannot tell which baudes are still unpacking (${e.message})`);
      process.stderr.write(`clode: not pruning old versions: cannot tell which are running (${e.message})\n`);
      return [];
    }
  }
  const removed = pruneDir(dir, keep, inUse);
  // A baude outlives its upstream only while something runs it; it follows the same rule in its own dir.
  return removed.concat(pruneDir(active, keep, inUse),
    pruneUnpackCache(env, keep, { rescan: () => inUse, payloads: () => new Set() }, active));
}

module.exports = { BLINK_BUNDLE_FILES, embeddedBlink, baudeOutputDir, validVersions, versionsDir, baudeInputsDir, inputsDir, selectVersion, prepare, launchEnv, pruneVersions,
  baudeShellPrefix, baudeShellPrefixPath, BAUDE_SHELL_PREFIX, BAUDE_PKILL_GUARD, updateModeFor, isVersion,
  sweepDeadPartials, FETCH_PARTIAL, BLOBULATE_PARTIAL, baudeInputProblem, baudeUnpackDir, runningProcs, psScan };
