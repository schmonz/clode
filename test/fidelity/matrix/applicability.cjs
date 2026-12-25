'use strict';
// applicability.cjs — which cells are not-a-target, DERIVED, never hand-listed.
//
// WHY DERIVED. A not-a-target cell leaves the denominator of the 100% claim. A hand list of them is a
// lever for making the number go up; so every one must come from a fact the repo already owns:
//
//   1. THE SUBJECT CANNOT RUN THERE. naude is a Node SEA: it runs where the Node it embeds runs. That
//      Node is the one `clode build naude` embeds: canonical-name's targetToNode admits the platform's
//      OS/arch, clode-node's pinnedNodeRefusal says the pin carries that build, and the binary itself
//      (clode-node's nodeBinPath, where `clode fetch node --target` / ensurePinnedNode put it) says
//      what it needs from the box, read from its header by binary-requirements.cjs:
//        - a platform id naming a macOS version (darwin-x64-10.9, Mavericks): the Mach-O's minos;
//        - a platform id naming a libc (linux-x64-musl, linux-x64-glibc): the ELF's PT_INTERP loader
//          (the pinned official Node asks for glibc's /lib64/ld-linux-x86-64.so.2, absent on musl).
//      Reason: `naude does not run on <platform>`.
//      When that binary is NOT on the box, the question is UNDECIDED, not answered: the cell stays a
//      target (so with no naude result it is unmeasured), and notTarget.undecided(subject, platform)
//      says why, for the gate to print. Never not-a-target on a guess, never a throw.
//   2. THE PLATFORM'S OWN CARVE LACKS THE ROW. Upstream compiles behaviors out per platform, so a row
//      the union has (rows/index.cjs unionRows) may be absent from one platform's carve. Which carve
//      stands for a matrix platform is providerFor's answer (libexec/provider-policy.cjs), asked of
//      the carves on hand — the one policy `clode fetch claude` and the provider store use, not a
//      restatement. OSes upstream does not build (netbsd) fall back to linux-x64, LOGGED.
//      Reason: `absent from the <provider> carve`.
//      A family whose generator was BROKEN on that carve claims nothing absent: unreadable is unknown.
//      Rows of a non-carve family (recipe:) are never absent from a carve.
const canon = require('../../../scripts/canonical-name.cjs');
const { providerFor } = require('../../../libexec/provider-policy.cjs');
const fs = require('node:fs');
const { pinnedNodeRefusal, nodeBinPath } = require('../../../libexec/clode-node.cjs');
const { compareVersions } = require('../../../libexec/version-compare.cjs');
const { macosMinOfFile, elfInterpreterOfFile } = require('./binary-requirements.cjs');
const { unionRows, CARVE_FAMILIES } = require('./rows/index.cjs');

// A matrix platform id -> the upstream provider platform providerFor picks from `available`.
// Node-spelled OS/arch where Node has a spelling (targetToNode), else the id's own segments: providerFor
// only matches those against upstream's darwin/linux/win32 x64/arm64 keys, and falls back by OS.
function providerOf(platformId, available, log = () => {}) {
  const { os, arch, libc } = canon.splitLeg(platformId);
  const node = canon.targetToNode(platformId) || { platform: canon.nodeOsFromCanon(os), arch };
  return providerFor(node.platform, node.arch, available, { isMusl: libc === 'musl', log });
}

// Node's process.arch -> the Mach-O slice's cpu name binary-requirements reports.
const MACHO_CPU = { x64: 'x86_64', arm64: 'arm64' };

// The naude engine for a Node platform/arch, where clode keeps it, or null when it is not on this box.
const pinnedEngine = (env) => (platform, arch) => {
  const p = nodeBinPath(env, platform, arch);
  return fs.existsSync(p) ? p : null;
};

// { runs: true } | { runs: false } | { undecided: reason }.
function naudeOn(platformId, engineFor) {
  const node = canon.targetToNode(platformId);
  if (!node || pinnedNodeRefusal(node.platform, node.arch) !== null) return { runs: false };
  const { libc } = canon.splitLeg(platformId);
  // A macOS version the id names (`darwin-x64-10.9`), else none.
  const macosVersion = node.platform === 'darwin'
    ? platformId.split('-').slice(2).find((s) => /^\d+(\.\d+)*$/.test(s))
    : undefined;
  if (macosVersion === undefined && libc === null) return { runs: true };
  const engine = engineFor(node.platform, node.arch);
  const which = `naude's engine (the pinned Node ${node.platform}-${node.arch})`;
  if (engine === null) return { undecided: `${which} is not on this box: \`clode fetch node --target ${canon.targetFromNode(node.platform, node.arch)}\` to judge ${platformId}` };
  if (macosVersion !== undefined) {
    const slice = (macosMinOfFile(engine) || []).find((s) => s.cpu === MACHO_CPU[node.arch]);
    if (!slice || slice.minos === null) return { undecided: `${which} at ${engine} carries no readable macOS floor` };
    return { runs: compareVersions(macosVersion, slice.minos) >= 0 };
  }
  const interp = elfInterpreterOfFile(engine);
  if (interp === undefined) return { undecided: `${which} at ${engine} is not an ELF` };
  if (interp === null) return { runs: true }; // static: no loader to need
  return { runs: /ld-musl/.test(interp) === (libc === 'musl') };
}

// carvesByPlatform: upstream provider platform -> carve text (see unionRows). generators: the carve
// families; engineFor(platform, arch) -> path|null: naude's engine (both injectable for tests; the
// defaults are the real ones, in `env`'s clode store). log: receives providerFor's fallback lines.
function buildNotTarget({ carvesByPlatform, generators = CARVE_FAMILIES, env = process.env,
  engineFor = pinnedEngine(env), log = () => {} }) {
  const { byPlatform, brokenByPlatform } = unionRows(carvesByPlatform, generators);
  const available = Object.keys(carvesByPlatform);
  const providers = new Map();
  const provider = (p) => {
    if (!providers.has(p)) providers.set(p, providerOf(p, available, log));
    return providers.get(p);
  };
  const naude = new Map();
  const naudeVerdict = (p) => {
    if (!naude.has(p)) naude.set(p, naudeOn(p, engineFor));
    return naude.get(p);
  };
  const notTarget = (row, subject, platform) => {
    if (subject === 'naude' && naudeVerdict(platform).runs === false) return `naude does not run on ${platform}`;
    const family = row.split(':')[0];
    if (!Object.hasOwn(generators, family)) return null;
    const prov = provider(platform);
    if (!byPlatform[prov] || brokenByPlatform[prov].has(family)) return null;
    return byPlatform[prov].has(row) ? null : `absent from the ${prov} carve`;
  };
  // Why a subject's cells on a platform are neither judged runnable nor not-a-target, or null.
  notTarget.undecided = (subject, platform) => (subject === 'naude' ? naudeVerdict(platform).undecided || null : null);
  return notTarget;
}

module.exports = { buildNotTarget, providerOf };
