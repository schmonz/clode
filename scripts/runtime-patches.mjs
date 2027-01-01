// Offline maintenance only. check reads the pinned checkout at BLINK_SRC or
// CLODE_TJS_VENDOR/txiki.js. refresh --from OLD --to NEW accepts local Git
// revisions or checkout paths. OLD must match the pin. stdout names a fresh
// directory containing the proposed patch files, relative to the repo root.
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { assertHunksUnambiguous } from './build/patch-hunks.cjs';

const require = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, '..');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : os.devNull, GIT_ALLOW_PROTOCOL: '',
  GIT_AUTHOR_NAME: 'Runtime patches', GIT_AUTHOR_EMAIL: 'patches@example.invalid',
  GIT_COMMITTER_NAME: 'Runtime patches', GIT_COMMITTER_EMAIL: 'patches@example.invalid',
  GIT_EDITOR: 'false', LC_ALL: 'C',
});
// Only fresh directories created by snapshot may receive Git writes. Check
// the complete path again on every write, including after a parent patch.
const scratch = new Set();
function checkScratch(cwd) {
  if (!scratch.has(cwd) || fs.realpathSync(cwd) !== cwd || !fs.lstatSync(path.join(cwd, '.git')).isDirectory())
    throw new Error(`expected a scratch Git repository: ${cwd}`);
}
function git(cwd, ...args) {
  if (!['rev-parse', 'ls-tree'].includes(args[0])) {
    if (args[0] === 'init') {
      if (fs.realpathSync(cwd) !== cwd || fs.readdirSync(cwd).length) throw new Error(`expected empty scratch directory: ${cwd}`);
    } else checkScratch(cwd);
  }
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 32 << 20 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cwd}: git ${args[0]}: ${result.stderr || result.stdout}`);
  return result.stdout;
}
const rev = (dir, ref = 'HEAD') => git(dir, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();

function pin(file, name) {
  return parsePin(fs.readFileSync(file, 'utf8'), name, file);
}
export function parsePin(text, name, file = 'pin table') {
  const rows = text.split('\n').map(line => line.trim().split(/\s+/)).filter(row => row[0] === name);
  if (rows.length !== 1 || !/^[a-f0-9]{40}$/.test(rows[0][2])) throw new Error(`invalid ${name} pin in ${file}`);
  return rows[0][2];
}

// Object alternates let even shallow sources supply blobs without a fetch,
// a linked worktree, or a write to the vendor index. Snapshot each base with
// no parents so rebase never has to traverse missing upstream history.
function borrow(dir, source) {
  checkScratch(dir);
  const objects = git(source, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trim();
  fs.appendFileSync(path.join(dir, '.git/objects/info/alternates'), objects + '\n');
}
function snapshot(source, dest, id) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest);
  git(dest, 'init', '-q');
  scratch.add(dest);
  borrow(dest, source);
  git(dest, 'read-tree', '--reset', '-u', id);
  git(dest, 'commit', '--allow-empty', '-qm', 'upstream');
}
function checkout(runtime, ref, dest, pinned) {
  const tjs = runtime === 'tjs';
  const fromPath = ref && fs.statSync(ref, { throwIfNoEntry: false })?.isDirectory();
  const src = fromPath ? ref : tjs
    ? path.join(process.env.CLODE_TJS_VENDOR || require('./platform-tag.cjs').tjsVendorParentDir(), 'txiki.js')
    : process.env.BLINK_SRC;
  if (!src) throw new Error('set BLINK_SRC to a local Git checkout');
  const id = rev(src, fromPath || !ref ? 'HEAD' : ref);
  function verify(dir, expected) {
    const actual = rev(dir);
    if (git(dir, 'rev-parse', '--show-prefix').trim() || actual !== expected)
      throw new Error(`${dir}: expected HEAD ${expected}, found ${actual}`);
  }
  if (pinned) {
    const expected = tjs ? pin(path.join(repo, 'engine/PINS.md'), 'txiki.js')
      : pin(process.env.BLINK_PIN || path.join(repo, 'blink/PIN'), 'blink');
    verify(src, expected);
    if (id !== expected) throw new Error(`${src}: --from ${id} differs from pin ${expected}`);
  }
  snapshot(src, dest, id);
  if (!tjs) return;
  const required = ['quickjs', 'libwebsockets', 'libuv', 'mbedtls', 'mimalloc', 'wamr'];
  const modules = new Map();
  for (const line of git(src, 'ls-tree', id + ':deps').split('\n')) {
    if (!line.startsWith('160000 ')) continue;
    const match = /^160000 commit (\w+)\t([\w.-]+)$/.exec(line);
    if (!match || !required.includes(match[2])) throw new Error(`${src}: unexpected gitlink ${line}`);
    modules.set(match[2], match[1]);
  }
  for (const name of required) {
    const link = modules.get(name);
    if (!link) throw new Error(`${src}: missing deps/${name} gitlink`);
    const dir = path.join(src, 'deps', name);
    if (pinned || fromPath) verify(dir, link);
    if (pinned && name === 'quickjs' && link !== pin(path.join(repo, 'engine/PINS.md'), 'quickjs-ng'))
      throw new Error(`${dir}: gitlink differs from quickjs-ng pin`);
    // wamr has a gitlink but no clode patches or source fixups.
    if (name !== 'wamr') snapshot(dir, path.join(dest, 'deps', name), link);
  }
}

function apply(dir, file, tjs) {
  try {
    const bytes = fs.readFileSync(file);
    const mail = /^From [a-f0-9]{40,64} /.test(bytes.toString('ascii', 0, 72));
    // Blink 0063 includes a context-free replacement. No context lines are discarded.
    const flags = tjs ? [] : ['--unidiff-zero'];
    git(dir, 'apply', '--check', ...flags, file);
    if (tjs) assertHunksUnambiguous(file, dir);
    const parent = rev(dir);
    if (mail) git(dir, 'am', '--quiet', file);
    else {
      git(dir, 'apply', '--index', ...flags, file);
      git(dir, 'commit', '-qm', path.basename(file));
    }
    if (rev(dir, 'HEAD^') !== parent) throw new Error('expected one commit per file');
    return { file, bytes, mail, id: rev(dir) };
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
}

function exported(dir, id, patch) {
  if (patch.mail) return git(dir, 'format-patch', '-1', '--stdout', id);
  const offset = patch.bytes.toString('latin1').search(/^(?:diff --git |--- (?:a\/|\/dev\/null))/m);
  if (offset < 0) throw new Error(`${patch.file}: cannot identify raw diff preamble`);
  return Buffer.concat([patch.bytes.subarray(0, offset), Buffer.from(git(dir, 'diff', '--binary', id + '^', id))]);
}

function series(old, next, files, output, tjs) {
  if (!files.length) return;
  const base = rev(old);
  const patches = files.map(file => apply(old, file, tjs));
  if (!next) return;
  const target = rev(next);
  const unchanged = git(old, 'rev-parse', base + '^{tree}') === git(next, 'rev-parse', target + '^{tree}');
  let commits;
  if (!unchanged) {
    borrow(next, old);
    try {
      git(next, 'rebase', '--reapply-cherry-picks', '--empty=ask', '--onto', target, base, patches.at(-1).id);
    } catch (error) {
      const head = path.join(next, '.git/REBASE_HEAD');
      const stopped = fs.existsSync(head) && fs.readFileSync(head, 'utf8').trim();
      const failed = patches.find(p => p.id === stopped);
      throw new Error(`${failed?.file || files[0]}: conflict or dropped commit: ${error.message}`);
    }
    commits = git(next, 'rev-list', '--reverse', target + '..HEAD').trim().split('\n').filter(Boolean);
    if (commits.length !== patches.length) throw new Error(`${files[0]}: rebase dropped a commit`);
    git(next, 'checkout', '--detach', '-q', target);
  }
  for (const [i, patch] of patches.entries()) {
    const file = path.join(output, path.relative(repo, patch.file));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, unchanged ? patch.bytes : exported(next, commits[i], patch));
    apply(next, file, tjs);
    const expected = unchanged ? patch.id : commits[i];
    if (git(next, 'rev-parse', 'HEAD^{tree}') !== git(unchanged ? old : next, 'rev-parse', expected + '^{tree}'))
      throw new Error(`${file}: exported patch changed the tree`);
  }
}

// build-tjs has no importable source-only API. Reuse its trusted, local
// fixup definitions and call sequence without running provisioning or
// configure. Fail closed if the source phase boundaries move.
function sourcePhase() {
  const filename = path.join(repo, 'scripts/build-tjs.cjs');
  const source = fs.readFileSync(filename, 'utf8');
  function section(start, end) {
    const i = source.indexOf(start);
    const j = source.indexOf(end, i);
    if (i < 0 || j < 0 || source.lastIndexOf(start) !== i) throw new Error(`${filename}: review source phase at ${start}`);
    return source.slice(i, j);
  }
  const plan = section('const TXIKI_APPLY_PATCHES_CALL =', 'function applyTxikiOwnPatches(');
  const definitions = section('function fixupLwsDragonflySoPriority(', '\nlet tjsDir;');
  const bundles = section('function bytecodeBundlePairs(', '\n// THERE IS NO STALENESS');
  const calls = section('  fixupLwsDragonflySoPriority(tjsDir);', '  // cosmo patches apply LAST');
  const definitionsCount = definitions.match(/^function fixup\w+\(/gm)?.length;
  const callsCount = calls.match(/^  fixup\w+\(tjsDir/gm)?.length;
  if (!definitionsCount || definitionsCount !== callsCount || callsCount !== source.match(/^  fixup\w+\(tjsDir/gm)?.length)
    throw new Error(`${filename}: fixup sequence changed, review patch bases`);
  return compileFunction(`${plan}\n${definitions}\n${bundles}\n${calls}\nreturn txikiOwnPatchPlan(tjsDir);`,
    ['fs', 'path', 'repo', 'console', 'tjsDir'], { filename });
}

// A target revision can introduce a link at a fixup or overlay destination.
// Don't let filesystem writes follow it outside the throwaway checkout.
function scratchFiles(dir) {
  function check(file) {
    let current = dir;
    for (const part of path.relative(dir, file).split(path.sep)) {
      current = path.join(current, part);
      if (part === '..' || fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error(`unsafe scratch destination: ${file}`);
    }
  }
  return {
    readFileSync: fs.readFileSync, readdirSync: fs.readdirSync, existsSync: fs.existsSync,
    writeFileSync(file, ...args) { check(file); fs.writeFileSync(file, ...args); },
    copyFileSync(src, file) { check(file); fs.copyFileSync(src, file); },
  };
}

// The ordinary and Cosmo builds share the dependency plan but not the
// preimages. Check the ordinary variant, then return each dependency to
// its own post-fixup commit before preparing the conditional layer.
function dependencies(dir, plan, restore) {
  const targets = new Map([['lws-', 'deps/libwebsockets'], ['mbedtls-', 'deps/mbedtls']]);
  const bases = new Map();
  for (const { dir: rel, prefix, patches } of plan) {
    if (targets.get(prefix) !== rel) throw new Error(`unexpected dependency: ${rel} (${prefix})`);
    const cwd = path.join(dir, rel);
    checkScratch(cwd);
    if (!bases.has(cwd)) bases.set(cwd, rev(cwd));
    for (const name of patches) {
      const file = path.join(dir, 'patches', name);
      if (!name.startsWith(prefix) || path.basename(name) !== name ||
          fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error(`invalid dependency patch: ${file}`);
      apply(cwd, file, true);
    }
  }
  if (restore) for (const [cwd, id] of bases) git(cwd, 'checkout', '--detach', '-q', id);
}

function tjsSeries(old, next, out) {
  const { FAMILIES, orderedPatches, COSMO_PATCHES, checkedOverlay, checkedPatches } = require('../engine/patch-order.cjs');
  const patches = path.join(repo, 'engine/patches');
  const dirs = [old, next].filter(Boolean);
  function run(dir, files) {
    series(path.join(old, dir), next && path.join(next, dir), files, out, true);
  }
  for (const { prefix, dir } of FAMILIES) run(dir, orderedPatches(prefix).map(name => path.join(patches, name)));
  if (!COSMO_PATCHES.length) return;
  const cosmo = path.join(patches, 'cosmo');
  const overlay = checkedOverlay(repo);
  const fix = sourcePhase();
  const plans = dirs.map(dir => {
    const plan = fix(scratchFiles(dir), path, repo, { log() {} }, dir);
    for (const rel of ['deps/libuv', 'deps/libwebsockets', 'deps/mbedtls', '.']) {
      const cwd = path.join(dir, rel);
      git(cwd, 'add', '-A', '--', '.', ...(rel === '.' ? [':!deps'] : []));
      git(cwd, 'commit', '--allow-empty', '-qm', 'source fixups');
    }
    dependencies(dir, plan, true);
    return plan;
  });
  const targets = { 'libuv-cosmo.patch': 'deps/libuv', 'libwebsockets-cosmo.patch': 'deps/libwebsockets', 'libtjs-cosmo.patch': '.' };
  for (const name of checkedPatches(cosmo, COSMO_PATCHES)) {
    run(targets[name], [path.join(cosmo, name)]);
    if (targets[name] === 'deps/libuv') {
      for (const dir of dirs) for (const rel of overlay)
        scratchFiles(dir).copyFileSync(path.join(repo, 'engine/cosmo/libuv', rel), path.join(dir, 'deps/libuv', rel));
    }
  }
  for (const [index, dir] of dirs.entries()) dependencies(dir, plans[index], false);
}

function main(command, runtime, ...args) {
  const refresh = command === 'refresh';
  if (!['blink', 'tjs'].includes(runtime) || !(refresh ? args.length === 4 && args[0] === '--from' && args[2] === '--to'
    : command === 'check' && !args.length)) throw new Error('usage: check tjs|blink OR refresh tjs|blink --from OLD --to NEW');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-patches-')));
  const old = path.join(tmp, 'old');
  const next = refresh ? path.join(tmp, 'new') : undefined;
  let keep = false;
  try {
    checkout(runtime, args[1], old, true);
    if (refresh) checkout(runtime, args[3], next, false);
    if (runtime === 'tjs') tjsSeries(old, next, tmp);
    else {
      const dir = path.join(repo, 'blink/patches');
      const files = fs.readdirSync(dir).filter(n => n.endsWith('.patch') && !n.startsWith('.')).sort();
      if (!files.length) throw new Error(`no patches in ${dir}`);
      for (const [i, name] of files.entries()) {
        if (!name.startsWith(String(i + 1).padStart(4, '0') + '-') || !fs.lstatSync(path.join(dir, name)).isFile())
          throw new Error(`invalid Blink series at ${name}`);
      }
      series(old, next, files.map(name => path.join(dir, name)), tmp, false);
    }
    if (refresh) {
      fs.rmSync(old, { recursive: true });
      fs.rmSync(next, { recursive: true });
      console.log(tmp);
      keep = true;
    }
  } finally {
    if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && (import.meta.main ?? (import.meta.url === pathToFileURL(process.argv[1]).href))) {
  try { main(...process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
