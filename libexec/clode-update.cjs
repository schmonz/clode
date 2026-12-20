'use strict';
// clode-update — JS port of bin/clode's update + post-update signals digest.
//
//   clode_update         (bin/clode:349)  ->  clodeUpdate(channel, opts)   [async]
//   clode_signals_report (bin/clode:335)  ->  clodeSignalsReport(...)      [async]
//
// Host-agnostic fetch of the upstream Claude Code JS into a clode-owned provider
// store: resolve a version (from a channel file or a numeric arg), read the
// platform checksum from manifest.json, download the FIXED platform binary to a
// temp partial, verify its sha256, atomically rename into place, chmod +x, then
// re-point the `current` symlink and print a warn-only "direction of travel"
// signals digest. Behavior-for-behavior with the sh launcher, including every
// exact message and the atomic temp->verify->rename->symlink ordering.
//
// The sh shells out to curl/wget + sha256sum/shasum; this port reuses clode-net's
// downloadFile (built-in fetch/file://) + sha256Of (crypto). Dropping curl/wget
// is an explicit project goal, so (unlike sh) there is no downloader precheck.
// Node stdlib + sibling requires only.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { downloadFile, sha256Of } = require('./clode-net.cjs');
const cpaths = require('./clode-paths.cjs');
// WHICH upstream build a host fetches: libexec/provider-policy.cjs, pure, so the store's reader can ask it too.
const { providerFor, upstreamCarvesOs, providerKeyFor } = require('./provider-policy.cjs');
const { currentVersion, setCurrent, rekeyLegacyEntry } = require('./clode-current.cjs');

// `[ -f "$p" ]`: exists AND is a regular file.
function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

// `[ -d "$p" ]`: exists AND is a directory.
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

// Env defaults, mirroring bin/clode:323-327,371.
function releasesUrl(env) {
  return env.CLODE_RELEASES_URL || 'https://downloads.claude.ai/claude-code-releases';
}
function manifestPlatforms(manifestText) {
  try { const m = JSON.parse(manifestText); return Object.keys(m.platforms || m); }
  catch { return []; }
}



function fetchPlatform(env, manifestText, opts) {
  if (env.CLODE_FETCH_PLATFORM) return env.CLODE_FETCH_PLATFORM;
  return providerFor(process.platform, process.arch, manifestPlatforms(manifestText || ''), opts);
}
function changelogUrl(env) {
  return env.CLODE_CHANGELOG_URL ||
    'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
}
function providersDir(env) {
  return cpaths.providersDir(env);
}

// Settings files claude reads the auto-update channel from, HIGHEST precedence
// first: enterprise-managed policy (platform-fixed path), then user settings
// (CLODE honors CLAUDE_CONFIG_DIR like claude, defaulting to ~/.claude). We scope
// to the machine/user-global tiers where `autoUpdatesChannel` actually lives, not
// per-directory project settings (a global provider fetch has no project cwd).
function settingsFiles(env) {
  const managed = process.platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode/managed-settings.json'
    : process.platform === 'win32'
      ? 'C:\\ProgramData\\ClaudeCode\\managed-settings.json'
      : '/etc/claude-code/managed-settings.json';
  const cfgDir = env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR !== ''
    ? env.CLAUDE_CONFIG_DIR
    : path.join(env.HOME || '', '.claude');
  return [managed, path.join(cfgDir, 'settings.json')];
}

// The `autoUpdatesChannel` value from the first settings file that defines it as
// a non-empty string, or '' if none do. Best-effort: an absent/unreadable/invalid
// file is skipped, never thrown (a broken settings.json must not break `update`).
function readAutoUpdatesChannel(env) {
  for (const f of settingsFiles(env)) {
    let obj;
    try { obj = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    const v = obj && obj.autoUpdatesChannel;
    if (typeof v === 'string' && v !== '') return v;
  }
  return '';
}

// Resolve the effective channel, matching claude's precedence: an explicit CLI
// arg wins; else the autoUpdatesChannel setting; else 'latest' (claude's default).
function resolveChannel(explicit, env) {
  if (typeof explicit === 'string' && explicit !== '') return explicit;
  return readAutoUpdatesChannel(env) || 'latest';
}

// Extract the platform's checksum from a manifest body. Mirrors the inline node
// in bin/clode:365-366: `const p = m.platforms || m; (p[plat]||{}).checksum||""`,
// tolerant of a flat (no top-level "platforms") shape. Any parse error -> "".
function checksumFor(manifestText, plat) {
  try {
    const m = JSON.parse(manifestText);
    const p = m.platforms || m;
    return (p[plat] || {}).checksum || '';
  } catch {
    return '';
  }
}

// The container filename for a platform, from the manifest's platforms.<plat>.binary
// (self-describing: "claude" for linux-x64, "claude.exe" for win32-x64). Defaults to
// "claude". This is only the name of the file we DOWNLOAD — we carve the JS out of it
// and store it under clode's canonical `claude` name; we never run it, so which
// platform's container we fetch is arbitrary (the JS is identical per version).
function binaryFor(manifestText, plat) {
  try {
    const m = JSON.parse(manifestText);
    const p = m.platforms || m;
    return (p[plat] || {}).binary || 'claude';
  } catch {
    return 'claude';
  }
}

// The version a channel names: a numeric channel is used as-is; otherwise fetch the channel file from `base` and trim
// all CR/LF (bin/clode:355-358). '' when the fetch fails or the answer is not N.N.N (glob [0-9]*.[0-9]*.[0-9]* over
// the whole string). Shared with the launcher's first fetch into upstream's versions dir (clode-launcher.cjs).
async function resolveVersion(chan, base, download = downloadFile) {
  let ver;
  if (/^[0-9]/.test(chan)) {
    ver = chan;
  } else {
    try {
      const body = await download(`${base}/${chan}`);
      ver = body.replace(/[\r\n]/g, '');
    } catch {
      ver = '';
    }
  }
  return /^[0-9].*\.[0-9].*\.[0-9]/.test(ver) ? ver : '';
}

// After an update, surface Anthropic's direction-of-travel signals (release-note
// lines + bundle markers bearing on running the JS under Node). Prints a digest
// to `stderr`; in a source checkout also writes a reviewable signals/<ver>.json.
// STRICTLY best-effort — never throws, never affects the update's exit status
// (warn-only by design). No-op when clode-signals.cjs is absent. Async because it
// fetches the changelog via downloadFile.
//
// opts: { env, libexec, here, node=process.execPath, stderr=process.stderr }.
async function clodeSignalsReport(ver, prev, bin, opts = {}) {
  let cldir = null;   // the changelog's private temp dir, removed in the finally
  try {
    const {
      env = process.env,
      libexec,
      here,
      node = process.execPath,
      stderr = process.stderr,
    } = opts;
    if (!libexec) return;
    const tool = path.join(libexec, 'clode-signals.cjs');
    if (!isFile(tool)) return;

    // Best-effort changelog fetch to a temp file (mirrors bin/clode:339-340), in a directory of its own (mkdtemp:
    // not a predictable name in a shared /tmp, as clode-changelog.<pid> was).
    cldir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-changelog-'));
    const cltmp = path.join(cldir, 'CHANGELOG.md');
    let cl = '';
    try { await downloadFile(changelogUrl(env), cltmp); cl = cltmp; } catch { /* offline: skip */ }

    // Snapshot dir: CLODE_SIGNALS_DIR, else the source checkout's signals/ dir
    // when running from a git checkout (bin/clode:341-342).
    let sigdir = env.CLODE_SIGNALS_DIR || '';
    if (!sigdir && here && isDir(path.join(here, '..', '.git'))) {
      sigdir = path.join(here, '..', 'signals');
    }

    // Build argv with only the flags whose values are non-empty (${x:+--flag "$x"}).
    const args = ['--version', ver];
    if (prev) args.push('--prev', prev);
    if (bin) args.push('--bundle', bin);
    if (cl) args.push('--changelog-file', cl);
    if (sigdir) args.push('--snapshot-dir', sigdir);

    // Spawn the signals tool. sh runs `"$NODE" tool ... 2>/dev/null` and the
    // caller redirects the tool's STDOUT (the digest) to stderr; mirror that:
    // capture stdout -> stderr, discard the tool's own stderr, never throw.
    const r = spawnSync(node, [tool, ...args], { env, encoding: 'utf8' });
    if (r && r.stdout) stderr.write(r.stdout);
  } catch {
    // warn-only: any failure in the signals digest is swallowed.
  } finally {
    if (cldir) { try { fs.rmSync(cldir, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

// Fetch + install the upstream JS into the provider store. Mirrors clode_update.
// Returns 0 on success (including the already-have short-circuit) and 1 on any
// resolve/fetch/verify failure — main() awaits this and exits with the status.
//
// opts: { env=process.env, libexec, here, node=process.execPath,
//         stderr=process.stderr }.
async function clodeUpdate(channel, opts = {}) {
  const {
    env = process.env,
    libexec,
    here,
    node = process.execPath,
    stderr = process.stderr,
  } = opts;
  const err = (m) => stderr.write(m + '\n');

  const chan = resolveChannel(channel, env);
  const base = releasesUrl(env);

  const ver = await resolveVersion(chan, base);
  if (!ver) {
    err(`clode: couldn't resolve a version for '${chan}' from ${base}`);
    return 1;
  }

  // Fetch + parse the manifest for this version's platform checksum.
  let manifestText;
  try {
    manifestText = await downloadFile(`${base}/${ver}/manifest.json`);
  } catch {
    err(`clode: failed to fetch manifest for ${ver}`);
    return 1;
  }
  const plat = fetchPlatform(env, manifestText, { log: err });
  const sum = checksumFor(manifestText, plat);
  if (!/^[0-9a-f]/.test(sum)) {
    err(`clode: platform ${plat} not in manifest for ${ver}`);
    return 1;
  }

  const providers = providersDir(env);
  // THE DESTINATION IS KEYED BY WHAT WE ARE FETCHING, not by the version alone. This used
  // to be `path.join(providers, ver)` and the `haveIt` short-circuit below turned that into
  // a silent first-writer-wins: fetch linux-x64 for a version, then fetch darwin-arm64 for
  // the SAME version, and the second one found a byte-verified `claude` already there,
  // announced "already have", and re-pointed `current` at the LINUX bytes. `plat` is
  // already the OS-matched decision providerFor() made a few lines up, so the key is just
  // that decision written down. See clode-paths.cjs's PROVIDER STORE LAYOUT comment.
  const dest = path.join(cpaths.providerVersionDir(env, ver), providerKeyFor(plat));
  const bin = path.join(dest, 'claude');

  // Re-key any legacy version-only entry for this version BEFORE the have-it check, so an
  // upgrade does not re-download bytes the store already holds (clode-current's
  // rekeyLegacyEntry; it is a rename, and a no-op once done).
  rekeyLegacyEntry(env, ver);

  // The version `current` points at now — for no-op detection and the signals
  // diff's baseline.
  const prevVer = currentVersion(env);

  const haveIt = isFile(bin) && sha256Of(bin) === sum;

  // Nothing to do: we already have this exact build AND `current` already points
  // at it. Report it cleanly and stop — no false "updated to", and no signals
  // digest diffing the version against itself.
  if (haveIt && prevVer === ver) {
    err(`clode: already up to date (${ver}).`);
    return 0;
  }

  if (haveIt) {
    // Byte-verified copy on disk (a re-point to an already-fetched version):
    // short-circuit the download (bin/clode:373-385).
    err(`clode: already have ${ver}`);
  } else {
    err(`clode: fetching Claude Code ${ver} (${plat})...`);
    fs.mkdirSync(dest, { recursive: true });
    const tmp = path.join(dest, '.claude.partial');
    // Progress rendering: the provider binary is ~240MB, so a silent download
    // "looks eternally stuck". Update in place on a TTY (\r + clear-to-EOL);
    // fall back to a newline every 10% for a piped/log stderr. Throttled to
    // integer-percent changes (or ~4MB steps when content-length is absent).
    const isTTY = !!stderr.isTTY;
    let lastStep = -1;
    const onProgress = (received, total) => {
      let line, step;
      if (total > 0) {
        step = Math.floor((received / total) * 100);
        if (step === lastStep) return;
        line = `clode: fetching ${ver} — ${step}% (${(received / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB)`;
      } else {
        step = Math.floor(received / 4194304);
        if (step === lastStep) return;
        line = `clode: fetching ${ver} — ${(received / 1048576).toFixed(1)} MB`;
      }
      lastStep = step;
      if (isTTY) stderr.write(`\r${line}\x1b[K`);
      else if (total <= 0 || step % 10 === 0) stderr.write(`${line}\n`);
    };
    try {
      await downloadFile(`${base}/${ver}/${plat}/${binaryFor(manifestText, plat)}`, tmp, { onProgress });
      if (isTTY && lastStep >= 0) stderr.write('\n'); // finish the in-place line
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* absent */ }
      err('clode: download failed');
      return 1;
    }
    if (sha256Of(tmp) !== sum) {
      try { fs.unlinkSync(tmp); } catch { /* absent */ }
      err(`clode: checksum mismatch for ${ver} (corrupt or tampered download)`);
      return 1;
    }
    fs.renameSync(tmp, bin);                                   // atomic mv
    fs.chmodSync(bin, fs.statSync(bin).mode | 0o111);          // chmod +x
  }

  // Atomically re-point current -> ver.
  setCurrent(env, ver);

  err(`clode: fetched ${ver} — now the active provider.`);

  // Warn-only post-update signals digest (never affects the exit status). Only
  // when the effective version actually changed — a same-version diff is noise.
  if (prevVer !== ver) {
    await clodeSignalsReport(ver, prevVer, bin, { env, libexec, here, node, stderr });
  }

  return 0;
}

module.exports = { clodeUpdate, clodeSignalsReport, resolveChannel, resolveVersion, releasesUrl, checksumFor, binaryFor, providerFor, upstreamCarvesOs, manifestPlatforms, providerKeyFor };
