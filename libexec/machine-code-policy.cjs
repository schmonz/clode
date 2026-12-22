'use strict';
// WHAT clode does with MACHINE-CODE upstream (Bun --aot, >= 2.1.339; libexec/upstream-format.cjs says which
// binary is which): run it as-is, run it through the macOS-compat path, or run it under baude. One pure function,
// spawn-free, so the launcher asks it rather than restating the table. The rule restated:
//   - hosts upstream builds for and that can run it  -> 'upstream' (linux, darwin >= macOS 13, win32);
//   - darwin older than macOS 13 (Darwin 22)          -> 'compat'   (upstream's binary needs a newer libSystem);
//   - everything else (the BSDs, linux riscv64, ...)  -> 'baude'    (patched Blink running upstream linux-x64-musl).
// Also here: the launcher's floor (the oldest upstream the launcher mode supports) and the baude pin reader.
const os = require('node:os');
const path = require('node:path');
const { isMuslRuntime } = require('./provider-policy.cjs');
const { compareVersions } = require('./version-compare.cjs');
const { pinIn } = require('./upstream-pin.cjs');

// Upstream builds this for baude to run, whatever the host: the one binary Blink can host.
const BAUDE_PROVIDER = 'linux-x64-musl';
// macOS 13 is Darwin 22; below it upstream's darwin binaries do not start.
const DARWIN_MIN_UPSTREAM_MAJOR = 22;
// The oldest upstream the launcher mode supports. Below it, refuse and name it.
const LAUNCHER_FLOOR = '2.1.208';

function darwinMajorFromOs() { return parseInt(os.release(), 10); }

// CLODE_FORCE_ROUTE=baude sends a host upstream builds for down the baude route anyway, so the baude path (and
// upstream's updater under Blink) can be exercised on the Linux x64 box where Blink is built and tested. Forced there,
// it is a test hook, not a production route: upstream runs natively on linux-x64. Self-spawn through clode cannot be
// exercised that way (plan 2c Task 8, measured): on an x86-64 Linux host Blink emulates every host executable, so
// clode's wrapper runs under Blink and the baude it spawns runs as Blink under Blink. It is also the baude route's
// opt-in (baudeRefusal, below). Read here and nowhere else; any other non-empty value is refused rather than ignored.
function forcedRoute(env) {
  const v = env.CLODE_FORCE_ROUTE;
  if (!v) return null;
  if (v !== 'baude') throw new Error(`clode: CLODE_FORCE_ROUTE=${v} is not a route clode can force (only 'baude')`);
  return v;
}

function routeMachineCode(platform, arch, available, opts = {}) {
  const log = opts.log || (() => {});
  const forced = forcedRoute(opts.env || process.env);
  if (forced) return baudeRoute(available, log, `CLODE_FORCE_ROUTE=baude on ${platform}-${arch}`);
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    const musl = 'isMusl' in opts ? opts.isMusl : isMuslRuntime();
    return { route: 'upstream', provider: `linux-${arch}${musl ? '-musl' : ''}` };
  }
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) {
    const major = 'darwinMajor' in opts ? opts.darwinMajor : darwinMajorFromOs();
    // A release we cannot read is not "old": NaN >= 22 is false, which would quietly pick compat.
    if (!Number.isInteger(major)) {
      throw new Error(`clode: cannot tell which macOS this is (its Darwin major version reads as ${String(major)}; `
        + `os.release() is ${JSON.stringify(os.release())}), so not whether upstream's darwin-${arch} build runs here`);
    }
    return { route: major >= DARWIN_MIN_UPSTREAM_MAJOR ? 'upstream' : 'compat', provider: `darwin-${arch}` };
  }
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) {
    return { route: 'upstream', provider: `win32-${arch}` };
  }
  return baudeRoute(available, log, `${platform}-${arch} has no upstream build`);
}

function baudeRoute(available, log, why) {
  if (!available.includes(BAUDE_PROVIDER)) {
    throw new Error(`clode: ${why}, so it runs upstream under baude, which needs the ${BAUDE_PROVIDER} provider, `
      + `but the manifest offers only: ${available.join(', ') || '(nothing)'}`);
  }
  log(`clode: ${why}; running ${BAUDE_PROVIDER} under baude`);
  return { route: 'baude', provider: BAUDE_PROVIDER };
}

// THE BAUDE ROUTE IS OPT-IN (ruling R13). Plan 2a's gate is met, so the reason is no longer "it crashes":
//   - MEASURED: 100 of 100 `claude -p hello` runs reach the expected result on linux-x64 (patches 0001-0010, 2026-12-20),
//     on linux-arm64 (0001-0012), on NetBSD 11 arm64 (0001-0019) and on NetBSD 11 amd64 (0001-0023, plan 2d Task 6;
//     the re-gate with 0001-0023 gave 100 of 100 on all four hosts) and on OpenBSD 8.0 amd64 (0001-0028, plan 2e
//     Task 7; the re-gate with 0001-0028 gave 100 of 100 on all five hosts: docs/baude-reliability.md, "Plan 2e
//     re-gate"). That is a one-shot print run, not real work, and it is not measured on any other host. Lifting this
//     refusal is plan 3's call, per host.
//   - Claude's self-spawn (`claude daemon`, respawn) through the process wrapper is measured only as far as an idle
//     daemon starting. A raw wrapper gets ENOEXEC on arm64 (measured: Linux and NetBSD) and on NetBSD 11 amd64
//     (measured, 0001-0023, plan 2d Task 5: the wrapper's /bin/sh runs natively, patch 0022, and the NetBSD kernel
//     will not exec the Linux payload). With clode's own wrapper mode (wrapperTarget in clode-launcher.cjs maps the
//     cached payload back to its baude), `respawn --all` with ~/.claude present brought the daemon up on NetBSD 11
//     arm64 (8.6 s, 0001-0019), on Ubuntu 24 arm64 (7.9 s, 0001-0021, plan 2c Task 8), on NetBSD 11 amd64 (19.5 s
//     and 15.9 s, 0001-0023, plan 2d Task 5; the wrapper shell and clode's node ran natively, one Blink ran the
//     daemon) and on OpenBSD 8.0 amd64 (22.9 s and 22.4 s, 0001-0028, plan 2e Task 5, the same chain; there a raw
//     wrapper's /bin/sh, run natively, fails to exec the payload and then reads it as a script: "syntax error: NUL
//     byte unexpected"); a session the daemon launches is not measured anywhere. linux-x64 is not a production baude
//     route (routeMachineCode sends it to 'upstream'); forced there, clode's wrapper does not bring the daemon up,
//     because the baude it spawns runs as Blink under Blink (measured, docs/baude-reliability.md "Self-spawn through
//     clode (plan 2c Task 8)").
// (Plan 1's other blocker, Blink's `-C <root>:` overlay diverting Claude's state into the unpack cache, is gone: baude
// runs with no overlay, `-C /`, since plan 2a task 2.)
// routeMachineCode stays the pure verdict ("this host takes baude"); the launcher asks this at launch, where the route
// is acted on, and refuses unless CLODE_FORCE_ROUTE=baude. null when the route may run, else the refusal.
function baudeRefusal(env = process.env) {
  if (env.CLODE_FORCE_ROUTE === 'baude') return null;
  return 'clode: this machine runs Claude Code under baude (Blink), which is not validated for real work yet: '
    + 'one-shot `claude -p` runs are reliable on Linux x64, Linux arm64, NetBSD 11 arm64, NetBSD 11 amd64 and OpenBSD '
    + '8.0 amd64, but '
    + 'Claude\'s self-spawn (its background daemon, respawn) through clode is measured only as far as an idle daemon '
    + 'starting on Linux arm64, NetBSD 11 arm64, NetBSD 11 amd64 and OpenBSD 8.0 amd64, and other hosts are not '
    + 'done. To run it anyway, set CLODE_FORCE_ROUTE=baude';
}

// null when `version` is supported, else the refusal message (which names the floor).
function checkLauncherFloor(version) {
  if (compareVersions(version, LAUNCHER_FLOOR) >= 0) return null;
  return `clode: upstream ${version} is older than the launcher floor ${LAUNCHER_FLOOR}; `
    + `use ${LAUNCHER_FLOOR} or newer`;
}

// The version UPSTREAM_PIN_BAUDE pins (its one `claude-code <version>` line); null when the file or line is absent.
// A separate file from UPSTREAM_PIN because the two pins move independently; one parser for both (upstream-pin.cjs).
function baudePin(repo = path.resolve(__dirname, '..'), read) {
  return pinIn(path.join(repo, 'UPSTREAM_PIN_BAUDE'), read);
}

module.exports = { routeMachineCode, BAUDE_PROVIDER, LAUNCHER_FLOOR, checkLauncherFloor, baudePin, baudeRefusal };
