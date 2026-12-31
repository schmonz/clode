'use strict';
// Characterization: shim path/os/url answers must MATCH host node's answers
// for the same inputs, on this platform. The table runs in both worlds; a throw is an answer too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

// Direct in-process load of the shim module itself (no tjs binary needed):
// pure string logic, so it is characterized here without the loader/runLoader
// detour. Path convention matches test/shim/win-shim-guards.test.cjs's inline
// path.join(__dirname, '../..', 'libexec/node-shim/modules/<name>.cjs').
const PATH_MODULE = path.join(__dirname, '../..', 'libexec/node-shim/modules/path.cjs');

const TABLE = `
const p = require('node:path');
const u = require('node:url');
const cases = [
  () => p.join('a', 'b', '..', 'c'), () => p.join('/x//y/', 'z'), () => p.join('.'),
  () => p.normalize('/a/b/../../c/./d//'), () => p.normalize('a/../../b'),
  () => p.dirname('/a/b/c'), () => p.dirname('/a'), () => p.dirname('a'), () => p.dirname('/'),
  () => p.basename('/a/b/c.txt'), () => p.basename('/a/b/c.txt', '.txt'), () => p.basename('/'),
  () => p.extname('a/b.c.d'), () => p.extname('.hidden'), () => p.extname('noext'),
  () => p.isAbsolute('/x'), () => p.isAbsolute('x'),
  () => p.relative('/a/b/c', '/a/d'), () => p.relative('/a/b', '/a/b'),
  () => JSON.stringify(p.parse('/home/user/file.txt')),
  () => p.resolve('/base', 'sub', '../x'),
  () => u.fileURLToPath('file:///tmp/x%20y.txt'),
  () => u.pathToFileURL('/tmp/q r').href,
  () => new u.URL('https://h/p?a=1').searchParams.get('a'),
];
// each case alone, a throw recorded by its code: on Windows node's fileURLToPath('file:///tmp/...') throws
// ERR_INVALID_FILE_URL_PATH (no drive), and the whole table died there (Windows CI 48241385343)
console.log(JSON.stringify(cases.map((f) => { try { return f(); } catch (e) { return { throws: e.code || e.name }; } })));
`;

test('path/url characterization vs host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-path-'));
  const f = path.join(dir, 'table.cjs');
  fs.writeFileSync(f, TABLE);
  const nodeOut = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const tjsOut = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(tjsOut, nodeOut);
});

// Wall (Task 4): the -p bundle require()s `path/win32` and calls
// isAbsolute/join/dirname/delimiter in its Windows git-bash-detection branch.
// The win32 surface must match host node's path.win32 for Windows-style inputs.
test('path/win32 characterization vs host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-win32-'));
  const f = path.join(dir, 'win32.cjs');
  fs.writeFileSync(f, String.raw`
const w = require('path/win32');
const cases = [
  w.sep, w.delimiter,
  w.isAbsolute('C:\\a'), w.isAbsolute('\\\\srv\\s'), w.isAbsolute('a\\b'),
  w.isAbsolute('/x'), w.isAbsolute('\\x'), w.isAbsolute('C:a'), w.isAbsolute(''),
  w.join('C:\\a', '..', '..', 'bin', 'bash.exe'),
  w.join('a', 'b\\c'), w.join('C:\\x\\y', 'z'), w.join('\\\\srv\\s', 'a', 'b'),
  w.normalize('C:\\a\\.\\b\\..\\c'), w.normalize('a/b\\c'),
  w.dirname('C:\\a\\b'), w.dirname('C:\\a'), w.dirname('a\\b\\c'), w.dirname('\\\\srv\\s\\x'),
  // toNamespacedPath, which fs.symlinkSync uses on Windows: node 24+ returns a namespaced path RESOLVED
  w.toNamespacedPath('\\\\?\\C:\\a\\..\\b'), w.toNamespacedPath('C:\\a\\..\\b'), w.toNamespacedPath('C:\\'),
  w.toNamespacedPath('\\\\srv\\sh\\x'), w.toNamespacedPath('\\\\.\\pipe\\x'), w.toNamespacedPath(''),
  w.posix.toNamespacedPath('/a/../b'),
];
// each case alone, a throw recorded by its code: on Windows node's fileURLToPath('file:///tmp/...') throws
// ERR_INVALID_FILE_URL_PATH (no drive), and the whole table died there (Windows CI 48241385343)
console.log(JSON.stringify(cases.map((f) => { try { return f(); } catch (e) { return { throws: e.code || e.name }; } })));
`);
  const nodeOut = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim());
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), nodeOut);
});

// Task 3: complete the win32 surface (resolve/basename/extname/relative/parse)
// so require('path') can return win32 on Windows without crashing on a
// missing method. Loaded directly in-process (no tjs binary required).
test('path.win32.basename/extname', () => {
  const p = require(PATH_MODULE).win32;
  assert.equal(p.basename('C:\\a\\b\\file.txt'), 'file.txt');
  assert.equal(p.basename('C:\\a\\b\\file.txt', '.txt'), 'file');
  assert.equal(p.extname('C:\\a\\b\\file.txt'), '.txt');
  assert.equal(p.extname('C:\\a\\b\\file'), '');
});
test('path.win32.resolve/relative/parse', () => {
  const p = require(PATH_MODULE).win32;
  assert.equal(p.resolve('C:\\a', 'b', 'c'), 'C:\\a\\b\\c');
  assert.equal(p.resolve('C:\\a\\b', 'D:\\x'), 'D:\\x');
  assert.equal(p.relative('C:\\a\\b', 'C:\\a\\c'), '..\\c');
  const parsed = p.parse('C:\\a\\b\\file.txt');
  assert.equal(parsed.dir, 'C:\\a\\b');
  assert.equal(parsed.base, 'file.txt');
  assert.equal(parsed.ext, '.txt');
  assert.equal(parsed.name, 'file');
  assert.equal(parsed.root, 'C:\\');
});

test('os module basics under tjs', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-os-'));
  const f = path.join(dir, 'os.cjs');
  fs.writeFileSync(f, `const os = require('node:os');
console.log(JSON.stringify({ home: require('node:path').isAbsolute(os.homedir()), tmp: os.tmpdir().length > 0, plat: os.platform(), eol: os.EOL }));`);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  // host node's EOL and an absolute home by the host's rule (startsWith('/') and '\n' were POSIX's: ci 47978115857)
  assert.deepStrictEqual(out, { home: true, tmp: true, plat: process.platform, eol: os.EOL });
});

// os.userInfo() (Task 5 fix, adjacent to process.getuid): was fabricating
// {username, homedir} from tjs.env.USER and omitting uid/gid/shell entirely.
// Now backed by the same real primitive as process.getuid (tjs.system.userInfo
// — see libexec/node-shim/modules/process.cjs's unixGetuid comment for the
// "it's tjs.system.userInfo, not tjs.userInfo" correction), returning Node's
// real shape: {username, uid, gid, shell, homedir}.
test('os.userInfo() returns the real shape (uid/gid/shell present, uid matches process.getuid())', (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.platform === 'win32') { t.skip('process.getuid is POSIX-only'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-osuserinfo-'));
  const f = path.join(dir, 'osuserinfo.cjs');
  fs.writeFileSync(f, `const os = require('node:os');
const info = os.userInfo();
console.log(JSON.stringify({
  hasUsername: typeof info.username === 'string' && info.username.length > 0,
  uid: info.uid,
  hasGid: typeof info.gid === 'number',
  hasHomedir: typeof info.homedir === 'string' && info.homedir.length > 0,
  uidMatchesGetuid: info.uid === process.getuid(),
}));`);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(out, {
    hasUsername: true, uid: out.uid, hasGid: true, hasHomedir: true, uidMatchesGetuid: true,
  });
  assert.strictEqual(typeof out.uid, 'number');
});

// Wall (Task 4, -p round-trip): the bundle builds the system prompt's
// environment block with `${os.type()} ${os.release()}` — a missing os.release
// threw `TypeError: not a function` and crashed the query session before the
// Messages POST. os.release/version/hostname/networkInterfaces/endianness/machine
// must all be callable. release()/version() answered '' until they read the
// engine's uname (internal/identity.cjs); now they are host node's own strings.
test('os.release/version/hostname/networkInterfaces/endianness are callable', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-osrel-'));
  const f = path.join(dir, 'osrel.cjs');
  fs.writeFileSync(f, `const os = require('node:os');
console.log(JSON.stringify({
  release: os.release(),
  version: os.version(),
  hostnameStr: typeof os.hostname() === 'string' && os.hostname().length > 0,
  niObj: typeof os.networkInterfaces() === 'object',
  endianness: os.endianness(),
  machine: os.machine(),
  // the exact call the bundle makes ('Darwin ' + release) must not throw:
  envLine: os.type() + ' ' + os.release(),
}));`);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(out.release, require('node:os').release());
  assert.strictEqual(out.version, require('node:os').version());
  assert.strictEqual(out.hostnameStr, true);
  assert.strictEqual(out.niObj, true);
  assert.ok(out.endianness === 'LE' || out.endianness === 'BE');
  // the exact system-prompt env line the bundle builds (`os.type()+' '+release`)
  // must be a string and not throw; on darwin it is type-prefixed.
  assert.strictEqual(typeof out.envLine, 'string');
  assert.ok(out.envLine.startsWith(require('node:os').type()));
});

// Wall (Task 4): the -p boot sizes parallelism from os.cpus().length. cpus()
// must return a non-empty array of Node-shaped entries; the count must match
// host node on this machine.
test('os.cpus(): count + shape match host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-cpus-'));
  const f = path.join(dir, 'cpus.cjs');
  fs.writeFileSync(f, `const c = require('node:os').cpus();
console.log(JSON.stringify({
  count: c.length,
  keys: Object.keys(c[0]).sort(),
  timeKeys: Object.keys(c[0].times).sort(),
  modelStr: typeof c[0].model === 'string',
  parallelism: require('node:os').availableParallelism(),
}));`);
  const nodeC = require('node:os').cpus();
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(out.count, nodeC.length);
  assert.deepStrictEqual(out.keys, ['model', 'speed', 'times']);
  assert.deepStrictEqual(out.timeKeys, ['idle', 'irq', 'nice', 'sys', 'user']);
  assert.strictEqual(out.modelStr, true);
  assert.strictEqual(out.parallelism, nodeC.length);
});

// Wall (Task 4): the -p boot calls os.type() (compared against 'OS400').
test('os.type() matches host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-ostype-'));
  const f = path.join(dir, 'ostype.cjs');
  fs.writeFileSync(f, `console.log(require('node:os').type());`);
  const nodeOut = require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8' }).trim();
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), nodeOut);
});

test('os.tmpdir root-edge (TMPDIR=/) matches host node', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-tmproot-'));
  const f = path.join(dir, 'tmproot.cjs');
  fs.writeFileSync(f, `console.log(JSON.stringify(require('node:os').tmpdir()));`);
  const nodeOut = JSON.parse(require('node:child_process')
    .execFileSync(process.execPath, [f], { encoding: 'utf8', env: { ...process.env, TMPDIR: '/' } }).trim());
  const r = runLoader(f, [], { env: { TMPDIR: '/' } });
  assert.strictEqual(r.status, 0, r.stderr);
  const tjsOut = JSON.parse(r.stdout.trim());
  assert.deepStrictEqual(tjsOut, nodeOut);
});

// Arguments checked as node checks them (libexec/node-shim/modules/path.cjs `checked`): 2.1.332's differential drove
// path.dirname({decision:"allow"}) and the shim answered "not a function" where node answers ERR_INVALID_ARG_TYPE.
test('path (posix and win32): a non-string argument is node\'s ERR_INVALID_ARG_TYPE, word for word', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'path-args-'));
  try {
    const prog = path.join(dir, 'p.cjs');
    fs.writeFileSync(prog, `const cases = [['isAbsolute',[1]],['normalize',[null]],['dirname',[{decision:'allow'}]],['extname',[1]],
      ['parse',[[]]],['basename',[1]],['basename',['a',1]],['basename',['a.js',undefined]],['join',['a',1]],['resolve',['/a',1]],
      ['relative',[1,'a']],['relative',['a',1]],['toNamespacedPath',[1]],['dirname',['/a/b']]];
const out = [];
for (const k of ['posix','win32']) for (const [f,a] of cases) { const p = require('path')[k];
  try { out.push([k,f,'ok',p[f](...a)]); } catch (e) { out.push([k,f,e.code,e.message]); } }
process.stdout.write(JSON.stringify(out));`);
    const node = JSON.parse(require('node:child_process').execFileSync(process.execPath, [prog], { encoding: 'utf8' }));
    const r = runLoader(prog);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout), node);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// THE PATH RATCHET: the shim's path is node's lib/path.js, ported (libexec/node-shim/modules/path.cjs), and this holds it
// there. test/lib/shim-path-corpus.cjs drives every member, posix AND win32, over a generated corpus (the differential
// table's path strings, the inputs Windows CI 48015686641 found wrong, and the single/pair/triple combinations of
// separators, roots, drives, UNC and device names) and the shim must answer exactly what host node answers. Both
// flavours are judged on EVERY host, since host node carries path.posix and path.win32 wherever it runs. The
// approximation this replaced differed on 8,852 of these calls.
//
// cwd: resolve and relative read process.cwd() (and win32 the per-drive `=X:` env), and node's win32.resolve reads
// it differently on a Windows host than off one (internal/util's isWindows). Both sides run in ONE process here, so
// they read the same cwd and env; the shim module is loaded with process.platform set to the flavour host node's own
// path IS (path.sep), so its isWindows is node's even under test/lib/forced-win32.cjs's forcing.
function corpusDiffs(nodeOut, shimOut) {
  const calls = require('../lib/shim-path-corpus.cjs').calls();
  const diffs = [];
  const n = Math.max(nodeOut.length, shimOut.length);
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(nodeOut[i]) !== JSON.stringify(shimOut[i])) {
      diffs.push(`${JSON.stringify(calls[i] || 'shape')}: node ${JSON.stringify(nodeOut[i])} shim ${JSON.stringify(shimOut[i])}`);
    }
  }
  return diffs;
}

function loadShimPathAs(platform) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  delete require.cache[require.resolve(PATH_MODULE)];
  Object.defineProperty(process, 'platform', { ...desc, value: platform });
  try { return require(PATH_MODULE); } finally {
    Object.defineProperty(process, 'platform', desc);
    delete require.cache[require.resolve(PATH_MODULE)];
  }
}

test('path ratchet: the shim answers host node on the whole corpus, posix and win32 (in-process)', () => {
  const corpus = require('../lib/shim-path-corpus.cjs');
  const hostFlavour = path.sep === '\\' ? 'win32' : 'posix';
  const shim = loadShimPathAs(hostFlavour === 'win32' ? 'win32' : (process.platform === 'win32' ? 'linux' : process.platform));
  assert.strictEqual(shim, shim[hostFlavour], 'the default export is the host platform\'s flavour');
  const nodeOut = corpus.run(path);
  assert.ok(nodeOut.length > 40000, `the corpus is ${nodeOut.length} calls; it was generated to be over 40,000`);
  const diffs = corpusDiffs(nodeOut, corpus.run(shim));
  assert.deepStrictEqual(diffs.slice(0, 25), [], `${diffs.length} of ${nodeOut.length} calls differ from host node`);
});

test('path ratchet: the shim answers host node on the whole corpus, posix and win32 (under the engine)', (t) => {
  if (skipUnlessTjs(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shim-path-corpus-'));
  try {
    const prog = path.join(dir, 'corpus.cjs');
    const out = path.join(dir, 'out.json'); // a file, not stdout: ~2MB is past spawnSync's maxBuffer
    fs.writeFileSync(prog, `const c = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'shim-path-corpus.cjs'))});
require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(c.run(require('node:path'))));`);
    const nodeOut = require('../lib/shim-path-corpus.cjs').run(path);
    const r = runLoader(prog, [], { timeout: 120000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const diffs = corpusDiffs(nodeOut, JSON.parse(fs.readFileSync(out, 'utf8')));
    assert.deepStrictEqual(diffs.slice(0, 25), [], `${diffs.length} of ${nodeOut.length} calls differ from host node`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
