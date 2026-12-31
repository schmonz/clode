'use strict';
// ONE source of truth for clode's OWN artifact names: the published asset filename,
// the `--list-targets` tag, the engine artifact name, and platform-tag's build/host
// tokens all derive from here, so a download name == its `--list-targets` tag == the
// engine a fetching clode looks for. Externally-fixed spellings are NOT produced here
// (they stay map-only in their own consumers): Node `process.arch`/`process.platform`,
// upstream Bun provider strings (`linux-x64`), NetBSD MACHINE_ARCH (`evbarm`), toolchain
// triples (`x86_64-apple-darwin`), file(1). Decisions locked 2026-07-27 (see
// docs/superpowers/plans/2026-07-27-arch-artifact-name-rationalization.md):
//   arch = common Unix/Debian vocabulary (amd64/arm64/i386/ppc/sparc/m68k/…);
//   OS word `macos` for the Darwin era; floor is DASHED (<os>-<floor>-<arch>);
//   engine/pin = <engine>-<os>-<arch>-<ver>[-<sha7>].

// OS word: only darwin -> macos. Everything else is already our canonical word
// (linux, windows, netbsd, freebsd, openbsd, dragonflybsd, omnios, openindiana,
// solaris, midnightbsd, haiku). win32/dragonfly are Node process.platform only.
const OS_MAP = { darwin: 'macos' };
// Arch: a TOTAL normalizer from every spelling that can reach a name-builder ->
// our canonical Unix/Debian vocabulary. It must handle the raw LEG TOKEN alone
// (bash's asset-name mirror has only the token, never guest-arch), so the NetBSD
// PORT names that some leg tokens use as their arch segment (macppc/pmax/sgimips)
// are normalized here too. Anything already canonical (amd64/arm64/i386/ppc/sparc/
// sparc64/m68k/mipsel/mipseb/mips64eb/riscv64/s390x/alpha/hppa/sh3el/loongarch64/
// armv7/earmv7hf/ppc64le) is absent -> identity.
const ARCH_MAP = {
  // our leg-token spellings
  x64: 'amd64', x86: 'i386',
  // NetBSD port names used as a token's arch segment (netbsd-macppc/-pmax/-sgimips)
  macppc: 'ppc', pmax: 'mipsel', sgimips: 'mipseb',
  // Node process.arch / native (Mach-O, CMAKE, guest-arch) spellings, so the same
  // map serves platform-tag's host arch and any guest-arch consumer.
  ia32: 'i386', x86_64: 'amd64', aarch64: 'arm64', powerpc: 'ppc',
};

function canonOs(os) { return OS_MAP[os] || os; }
function canonArch(arch) { return ARCH_MAP[arch] || arch; }

// NODE's OS word -> ours. OS_MAP above is keyed on the words our own leg tokens use, where
// `windows` and `dragonflybsd` are already canonical; Node spells those two `win32` and
// `dragonfly`, and upstream's provider-manifest platform strings share Node's spelling
// (`win32-x64`). So anything reading a NODE platform -- process.platform, a manifest
// platform string, a container sniff -- needs this extra hop, and before this existed each
// such caller kept a PRIVATE copy of it (libexec/clode-build.cjs's CARVE_TO_CANON was
// one). A second spelling of the one vocabulary is the disease this file exists to cure,
// so the hop lives here, next to its inverse (targetToNode, below).
const NODE_TO_OS = { win32: 'windows', dragonfly: 'dragonflybsd' };
function canonOsFromNode(platform) { return NODE_TO_OS[platform] || canonOs(platform); }

// The exact inverse: OUR word -> Node's, for a caller holding a canonical target and
// needing to ask a question Node's vocabulary owns (`is there an upstream carve for this
// OS?` -- clode-update's providerFor switches on process.platform words). DERIVED by
// inverting the two maps canonOsFromNode composes, never re-typed: a hand-written third
// table is exactly how `macos` would one day stop answering `darwin` in one direction
// only. Total, like its forward half: an OS with no rename is its own inverse.
// NOT targetToNode, which is deliberately PARTIAL (it answers only for the three OSes
// Node itself publishes a runtime for, returning null elsewhere so naude can say "Node-only,
// use quaude"). "Node ships a runtime here" and "Node spells this OS differently" are two
// different questions that merely coincide on darwin/linux/win32.
const OS_FROM_CANON = Object.fromEntries(
  [...Object.entries(OS_MAP), ...Object.entries(NODE_TO_OS)].map(([node, ours]) => [ours, node]));
function nodeOsFromCanon(os) { return OS_FROM_CANON[os] || os; }

// Canonical `<os>-<arch>` for a NODE-spelled platform + arch pair: process.platform /
// process.arch, or the two leading segments of an upstream provider-manifest platform
// string (`darwin-arm64`, `linux-x64`, `win32-x64`). The exact inverse of targetToNode.
function targetFromNode(platform, arch) {
  return `${canonOsFromNode(platform)}-${canonArch(arch)}`;
}

// Split a leg token `<os>-<arch>[-<libc>]`: os is the first segment, arch the second,
// and a trailing `musl`/`glibc` (only on 3-segment legs) is the libc variant.
function splitLeg(leg) {
  const parts = leg.split('-');
  const last = parts[parts.length - 1];
  const libc = (parts.length >= 3 && (last === 'musl' || last === 'glibc')) ? last : null;
  return { os: parts[0], arch: parts[1], libc };
}

// Canonical target name `<os>-<arch>` (libc dropped) — the manifest key + the
// successor to build-templates' cleanTargetName.
function targetName(leg) {
  const { os, arch } = splitLeg(leg);
  // A universal leg (cosmo) has no arch — its target/engine name is the OS token
  // alone (e.g. engineName -> tjs-cosmo-<pin>), not `cosmo-undefined`.
  if (!arch) return canonOs(os);
  return `${canonOs(os)}-${canonArch(arch)}`;
}

// The canonical tag shared by the published asset filename and the `--list-targets`
// tag. Floored: `<os>-<floor>-<arch>` (dashed). Bare: `<os>-<arch>`, plus a libc
// qualifier ONLY for a non-default libc (see below).
//
// WHY musl DOES NOT APPEAR (user, 2026-08-31). A qualifier in a downloadable name is
// a promise that the user must choose, so it has to distinguish something they can act
// on. `-musl` distinguished nothing and misled twice over:
//   * EVERY published Linux artifact is a musl leg (36 publishers, 8 of them Linux, all
//     musl). No glibc Linux artifact is published at all — Decision 3, restated at
//     tjs-legs.mjs:653 and :669: "glibc Linux artifacts are smoke-only". A suffix with
//     no sibling on the release page is not a choice, it is decoration.
//   * The musl legs are `static: true`, so the binary depends on no host libc. The libc
//     is BUILD PROVENANCE, not a runtime requirement. Read by someone scanning a release
//     page, though, `-musl` says "this one is for Alpine", which inverts the truth: it is
//     the one that runs anywhere.
// EVIDENCE, stated no wider than it goes: RESULTS.md carries rows of three of these
// artifacts (linux-x64-musl, linux-arm64-musl, linux-x86-musl) executing on glibc Ubuntu
// runners. The other five published Linux legs are qemu-user `smoke: 'version'` inside an
// Alpine rootfs and have NEVER run on a glibc host — the static-linking claim for those
// rests on the `file`/`ldd` check, which runs on the ENGINE before blobulating
// (.github/actions/build-leg/action.yml:840), not on the shipped artifact.
//
// A NON-DEFAULT libc KEEPS its qualifier — but do not mistake that for collision safety,
// because the Linux glibc legs come in two shapes and only one of them carries a token:
//   * `linux-x64-glibc` / `linux-arm64-glibc` — ciOnly per-push twins. splitLeg sees
//     `-glibc`, so they keep it and stay distinct from their musl twins.
//   * `linux-riscv64` / `linux-s390x` — RELEASE-tier, publish:false, glibc-dynamic
//     (tjs-legs.mjs:647, :663), whose tokens name no libc at all. Since 2026-08-31 these
//     share a TAG with their published musl twins (`linux-riscv64`, `linux-s390x`).
// That collision is real and accepted, not overlooked: it is publisher-vs-smoke-leg, and
// the two never meet in one namespace — build-leg names a non-publisher's upload
// `smoke-<asset>` and the release job downloads `pattern: clode-*`, so only the musl twin
// reaches the release page. test/runtimes/tjs/tjs-legs.test.cjs pins exactly that invariant (a tag
// collision may pair a publisher with a non-publisher, NEVER two publishers), so the day
// someone flips `publish: true` on one of those legs, it turns red instead of quietly
// overwriting a download.
function tagFor(leg, floor) {
  const { os, arch, libc } = splitLeg(leg);
  const co = canonOs(os), ca = canonArch(arch);
  // A universal leg (cosmo) is one fat binary for every OS/arch — its tag is
  // just the OS token, no arch and no compat floor.
  if (!arch) return co;
  if (floor) return `${co}-${floor}-${ca}`;
  return libc && libc !== 'musl' ? `${co}-${ca}-${libc}` : `${co}-${ca}`;
}

// Runnable-artifact filename extension by canonical OS. Windows clode builders
// are PE executables (.exe so Windows runs them on download); the Cosmopolitan
// APE is one fat .com (the convention: hello.com/redbean.com — the DOS/MZ header
// makes .com a valid Windows exe AND signals "runs everywhere"). Others: none.
function assetExt(canonicalOs) {
  return canonicalOs === 'windows' ? '.exe' : canonicalOs === 'cosmo' ? '.com' : '';
}

// Published builder asset filename.
function assetName(leg, version, floor) {
  // clode-<ver>-<tag> plus a per-OS runnable extension (windows .exe / cosmo
  // .com). Nothing FETCHES clode by asset name (self-update is notify-only), so
  // the extension is purely the downloadable filename — appended here at the one
  // source of truth so the blobulate --out, upload, and attest all agree.
  const co = canonOs(splitLeg(leg).os);
  return `clode-${version}-${tagFor(leg, floor)}${assetExt(co)}`;
}

// Engine artifact name `<engine>-<os>-<arch>-<pin>` (engine: 'tjs' | 'node'). The pin
// is `<ver>[-<sha7>]` (no `v`; source-sha only for source-built engines) — its
// producer/verifier live where the version is known (build-templates tjsPinFromPins).
function engineName(engine, leg, pin) {
  return `${engine}-${targetName(leg)}-${pin}`;
}

// Reverse the canonical vocabulary to Node's own process.platform/process.arch
// spelling, for the naude Node fetch (clode-node.cjs speaks Node's names). Accepts
// both a canonical target (macos-amd64) and a raw leg token (darwin-x64). Returns
// null for a well-formed target whose OS is not one Node ships a binary for — the
// caller turns that into "naude is Node-only; use quaude". Node publishes
// darwin/linux/win32.
// keyed by canonOs() output (macos, linux, windows), not raw process.platform
const OS_TO_NODE = { macos: 'darwin', linux: 'linux', windows: 'win32' };
// keyed by canonArch() output (amd64, arm64), not raw process.arch
const ARCH_TO_NODE = { amd64: 'x64', arm64: 'arm64' };
function targetToNode(target) {
  const { os, arch } = splitLeg(target);
  const platform = OS_TO_NODE[canonOs(os)];
  const nodeArch = ARCH_TO_NODE[canonArch(arch)];
  if (!platform || !nodeArch) return null;
  return { platform, arch: nodeArch };
}

module.exports = {
  OS_MAP, ARCH_MAP, NODE_TO_OS, canonOs, canonArch, canonOsFromNode, nodeOsFromCanon, targetFromNode,
  splitLeg, targetName, tagFor, assetName, assetExt, engineName,
  targetToNode,
};

// CLI so CI/release BASH can consume the canonical names without re-implementing the
// split (the whole point of one source of truth): `node scripts/canonical-name.cjs
// <cmd> <leg> ...`. Commands:
//   asset  <leg> <version> [floor]  -> the published builder asset filename
//   tag    <leg> [floor]            -> the --list-targets / asset tag
//   target <leg>                    -> the canonical <os>-<arch> target name
// Prints the result on stdout, nothing else. Exits non-zero with a usage line on a bad
// command so a `set -e` bash step fails loud rather than emitting a wrong name.
if (require.main === module) {
  const [cmd, leg, a, b] = process.argv.slice(2);
  const out = (s) => process.stdout.write(String(s) + '\n');
  try {
    if (cmd === 'asset') { if (!leg || !a) throw 0; out(assetName(leg, a, b || '')); }
    else if (cmd === 'tag') { if (!leg) throw 0; out(tagFor(leg, a || '')); }
    else if (cmd === 'target') { if (!leg) throw 0; out(targetName(leg)); }
    else throw 0;
  } catch {
    process.stderr.write('usage: canonical-name.cjs asset <leg> <version> [floor] | tag <leg> [floor] | target <leg>\n');
    process.exit(2);
  }
}
