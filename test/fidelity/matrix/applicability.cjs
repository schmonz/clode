'use strict';
// applicability.cjs — which cells are not-a-target, DERIVED, never hand-listed.
//
// WHY DERIVED. A not-a-target cell leaves the denominator of the 100% claim. A hand list of them is a
// lever for making the number go up; so every one must come from a fact the repo already owns:
//
//   1. THE SUBJECT CANNOT RUN THERE. naude is a Node SEA: it runs where the pinned Node
//      (deps/clode/node-pin.json) ships a binary. canonical-name's targetToNode says whether Node
//      publishes for the platform's OS/arch at all, clode-node's pinnedNodeRefusal whether the pin
//      carries that build, and for a platform id that names a macOS version (darwin-x64-10.9,
//      Mavericks) the pinned Node's own macOS floor decides. That floor is a MEASUREMENT of the pinned
//      Node binary (its LC_BUILD_VERSION minos; 13.5 for Node 24), passed in as naudeMacosMin: nothing
//      in the repo records it, and guessing it would be the hand list this file exists to prevent, so a
//      versioned macOS platform with no floor supplied THROWS rather than answer.
//      Reason: `naude does not run on <platform>`.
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
const { pinnedNodeRefusal } = require('../../../libexec/clode-node.cjs');
const { unionRows, CARVE_FAMILIES } = require('./rows/index.cjs');

// A matrix platform id -> the upstream provider platform providerFor picks from `available`.
// Node-spelled OS/arch where Node has a spelling (targetToNode), else the id's own segments: providerFor
// only matches those against upstream's darwin/linux/win32 x64/arm64 keys, and falls back by OS.
function providerOf(platformId, available, log = () => {}) {
  const { os, arch, libc } = canon.splitLeg(platformId);
  const node = canon.targetToNode(platformId) || { platform: canon.nodeOsFromCanon(os), arch };
  return providerFor(node.platform, node.arch, available, { isMusl: libc === 'musl', log });
}

// `10.9` < `13.5`, numerically by component.
function versionBelow(v, floor) {
  const a = v.split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  }
  return false;
}

function naudeRunsOn(platformId, naudeMacosMin) {
  const node = canon.targetToNode(platformId);
  if (!node || pinnedNodeRefusal(node.platform, node.arch) !== null) return false;
  // A macOS version the id names (`darwin-x64-10.9`), else none: only then does Node's floor matter.
  const macosVersion = node.platform === 'darwin'
    ? platformId.split('-').slice(2).find((s) => /^\d+(\.\d+)*$/.test(s))
    : undefined;
  if (macosVersion === undefined) return true;
  if (typeof naudeMacosMin !== 'string') {
    throw new Error(`applicability: cannot say whether naude runs on ${platformId} without naudeMacosMin `
      + '(the pinned Node\'s measured macOS floor)');
  }
  return !versionBelow(macosVersion, naudeMacosMin);
}

// carvesByPlatform: upstream provider platform -> carve text (see unionRows). generators: the carve
// families (injectable for tests). log: receives providerFor's fallback lines.
function buildNotTarget({ carvesByPlatform, naudeMacosMin, generators = CARVE_FAMILIES, log = () => {} }) {
  const { byPlatform, brokenByPlatform } = unionRows(carvesByPlatform, generators);
  const available = Object.keys(carvesByPlatform);
  const providers = new Map();
  const provider = (p) => {
    if (!providers.has(p)) providers.set(p, providerOf(p, available, log));
    return providers.get(p);
  };
  return (row, subject, platform) => {
    if (subject === 'naude' && !naudeRunsOn(platform, naudeMacosMin)) return `naude does not run on ${platform}`;
    const family = row.split(':')[0];
    if (!Object.hasOwn(generators, family)) return null;
    const prov = provider(platform);
    if (!byPlatform[prov] || brokenByPlatform[prov].has(family)) return null;
    return byPlatform[prov].has(row) ? null : `absent from the ${prov} carve`;
  };
}

module.exports = { buildNotTarget, providerOf };
