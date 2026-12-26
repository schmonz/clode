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
//      what it needs from the box, read from its header by scripts/lib/binary-requirements.cjs:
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
//      restatement. OSes upstream does not build (netbsd) fall back to linux-x64, LOGGED. An OS upstream
//      DOES build (upstreamCarvesOs) whose carve is not on hand is UNDECIDED, never judged by another
//      OS's carve: `the <os> carve is not on hand`, via notTarget.undecided.
//      Reason: `absent from the <provider> carve`.
//      A family whose generator was BROKEN on that carve claims nothing absent: unreadable is unknown.
//      Rows of a non-carve family (recipe:) are never absent from a carve.
//   3. THE FAMILY'S REFERENCE IS THE SUBJECT'S OWN ENGINE. The `node` family judges the shim against Node;
//      naude runs Node itself, so there is nothing for it to differ from. One fact about (family, subject),
//      never a list of rows: it needs no carve and no binary, so notTarget.undecided is unaffected. Where
//      naude does not run at all, derivation 1's reason wins. Reason: `naude runs Node's own built-ins`.
//      quaude (a shim) and any later subject are untouched.
const canon = require('../../../scripts/canonical-name.cjs');
const { providerFor, upstreamCarvesOs } = require('../../../libexec/provider-policy.cjs');
const fs = require('node:fs');
const { pinnedNodeRefusal, nodeBinPath } = require('../../../libexec/clode-node.cjs');
const { compareVersions } = require('../../../libexec/version-compare.cjs');
const { macosMinOfFile, elfInterpreterOfFile } = require('../../../scripts/lib/binary-requirements.cjs');

// Family -> the subjects whose own engine IS that family's reference (derivation 3).
const OWN_ENGINE = { node: ['naude'] };

// A matrix platform id -> the upstream provider platform providerFor picks from `available`.
// Node-spelled OS/arch where Node has a spelling (targetToNode), else the id's own segments: providerFor
// only matches those against upstream's darwin/linux/win32 x64/arm64 keys, and falls back by OS.
// providerFor's fallbacks are LOGGED, never silent (its own rule): the default log is stderr.
const stderrLog = (m) => process.stderr.write(`${m}\n`);

const nodeSpelling = (platformId) => {
  const { os, arch } = canon.splitLeg(platformId);
  return canon.targetToNode(platformId) || { platform: canon.nodeOsFromCanon(os), arch };
};

function providerOf(platformId, available, log = stderrLog) {
  const node = nodeSpelling(platformId);
  return providerFor(node.platform, node.arch, available, { isMusl: canon.splitLeg(platformId).libc === 'musl', log });
}

// Node's process.arch -> the Mach-O slice's cpu name binary-requirements reports.
const MACHO_CPU = { x64: 'x86_64', arm64: 'arm64' };

// The naude engine for a Node platform/arch, where clode keeps it, or null when it is not on this box.
const pinnedEngine = (env) => (platform, arch) => {
  const p = nodeBinPath(env, platform, arch);
  return fs.existsSync(p) ? p : null;
};

// The upstream carve that stands for a matrix platform when every carve is on hand: the platform's own OS/arch
// (and libc) where upstream builds that OS, else providerFor's documented linux-x64 fallback. What the gate must
// have carved before it may call its rows the union (never fewer carves than the first ring stands on).
function upstreamCarveOf(platformId) {
  const node = nodeSpelling(platformId);
  if (!upstreamCarvesOs(node.platform)) return 'linux-x64';
  return `${node.platform}-${node.arch}${canon.splitLeg(platformId).libc === 'musl' ? '-musl' : ''}`;
}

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

// union: unionRows(carvesByPlatform)'s result, computed once by the caller (where its `broken` surfaces);
// its byPlatform keys are the carves on hand. engineFor(platform, arch) -> path|null: naude's engine
// (injectable for tests; the default is the real one, in `env`'s clode store). log: providerFor's
// fallback lines (stderr unless the caller collects them).
function buildNotTarget({ union, env = process.env, engineFor = pinnedEngine(env), log = stderrLog }) {
  const { byPlatform, brokenByPlatform, families } = union;
  const available = Object.keys(byPlatform);
  // { prov } | { undecided }: a carve for an OS upstream builds must be THAT OS's carve.
  const carves = new Map();
  const carveFor = (p) => {
    if (!carves.has(p)) {
      const prov = providerOf(p, available, log);
      const os = nodeSpelling(p).platform;
      carves.set(p, upstreamCarvesOs(os) && !prov.startsWith(`${os}-`)
        ? { undecided: `the ${os} carve is not on hand` }
        : { prov });
    }
    return carves.get(p);
  };
  const naude = new Map();
  const naudeVerdict = (p) => {
    if (!naude.has(p)) naude.set(p, naudeOn(p, engineFor));
    return naude.get(p);
  };
  const notTarget = (row, subject, platform) => {
    if (subject === 'naude' && naudeVerdict(platform).runs === false) return `naude does not run on ${platform}`;
    const family = row.split(':')[0];
    if ((OWN_ENGINE[family] || []).includes(subject)) return `${subject} runs Node's own built-ins`;
    if (!families.includes(family)) return null;
    const { prov } = carveFor(platform);
    if (!prov || !byPlatform[prov] || brokenByPlatform[prov].has(family)) return null;
    return byPlatform[prov].has(row) ? null : `absent from the ${prov} carve`;
  };
  // Why a subject's cells on a platform could not be judged (runnable? absent from the carve?), or null.
  notTarget.undecided = (subject, platform) => {
    const why = [subject === 'naude' && naudeVerdict(platform).undecided, carveFor(platform).undecided].filter(Boolean);
    return why.length ? why.join('; ') : null;
  };
  return notTarget;
}

module.exports = { buildNotTarget, naudeOn, pinnedEngine, providerOf, upstreamCarveOf };
