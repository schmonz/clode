'use strict';
// clode AS `claude`: the launcher's moving parts, on top of clode-launch.cjs's choose/prepare/prune core.
//   - installClaudeLink: `clode install` points ~/.local/bin/claude at clode, replacing only what is safe to replace.
//   - launch: `clode run`, clode invoked as `claude`, and upstream's self-spawn wrapper. Select the newest version in
//     upstream's versions/ (fetching one first when there is none), detect, route, prepare, then run it.
//   - execChild: the "exec". Node cannot replace its own image, so it spawns with stdio inherited and mirrors the exit.
//
// THE WRAPPER CONTRACT, MEASURED on 2.1.353 linux-x64 (2026-12-19, CLAUDE_CODE_PROCESS_WRAPPER set to a script that
// logs its argv; `claude respawn --all` starts the background service through it):
//   <wrapper> /abs/path/to/claude daemon run --origin transient --spawned-by {"label":"claude",...}
// The first argument is the realpath of the running executable (also when claude was started through a symlink),
// the rest are its own args. So clode is in wrapper mode when its first argument is an absolute path to an executable
// it launches: a version in versions/, a blobulated baude, or claude inside a baude's unpack cache.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { clodeDataDir } = require('./clode-paths.cjs');
// The one home of "is this an executable file" (X_OK does not answer that on Windows; test/windows-path-ratchet).
const { isExecutableFile } = require('./path-lookup.cjs');
const { routeMachineCode, BAUDE_PROVIDER, checkLauncherFloor } = require('./machine-code-policy.cjs');
const { detectUpstreamFormat } = require('./upstream-format.cjs');
const { readTrailerFromFile, partialOwner } = require('./baude-blobulate.cjs');
const update = require('./clode-update.cjs');
const { downloadFile, sha256Of } = require('./clode-net.cjs');

const { validVersions, versionsDir, inputsDir, baudeOutputDir, selectVersion, prepare, launchEnv, pruneVersions, updateModeFor, isVersion,
  sweepDeadPartials, FETCH_PARTIAL, baudeUnpackDir } = require('./clode-launch.cjs');

function realOrSelf(p) { try { return fs.realpathSync(p); } catch { return p; } }

function claudeLinkPath(env) {
  return path.join(env.HOME || os.homedir(), '.local', 'bin', 'claude');
}

// What `clode install` may replace: upstream's own link (into versions/, even one whose version has since been
// pruned) or a link to a clode. "A clode" is judged by what the target IS, never by its name (task 7 review, fix
// round 1: a foreign file named `clode` is not one): either it resolves to this clode's own entry, or it resolves to
// a checkout's entry, scripts/stage0.mjs with libexec/clode-main.cjs beside it (an earlier install from another
// checkout). Anything else, including a dangling link that is not into versions/, is someone's, and is refused.
function isCheckoutEntry(real) {
  return path.basename(real) === 'stage0.mjs' && path.basename(path.dirname(real)) === 'scripts'
    && isFileAt(path.join(path.dirname(path.dirname(real)), 'libexec', 'clode-main.cjs'));
}
function isFileAt(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function replaceableLink(link, linkTarget, env, self) {
  const target = path.resolve(path.dirname(link), linkTarget);
  const vdirs = [versionsDir(env), realOrSelf(versionsDir(env))];
  if (vdirs.includes(path.dirname(target))) return true;
  let real;
  try { real = fs.realpathSync(target); } catch { return false; }
  return real === realOrSelf(self) || isCheckoutEntry(real);
}

// Is process.execPath an interpreter running a script (`node <script> ARGS`: argv[1] is the script), rather than clode
// itself (a single binary: argv[1] is already the first argument, `run`, or, when the runtime repeats the
// executable there, execPath again)? The script is a file on disk other than execPath, and when the runtime says which
// module is main, it is that one, so a single binary run in a directory that happens to hold a file named `run` is
// still clode. proc = { execPath, argv, mainFile }, injectable (tests); mainFile is undefined under an ESM entry.
function currentProc() {
  return { execPath: process.execPath, argv: process.argv, mainFile: require.main ? require.main.filename : undefined };
}
function interpreterRunsScript(proc = currentProc()) {
  const arg = proc.argv[1];
  if (!arg) return false;
  const script = realOrSelf(path.resolve(arg));
  if (!isFileAt(script) || script === realOrSelf(proc.execPath)) return false;
  return proc.mainFile ? realOrSelf(proc.mainFile) === script : true;
}

// SELF must be something upstream can exec as CLAUDE_CODE_PROCESS_WRAPPER and a shell can run as `claude`: an
// executable regular file, and not the interpreter running clode (fix round 1: under `node <script>`,
// process.execPath is node; but in a single-binary clode process.execPath IS clode). null when usable, else why not.
function unusableSelf(self, proc = currentProc()) {
  if (!self || !path.isAbsolute(self)) return `clode: cannot tell which file is clode (got ${JSON.stringify(self)})`;
  if (realOrSelf(self) === realOrSelf(proc.execPath) && interpreterRunsScript(proc)) {
    return `clode: ${self} is the interpreter running clode, not clode; run clode from its entry `
      + '(scripts/stage0.mjs in a checkout, or the built clode binary)';
  }
  if (!isExecutableFile(self)) {
    return `clode: ${self} is not an executable file, so it cannot be claude or upstream's process wrapper; `
      + 'run clode from its entry (scripts/stage0.mjs in a checkout, or the built clode binary)';
  }
  return null;
}

// null when `link` is still what lstat said (`was`, null for nothing there), else what changed.
function changedSince(link, was, wasTarget) {
  let now = null;
  try { now = fs.lstatSync(link); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!was) return now ? 'something was created there' : null;
  if (!now) return 'it was removed';
  // Not dev/ino alone: a filesystem may hand a freed inode straight to the next file (ext4 did, in the Linux dev
  // container), so the type, the change time and a link's target are compared too.
  const same = now.dev === was.dev && now.ino === was.ino && now.mode === was.mode && now.ctimeMs === was.ctimeMs
    && (!now.isSymbolicLink() || fs.readlinkSync(link) === wasTarget);
  return same ? null : 'it was replaced';
}

// { status, message }: 0 with what was linked, or 1 naming the path and what is there.
function installClaudeLink({ env = process.env, self }) {
  const bad = unusableSelf(self);
  if (bad) return { status: 1, message: bad };
  const link = claudeLinkPath(env);
  let st = null;
  try { st = fs.lstatSync(link); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const was = st && st.isSymbolicLink() ? fs.readlinkSync(link) : null;
  if (st) {
    const keep = (what) => ({ status: 1, message: `clode: ${link} is ${what}, which is neither upstream's link `
      + `into ${versionsDir(env)} nor a clode; not replacing it (move it aside, then run clode install again)` });
    if (st.isSymbolicLink()) {
      if (!replaceableLink(link, was, env, self)) return keep(`a symlink to ${was}`);
    } else {
      return keep(st.isFile() ? 'a regular file' : st.isDirectory() ? 'a directory' : 'not a symlink');
    }
  }
  fs.mkdirSync(path.dirname(link), { recursive: true });
  // A new link under a temporary name, renamed over the old one (rename(2) replaces a symlink atomically): `claude`
  // is never missing in between. Right before the rename, what is at `link` is looked at again, and must be what was
  // judged replaceable above (or still nothing): something put there since (a race on the user's own ~/.local/bin)
  // is refused, not replaced. Node has no rename-if-unchanged, so the window is narrowed to the two calls, not closed.
  const tmp = `${link}.clode-install.${process.pid}`;
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(self, tmp);
  const changed = changedSince(link, st, was);
  if (changed) {
    fs.rmSync(tmp, { force: true });
    return { status: 1, message: `clode: ${link} changed while installing (${changed}); not replacing it, run clode install again` };
  }
  fs.renameSync(tmp, link);
  return { status: 0, message: `clode: ${link} -> ${self}` };
}

// Only final outputs are wrapper targets. A partial can already be executable
// and have a complete trailer while the blobulator is about to rename it.
function baudeTrailer(file) {
  const name = path.basename(file);
  if (!isVersion(name) || checkLauncherFloor(name)) return null;
  try {
    if (!fs.lstatSync(file).isFile() || !isExecutableFile(file)) return null;
    const trailer = readTrailerFromFile(file);
    return trailer && trailer.version === name ? trailer : null;
  } catch { return null; }
}

// The blobulated baude whose payload hashes to `sha`, or null.
function baudeHolding(sha, dir) {
  let names;
  try {
    if (fs.realpathSync(dir) !== dir) return null;
    names = fs.readdirSync(dir);
  } catch { return null; }
  for (const n of names) {
    const t = baudeTrailer(path.join(dir, n));
    if (t && t.sha256 === sha) return path.join(dir, n);
  }
  return null;
}

// What a wrapper-mode first argument names, or null when it is not one (then it is an ordinary argument):
//   { kind: 'version', version, path }  a version in versions/ (prepare it, then run it)
//   { kind: 'baude', path }             a blobulated baude, or the baude whose payload a cache entry came from
// Throws when the path is claude in the baude unpack cache and no blobulated baude holds that payload any more.
function wrapperTarget(arg, env = process.env) {
  if (typeof arg !== 'string' || !path.isAbsolute(arg) || !isExecutableFile(arg)) return null;
  // Check the argument itself before resolving a symlink to a valid output or payload.
  try { if (!fs.lstatSync(arg).isFile()) return null; } catch { return null; }
  const real = realOrSelf(arg);
  const dir = path.dirname(real);
  const name = path.basename(real);
  if (dir === realOrSelf(versionsDir(env)) && isVersion(name)) return { kind: 'version', version: name, path: real };
  // A shared home may have multiple Blink kits with the very same payload.
  // Permit a relocated data root, but never follow a kit link to a different builder.
  const data = clodeDataDir(env);
  const outputs = path.join(realOrSelf(data), path.relative(data, baudeOutputDir(env)));
  if (dir === outputs) {
    return baudeTrailer(real) ? { kind: 'baude', path: real } : null;
  }
  const sha = path.basename(dir);
  const cache = baudeUnpackDir(env);
  if (name === 'claude' && /^[0-9a-f]{64}$/.test(sha) && cache && path.dirname(dir) === realOrSelf(cache)) {
    const baude = baudeHolding(sha, outputs);
    if (!baude) throw new Error(`clode: ${arg} is a baude payload, but no blobulated baude in `
      + `${outputs} holds it (sha256 ${sha})`);
    return { kind: 'baude', path: baude };
  }
  return null;
}

// R11: with nothing in the route's versions dir (clode-launch.cjs inputsDir: upstream's versions/, or baude-inputs/
// on the baude route), place the routed provider's binary there, as upstream's own updater would: resolve the
// channel, read the manifest, refuse a provider it does not offer, download to a hidden temporary name, check the
// manifest's sha256, mode 0755, rename into place. Returns { version, path, fetched }.
// The route's own refusals come first, before anything is fetched (task 7 review: a compat host whose manifest lacked
// its build was told "no build" rather than "compat is not in the first release"): routing with the baude provider
// assumed offered is what prepareVersion does too; the manifest's real list is asked second, for the provider.
// ALREADY THERE (`clode update` with nothing newer, or a version upstream's updater wrote): checked against the
// manifest's sha256 and fetched again on a mismatch, not trusted for its name. Hashing 324 MB took 930-966 ms
// (sha256Of, three runs on a 324371120-byte file, Linux dev container, 2026-12-19), so the answer is remembered per
// file while it is unchanged (size, mtime, ctime, inode), like knownFormat's. Upstream's own updater writes the manifest's
// bytes unchanged: MEASURED 2026-12-19 (baude-dev, temp HOME, 2.1.352 `claude update` natively): versions/2.1.353
// sha256 6c8bbf41...df399, 324371120 bytes, the 2.1.353 manifest's linux-x64 checksum and size exactly. So on the
// upstream route a mismatch is damage, not a different build.
async function fetchIntoVersions(env, ctx = {}) {
  const { platform = process.platform, arch = process.arch, route = routeMachineCode,
    download = downloadFile, stderr = process.stderr } = ctx;
  const pre = route(platform, arch, [BAUDE_PROVIDER], { env }).route;
  if (pre === 'compat') throw new Error('clode: the compat route is not in the first release');
  const base = update.releasesUrl(env);
  const chan = update.resolveChannel(ctx.channel, env);
  const ver = await update.resolveVersion(chan, base, download);
  if (!ver) throw new Error(`clode: couldn't resolve a version for '${chan}' from ${base}`);
  const floor = checkLauncherFloor(ver);
  if (floor) throw new Error(floor);
  let manifestText;
  try { manifestText = await download(`${base}/${ver}/manifest.json`); } catch (e) {
    throw new Error(`clode: failed to fetch the manifest for ${ver} (${e.message})`);
  }
  const available = update.manifestPlatforms(manifestText);
  const r = route(platform, arch, available, { env });
  // The upstream and compat routes do not consult the manifest (machine-code-policy.cjs), so this is where a
  // provider it does not offer is caught, before ~300 MB of download.
  if (!available.includes(r.provider)) {
    throw new Error(`clode: Claude Code ${ver} has no ${r.provider} build for ${platform}-${arch}; `
      + `its manifest offers only: ${available.join(', ') || '(nothing)'}`);
  }
  const sum = update.checksumFor(manifestText, r.provider);
  if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`clode: the ${ver} manifest has no checksum for ${r.provider}`);
  const dir = inputsDir(r.route, env);
  const dest = path.join(dir, ver);
  // Where a mismatch is known to mean damage (the baude route, whose inputs only clode writes, and upstream's updater
  // on Linux, measured above) the version is fetched again, and a failure to is an error. Elsewhere (upstream's
  // updater on macOS or Windows) it is UNVERIFIED that the updater writes the manifest's bytes unchanged, so the
  // mismatch is said and a fresh copy tried, but a failure to replace the file (a download that fails; on Windows,
  // renaming over a running exe) keeps the one upstream put there rather than refusing to launch.
  let keepOnFailure = false;
  if (isExecutableFile(dest)) {
    if (sha256Known(dest, r.route, env) === sum) return { version: ver, path: dest, fetched: false };
    keepOnFailure = r.route !== 'baude' && platform !== 'linux';
    stderr.write(`clode: ${dest} does not match the ${ver} manifest's sha256 for ${r.provider}${keepOnFailure
      ? ` (that upstream's updater on ${platform} writes the manifest's bytes is UNVERIFIED)` : ''}; fetching it again\n`);
  }
  if (r.route === 'baude' && ctx.ensureLiftMap && env.CLODE_LIFT !== '0' &&
      !env.BLINK_LIFT && !env.BAUDE_MEMORY && validVersions(dir).some(v => v.version !== ver && !checkLauncherFloor(v.version))) {
    if (env.CLODE_LIFT_LATEST === '1') {
      stderr.write('clode: requesting the latest release before translation, startup may be slow\n');
    } else {
      await ctx.ensureLiftMap(ver, sum, env);
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  // An earlier fetch killed mid-download (Ctrl-C on the first `claude`) left its ~324 MB partial; its pid is dead.
  sweepDeadPartials(dir, FETCH_PARTIAL);
  // A leading dot and a non-version name: selectVersion never takes a partial download for a version.
  const tmp = path.join(dir, `.${ver}.clode-partial.${partialOwner()}`);
  stderr.write(`clode: fetching Claude Code ${ver} (${r.provider}) into ${dir}\n`);
  try {
    try { await download(`${base}/${ver}/${r.provider}/${update.binaryFor(manifestText, r.provider)}`, tmp); } catch (e) {
      throw new Error(`clode: download of Claude Code ${ver} failed (${e.message})`);
    }
    if (sha256Of(tmp) !== sum) throw new Error(`clode: checksum mismatch for ${ver} (corrupt or tampered download)`);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, dest);
  } catch (e) {
    if (!keepOnFailure) throw e;
    stderr.write(`clode: keeping ${dest} as upstream's updater left it: ${String(e.message).replace(/^clode: /, '')}\n`);
    return { version: ver, path: dest, fetched: false };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  rememberSha256(dest, r.route, env, sum);
  return { version: ver, path: dest, fetched: true };
}

// The sha256 of a version file, remembered in ${clodeDataDir}/upstream-sha256/<route>/<version> while the file is
// unchanged (same size, mtime, ctime and inode: ctime, because a same-size copy that keeps its mtime can land on a
// reused inode). A record that cannot be read or written only costs the re-hash.
function sha256Record(file, route, env) {
  return path.join(clodeDataDir(env), 'upstream-sha256', route, path.basename(file));
}
function fileKey(file) {
  const st = fs.statSync(file);
  return { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
}
function sameKey(a, b) {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;
}
function sha256Known(file, route, env, hash = sha256Of) {
  const key = fileKey(file);
  try {
    const was = JSON.parse(fs.readFileSync(sha256Record(file, route, env), 'utf8'));
    if (sameKey(was, key) && was.sha256) return was.sha256;
  } catch { /* absent or unreadable: hash */ }
  const sum = hash(file);
  rememberSha256(file, route, env, sum, key);
  return sum;
}
function rememberSha256(file, route, env, sha256, key = fileKey(file)) {
  const rec = sha256Record(file, route, env);
  try {
    fs.mkdirSync(path.dirname(rec), { recursive: true });
    const tmp = `${rec}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ ...key, sha256 }) + '\n');
    fs.renameSync(tmp, rec);
  } catch { /* the next check hashes again */ }
}

// THE SIGNAL MODEL, restored from runBundle (libexec/clode-run.cjs before ce8903c4 deleted it). The child stays in
// the launcher's foreground process group, so the KERNEL delivers tty signals (Ctrl-C = SIGINT, Ctrl-\ = SIGQUIT) to
// it directly and its own handlers apply (the TUI's "press Ctrl-C twice to exit"), exactly as under exec. Therefore:
//   - the parent IGNORES SIGINT/SIGQUIT: it must not die out from under the TUI, and forwarding would deliver them
//     twice;
//   - the parent FORWARDS SIGTERM/SIGHUP, which are sent to the launcher's pid alone and never reach the child;
//   - on exit the handlers come down and the status is mirrored: a signal death is 128 + signum (130 for SIGINT),
//     otherwise the child's own code.
// spawn/procOn/procOff/exit/stderr are injectable so tests never signal or exit the test process.
function execChild(opts) {
  const {
    file, args = [], env = process.env,
    spawn: spawnFn = spawn,
    procOn = (s, cb) => process.on(s, cb),
    procOff = (s, cb) => process.removeListener(s, cb),
    exit = (c) => process.exit(c),
    stderr = process.stderr,
  } = opts;
  const child = spawnFn(file, args, { stdio: 'inherit', env });
  const handlers = {};
  for (const s of ['SIGINT', 'SIGQUIT']) {
    handlers[s] = () => {};
    procOn(s, handlers[s]);
  }
  for (const s of ['SIGTERM', 'SIGHUP']) {
    handlers[s] = () => { try { child.kill(s); } catch { /* already gone */ } };
    procOn(s, handlers[s]);
  }
  const cleanup = () => { for (const s of Object.keys(handlers)) procOff(s, handlers[s]); };
  child.on('exit', (code, signal) => {
    cleanup();
    if (signal) { exit(128 + os.constants.signals[signal]); return; }
    exit(code == null ? 1 : code);
  });
  child.on('error', (e) => {
    cleanup();
    stderr.write(`clode: failed to launch ${file}: ${e.message}\n`);
    exit(1);
  });
  return child;
}

// Read the whole binary and say which kind it is. Both kinds go the same way below: a JS-era upstream (<= 2.1.337)
// is a Bun executable just as a machine-code one is, so it runs as-is, or under Blink, alike. What detection adds
// here is the loud refusal of a file that is neither (a truncated download, something that is not Claude Code).
// A view of the Buffer, not a copy: the file is ~324 MB.
function defaultDetect(file) {
  const b = fs.readFileSync(file);
  return detectUpstreamFormat(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
}

// detect(file), remembered per version while the file is unchanged (same size, mtime, ctime and inode), in
// ${clodeDataDir}/upstream-format/<version>. MEASURED 2026-12-19 on 2.1.353 linux-x64 in the Linux dev container:
// reading the 324 MB file took 347 ms of a 681 ms `claude --version` through clode (17 ms direct), and the launcher
// held 703 MB RSS three seconds into the session, 65 MB by 28 s. Every launch and every self-spawn paid that; now only
// the first launch of a version does. A cache that cannot be read or written only costs the re-read.
function knownFormat(v, env, detect) {
  const st = fs.statSync(v.path);
  const key = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
  const file = path.join(clodeDataDir(env), 'upstream-format', v.version);
  try {
    const was = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (sameKey(was, key) && was.kind) return was.kind;
  } catch { /* absent or unreadable: detect */ }
  const { kind } = detect(v.path);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ ...key, kind }) + '\n');
    fs.renameSync(tmp, file);
  } catch { /* the next launch detects again */ }
  return kind;
}

// The executable to run for an on-disk version, and its route. Check the floor before reading the version.
async function prepareVersion(v, c, lift) {
  const floor = checkLauncherFloor(v.version);
  if (floor) throw new Error(floor);
  // The bytes are already here, so the only manifest question routing asks (does it offer the baude provider) was
  // settled when they were fetched.
  const { route } = c.route(c.platform, c.arch, [BAUDE_PROVIDER], { env: c.env });
  knownFormat(v, c.env, c.detect);
  const exe = await prepare(v.path, route, c.env,
    { blink: c.blink, loader: c.loader, blobulate: c.blobulate, checkInput: c.checkInput,
      verifyPayload: !!c.chooseLift, payloadHash: lift?.payloadHash });
  return { exe, route };
}

// `clode update`: update mode A's half of the job (clode-launch.cjs's updateModeFor says which route is A, and why).
// The channel's newest version goes into the route's versions dir through the launcher's own fetch
// (fetchIntoVersions: manifest, routed provider, sha256, atomic rename), unless it is already there and matches the
// manifest, and is then prepared the way a launch prepares it (for baude: blobulated), so the next `claude` starts it
// without a wait. Resolves to { version, path, exe, route, fetched }. ctx as for launch.
async function updateVersions(ctx) {
  const c = {
    env: process.env, platform: process.platform, arch: process.arch, stderr: process.stderr,
    route: routeMachineCode, detect: defaultDetect, ...ctx,
  };
  const got = await fetchIntoVersions(c.env, c);
  const { exe, route } = await prepareVersion(got, c);
  if (route === 'baude' && c.chooseLift && c.env.CLODE_LIFT !== '0' &&
      !c.env.BLINK_LIFT && !c.env.BAUDE_MEMORY) {
    try { await c.chooseLift([got], c.env); }
    catch (e) { c.stderr.write('clode: skipping translation: ' + e.message + '\n'); }
  }
  return { ...got, exe, route };
}

// `clode update` with its report: one line on stdout, or the refusal on stderr. Resolves to the exit status. Shared by
// the verb (clode-main.cjs) and by `claude update` on a mode A route (launch, below).
async function runUpdate(ctx) {
  const out = ctx.stdout || process.stdout;
  const err = ctx.stderr || process.stderr;
  try {
    const r = await updateVersions(ctx);
    out.write(`clode: Claude Code ${r.version} ${r.fetched ? 'fetched into' : 'is already in'} `
      + `${path.dirname(r.path)}${r.route === 'baude' ? `, baude ready at ${r.exe}` : ''}\n`);
    return 0;
  } catch (e) {
    const msg = String(e && e.message || e);
    err.write((msg.startsWith('clode: ') ? msg : `clode: update failed: ${msg}`) + '\n');
    return 1;
  }
}

// The route this host takes, asked the way prepareVersion asks it (the baude provider assumed offered: whether the
// manifest offers it is fetchIntoVersions' question).
function hostRoute(c) {
  const { route } = c.route(c.platform, c.arch, [BAUDE_PROVIDER], { env: c.env });
  return route;
}

// Where the launcher can tell which versions are running, so where it prunes: Linux (/proc), and the baude route on
// the other POSIX hosts (ps; clode-launch.cjs runningProcs). Not the native routes off Linux: there upstream's own
// updater (mode B) keeps versions/, and launching through clode leaves that exactly as it was without clode.
function prunesHere(platform, route) {
  return platform === 'linux' || (route === 'baude' && platform !== 'win32');
}

// UNDER update mode A, upstream's own `claude update` is no updater: with DISABLE_UPDATES=1 it prints a refusal and
// exits 0. MEASURED 2026-12-19 (baude-dev, temp HOME, 2.1.353 linux-x64 natively, `DISABLE_UPDATES=1 claude update`):
// "Updates are disabled by your administrator. Contact your IT team to get the latest version.", exit status 0. That
// is wrong for a clode user, whose updater is `clode update`, so `claude update` on a mode A route runs it instead.
const UPDATE_REDIRECT = 'clode: Claude Code\'s own updater is off under baude (clode sets DISABLE_UPDATES=1 there); '
  + 'running `clode update` instead\n';

// launch(args, ctx): run Claude Code with `args`. Resolves to the child once it has been spawned; a refusal prints
// one line and exits 1 (through ctx.exit). ctx: { env, self, platform, arch, stdout, stderr, exit, spawn, procOn,
// procOff, route, detect, blink, loader, blobulate, checkInput, download, prune, proc } — everything but env and self
// defaults to the real thing (prune: pruneVersions; proc: this process's shape, for unusableSelf).
async function launch(args, ctx) {
  const c = {
    env: process.env, platform: process.platform, arch: process.arch, stderr: process.stderr,
    exit: (code) => process.exit(code), route: routeMachineCode, detect: defaultDetect, prune: pruneVersions, ...ctx,
  };
  let target;
  let exe;
  let route;
  let selected = null;
  let lift = null;
  let retained = [];
  let dir = null;
  let rest = args;
  try {
    const bad = unusableSelf(c.self, c.proc);
    if (bad) throw new Error(bad);
    target = wrapperTarget(args[0], c.env);
    if (target) {
      rest = args.slice(1);
      if (target.kind === 'baude') {
        if (hostRoute(c) !== 'baude') throw new Error('clode: baude self-spawn requires the baude route');
        exe = target.path;
        route = 'baude';
      } else {
        ({ exe, route } = await prepareVersion(target, c));
      }
    } else {
      const here = hostRoute(c);
      if (args[0] === 'update' && updateModeFor(here) === 'A') {
        c.stderr.write(UPDATE_REDIRECT);
        return c.exit(await runUpdate(c));
      }
      dir = inputsDir(here, c.env);
      selected = selectVersion(dir);
      if (!selected) {
        await fetchIntoVersions(c.env, c);
        selected = selectVersion(dir);
      }
      if (here === 'baude' && c.chooseLift && c.env.CLODE_LIFT !== '0' &&
          !c.env.BLINK_LIFT && !c.env.BAUDE_MEMORY) {
        try {
          const choice = await c.chooseLift(validVersions(dir), c.env);
          if (choice) {
            const other = c.env.CLODE_LIFT_LATEST === '1' ? choice.selected : selected;
            retained = [other.version, other.path];
            if (choice.selected.version === selected.version || c.env.CLODE_LIFT_LATEST !== '1') {
              lift = choice;
              selected = choice.selected;
            }
          }
        } catch (e) {
          c.stderr.write('clode: skipping translation: ' + e.message + '\n');
        }
      }
      ({ exe, route } = await prepareVersion(selected, c, lift));
    }
  } catch (e) {
    const msg = String(e && e.message || e);
    c.stderr.write((msg.startsWith('clode: ') ? msg : `clode: ${msg}`) + '\n');
    return c.exit(1);
  }
  const env = launchEnv(c.env, { self: c.self, platform: c.platform, updateMode: updateModeFor(route), route,
    stderr: c.stderr });
  if (lift) Object.assign(env, lift.env);
  const child = execChild({ file: exe, args: rest, env, spawn: c.spawn, procOn: c.procOn, procOff: c.procOff,
    exit: c.exit, stderr: c.stderr });
  // Prune only once the chosen version is running, never the one just chosen, and only on a user's launch (a
  // self-spawn is not the moment to tidy up), and only where clode can see which versions are in use (prunesHere):
  // deleting a running version is worse than keeping an old one.
  if (selected && prunesHere(c.platform, route)) {
    try { c.prune(dir, { keep: [selected.version, selected.path, ...retained], env: c.env }); } catch (e) {
      c.stderr.write(`clode: pruning stopped: ${String(e && e.message || e).replace(/^clode: /, '')}\n`);
    }
  }
  return child;
}

module.exports = { claudeLinkPath, installClaudeLink, unusableSelf, interpreterRunsScript, wrapperTarget,
  fetchIntoVersions, updateVersions, runUpdate, knownFormat, execChild, launch, prunesHere };
