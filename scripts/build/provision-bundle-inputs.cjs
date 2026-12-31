'use strict';
// The JS bundle step's two inputs, PROVISIONED: the pinned esbuild, and txiki's own bundled JS
// dependency tree, both at exactly what the pinned checkout's pnpm-lock.yaml says. When this
// returns, what is missing is for bundle-inputs-gate.cjs to refuse by name; nothing on disk is at
// another version than the lockfile's. When it cannot do that it THROWS.
//
// There is no other installer behind it (2026-12-27). A failure here used to be logged, and
// ensureEsbuild then ran `npm install esbuild@pin`, which brings txiki's dependency tree along as a
// side effect. npm reads no pnpm lockfile, so for the two weeks this script's reader was broken,
// engines were built with three packages at versions nobody had pinned, with exit 0.
//
// TWO ROUTES, ONE LOCKFILE READER. On POSIX, provision-bundle-inputs.sh fetches, verifies and
// unpacks, with no npm and no node. On Windows npm does the fetching, because the script fetches
// no Windows esbuild; it is handed the exact versions that script's `--plan` reads out of the
// lockfile, and what it leaves on disk is then compared with them, digest included.
//
// SYNCHRONOUS, AND THAT IS A DESIGN CONSTRAINT, NOT AN ACCIDENT. build-tjs.cjs calls this above its
// one async continuation, and an await here would force that boundary up past the source/regen
// exits — the move that produced the "buildHostTjsc is not defined" incident
// test/runtimes/tjs/build-tjs-continuation-scope.test.cjs exists for.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ESBUILD_PIN, BUNDLE_SOURCE_ROOT, requiredPackages, esbuildStatus } = require('./bundle-inputs-gate.cjs');

const SCRIPT = path.join(__dirname, 'provision-bundle-inputs.sh');
const ROUNDS = 8;

// A FIXED POINT, not one pass, and the gate's own header says why: "a package that is missing
// cannot be asked what it needs". On a cold tree the first round sees only the DIRECT imports;
// their own dependencies show up once they are there. So each route provisions, derives again from
// the tree that now exists, and stops when the derivation asks for what it was just given.
function provisionBundleInputs(opts) {
  // not a checkout: the gate says so, and there is nothing to derive from
  if (!fs.existsSync(path.join(opts.dir, BUNDLE_SOURCE_ROOT))) return;
  if ((opts.platform || process.platform) === 'win32') provisionWithNpm(opts);
  else provisionWithScript(opts);
}

function provisionWithScript({ dir, env = process.env, script = SCRIPT }) {
  let asked = null;
  for (let round = 1; round <= ROUNDS; round++) {
    const { needed, missing } = requiredPackages(dir);
    const absent = missing.map((m) => m.pkg);
    if (!esbuildStatus(dir, env).bin && !env.CLODE_ESBUILD) absent.unshift('esbuild');
    if (absent.length && env.CLODE_OFFLINE === '1') {
      console.log(`bundle inputs: ${absent.length} missing and CLODE_OFFLINE=1, so nothing will be `
        + 'fetched — the refusal below names them');
      return;
    }
    // Everything, not only what is missing: the script leaves the right version alone, silently and
    // without the network, and replaces a wrong one.
    const names = [...(env.CLODE_ESBUILD ? [] : ['esbuild']), ...needed.keys()];
    const key = names.slice().sort().join(' ');
    if (key === asked) return;
    asked = key;
    if (absent.length) {
      console.log(`bundle inputs: provisioning ${absent.length} missing input(s) without npm `
        + `(round ${round}): ${absent.join(', ')}`);
    }
    const r = spawnSync('/bin/sh', [script, dir, ...names], { stdio: 'inherit', env });
    // 3: every package is there and esbuild publishes no binary for this platform. One that is in
    // the checkout already is the operator's; without one the gate refuses.
    if (r.status === 3) continue;
    if (r.error || r.status !== 0) {
      throw new Error('the JS bundle inputs could not be provisioned '
        + `(${r.error ? r.error.message : r.signal || `exit ${r.status}`}); the reason is just above.\n`
        + `  ${r.status === 4 ? 'A registry could not be reached, which says nothing about the pin: run it again when it answers.\n  ' : ''}`
        + 'Nothing else installs them: `npm install` cannot read the lockfile that pins them, so it '
        + 'would put other versions into the engine.');
    }
  }
  throw new Error(`the JS bundle inputs still named new packages after ${ROUNDS} rounds of provisioning`);
}

// ---- Windows ---------------------------------------------------------------------------------
// NOT PROVEN ON WINDOWS: written on a Mac on 2026-12-27, where test/runtimes/tjs/build-tjs-cold-provision.test.cjs
// runs it with a real npm. What Windows alone can show is that Git's sh reads the lockfile there and
// that npm leaves the same layout. Either failing stops the build here, by name.

// The sh that came with Git, which a checkout needs anyway. GitHub's `shell: bash` has it on PATH;
// a plain console often has only git itself there.
function gitSh(findTool, exists = fs.existsSync) {
  const onPath = findTool('sh');
  if (onPath) return onPath;
  let d = path.dirname(findTool('git') || '');
  for (let up = 0; up < 4; up++, d = path.dirname(d)) {
    const sh = path.join(d, 'usr', 'bin', 'sh.exe');
    if (exists(sh)) return sh;
  }
  throw new Error('no `sh` on PATH and none beside git: the JS bundle inputs\' versions are read out of '
    + 'txiki\'s pnpm-lock.yaml by scripts/build/provision-bundle-inputs.sh, which needs the one Git for Windows has');
}

// What the lockfile pins for these names -> [{ pkg, version, integrity }]
function planned({ dir, names, env, sh, script = SCRIPT }) {
  const slashed = (p) => p.split(path.sep).join('/');
  // sh's own directory first: that is where its awk and cut are
  const PATH = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const r = spawnSync(sh, [slashed(script), '--plan', slashed(dir), ...names], {
    encoding: 'utf8', env: { ...env, [PATH]: `${path.dirname(sh)}${path.delimiter}${env[PATH] || ''}` },
  });
  const pins = String(r.stdout || '').split('\n').map((l) => /^plan (\S+) (\S+) (\S+) (\S+)\s*$/.exec(l)).filter(Boolean)
    .map(([, pkg, version, url, integrity]) => ({ pkg, version, url, integrity }));
  if (r.error || r.status !== 0 || pins.map((p) => p.pkg).join() !== names.join()) {
    throw new Error(`the versions of the JS bundle inputs could not be read out of ${dir}'s lockfile with ${sh} `
      + `(${r.error ? r.error.message : r.signal || `exit ${r.status}`}):\n${r.stdout || ''}${r.stderr || ''}`);
  }
  return pins;
}

// Which of the pins node_modules does not hold -> [{ pkg, version, found }]. The digest is the one npm
// recorded for what it unpacked (it checks the download against it), so this is the lockfile's own
// digest checked at one remove. Neither a version nor a digest at the top says anything about a copy
// nested under a parent, which is the one esbuild would bundle.
function notAsPinned(dir, pins) {
  const nm = path.join(dir, 'node_modules');
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const recorded = (read(path.join(nm, '.package-lock.json')) || {}).packages || {};
  const out = [];
  for (const { pkg, version, integrity } of pins) {
    const manifest = read(path.join(nm, pkg, 'package.json'));
    const npmHas = recorded[`node_modules/${pkg}`] || {};
    let found = null;
    if (!manifest) found = 'nothing';
    else if (manifest.version !== version) found = `version ${manifest.version}`;
    else if (npmHas.integrity !== integrity) found = `${version} with digest ${npmHas.integrity || 'unrecorded'}, not ${integrity}`;
    else if (fs.existsSync(path.join(nm, pkg, 'node_modules'))) found = `${version} with packages of its own nested in it`;
    if (found) out.push({ pkg, version, found });
  }
  return out;
}

const NPM_OUTAGE = /\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|E5\d\d)\b/;
// npm's stderr -> how to say it: a registry out of reach is no fault of the versions asked for
const npmFailure = (stderr) => (NPM_OUTAGE.test(stderr)
  ? 'REGISTRY OUTAGE, or no network here: npm could not reach a package registry, which says nothing about the pins'
  : 'npm could not install the versions the lockfile pins');

// npm: (args, { cwd }) => runs npm, and throws, with its stderr as `.stderr`, when it fails.
function provisionWithNpm({ dir, env = process.env, npm, findTool, sh, platform = process.platform, arch = process.arch }) {
  const shell = sh || gitSh(findTool);
  const say = (list) => list.map((b) => `  ${b.pkg}: pinned at ${b.version}, found ${b.found}`).join('\n');
  let asked = null;
  for (let round = 1; round <= ROUNDS; round++) {
    // the platform package by its own name: the script's `esbuild` means the one for the uname it sees
    const names = [...(env.CLODE_ESBUILD ? [] : [`@esbuild/${platform}-${arch}`]), ...requiredPackages(dir).needed.keys()];
    const pins = planned({ dir, names, env, sh: shell });
    const wrong = notAsPinned(dir, pins);
    if (!env.CLODE_ESBUILD && !esbuildStatus(dir, env).bin) wrong.push({ pkg: 'esbuild', version: ESBUILD_PIN, found: 'no node_modules/.bin/esbuild' });
    if (!wrong.length) return;
    const key = names.slice().sort().join(' ');
    if (key === asked) {
      throw new Error(`npm was asked for exactly the versions txiki's lockfile pins, and left something else:\n${say(wrong)}\n`
        + '  Refusing to bundle these into the engine.');
    }
    asked = key;
    if (env.CLODE_OFFLINE === '1') {
      throw new Error(`CLODE_OFFLINE=1, and the JS bundle inputs are not what txiki's lockfile pins:\n${say(wrong)}`);
    }
    console.log(`bundle inputs: npm installs ${pins.length} at the versions the lockfile pins (round ${round}):\n${say(wrong)}`);
    // npm leaves alone what it thinks is right, which includes a package whose digest is not the lockfile's
    for (const { pkg } of wrong) fs.rmSync(path.join(dir, 'node_modules', pkg), { recursive: true, force: true });
    // all of them each time: npm removes what an earlier --no-save brought and this one does not name
    try {
      npm(['install', '--no-save', '--no-audit', '--no-fund', '--no-package-lock',
        ...(env.CLODE_ESBUILD ? [] : [ESBUILD_PIN]), ...pins.map((p) => (p.url && p.url !== '-' ? p.url : `${p.pkg}@${p.version}`))], { cwd: dir });
    } catch (e) {
      const said = String(e.stderr || '');
      throw new Error(`${npmFailure(`${said}${e.message}`)}:\n${said || e.message}`);
    }
  }
  throw new Error(`the JS bundle inputs still named new packages after ${ROUNDS} rounds of npm install`);
}

module.exports = { provisionBundleInputs, provisionWithNpm, gitSh, planned, notAsPinned, npmFailure };
