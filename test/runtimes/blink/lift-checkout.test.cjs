'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { fixtureArgs, LOADER_NAME } = require('../../lib/baude-fixtures.cjs');
const { sha256Of } = require('../../../libexec/clode-net.cjs');
const { clodeDataDir } = require('../../../libexec/clode-paths.cjs');
const { config, finish, choose, prepareBatches } = require('../../../tools/lift/switch.cjs');

test('checkout baude runs generated blocks for the selected packaged input', async t => {
  const { LIFT_CHECKOUT_BUILD, BLINK_BUILT } = process.env;
  if (!LIFT_CHECKOUT_BUILD || !BLINK_BUILT || process.platform !== 'linux' || process.arch !== 'x64')
    return t.skip('set LIFT_CHECKOUT_BUILD and BLINK_BUILT on Linux x64');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'checkout-lift-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'blink.log');
  const env = { HOME: root, PATH: process.env.PATH, TMPDIR: root, CLODE_FORCE_ROUTE: 'baude',
    CLODE_LIFT_WORK: path.join(root, 'work'), CLODE_LIFT_BUILD: path.resolve(LIFT_CHECKOUT_BUILD),
    CLODE_LIFT_STAGE: root, BLINK_LOG_FILENAME: log, BLINK_LIFT_TRACE: '1' };
  const data = clodeDataDir(env);
  const version = '2.1.353';
  const guest = path.join(data, 'baude-inputs', version);
  fs.mkdirSync(path.dirname(guest), { recursive: true });
  fs.symlinkSync(path.resolve(BLINK_BUILT), path.join(data, 'blink'));
  const loader = path.resolve(BLINK_BUILT, 'musl/lib', LOADER_NAME);
  const marker = path.join(root, 'marker.S');
  fs.writeFileSync(marker, '.section .bun_aot,"a"\n.byte 0\n.section .note.GNU-stack,"",@progbits\n');
  // Distinct, cold functions force a second batch even with identical
  // immediate values sharing cache entries. Each MOV is three bytes.
  const count = 65;
  let text = '.text\n.globl L_cold\nL_cold:\n';
  for (let n = 0; n < count; ++n) {
    for (let bit = 0; bit < 7; ++bit) text += (n & (1 << bit)) ? 'mov %rdi,%rax\n' : 'mov %rsi,%rax\n';
    text += 'ret\n';
  }
  fs.appendFileSync(marker, text);
  execFileSync('cc', [marker, ...fixtureArgs('liftpartial-musl', guest, loader)]);
  const nm = execFileSync('nm', [guest], { encoding: 'utf8' });
  const start = parseInt(nm.split('\n').find(l => l.endsWith(' L_partial')), 16);
  const end = parseInt(nm.split('\n').find(l => l.endsWith(' L_partial_second')), 16);
  assert.equal(end - start, 3);
  function launch(translated, disabled = false, expected = '42\n') {
    run(process.execPath, ['scripts/stage0.mjs', 'run'], translated, disabled, expected);
    if (process.env.LIFT_PRIVATE_CLODE && !env.CLODE_LIFT_BACKGROUND)
      run(process.env.LIFT_PRIVATE_CLODE, ['run'], translated, disabled, expected);
  }
  function launchEnv(command) {
    const vars = { ...env };
    if (command === process.env.LIFT_PRIVATE_CLODE && process.env.LIFT_ADJACENT === '1' &&
        vars.CLODE_LIFT_BUILD === path.resolve(LIFT_CHECKOUT_BUILD)) delete vars.CLODE_LIFT_BUILD;
    return vars;
  }
  function run(command, args, translated, disabled, expected) {
    fs.rmSync(log, { force: true });
    const r = spawnSync(command, args, {
      env: { ...launchEnv(command), CLODE_LIFT: disabled ? '0' : '1' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, expected);
    const lines = fs.readFileSync(log, 'utf8');
    assert.deepEqual(lines.match(/lift-trace: .*/g) || [],
      translated ? ['lift-trace: ' + start.toString(16) + ' ' + end.toString(16)] : [], lines);
  }
  launch(false);
  const hash = sha256Of(guest);
  const cold = parseInt(nm.split('\n').find(l => l.endsWith(' L_cold')), 16);
  const rows = Array.from({ length: count }, (_, n) => [cold + n * 22, cold + n * 22 + 21, 1]);
  rows.push([start, end, 3]);
  rows.sort((a, b) => a[0] - b[0]);
  fs.writeFileSync(path.join(root, version + '-' + hash + '.map'),
    hash + '\nfunctions-v1\n' + rows.map(row => row.join(' ')).join('\n') + '\n');
  const v = { version, path: guest };
  const opts = config(env);
  const early = finish(v, opts, undefined, true);
  execFileSync(path.join(opts.build, 'lift-tool'), [guest, path.join(root, version + '-' + hash + '.map'),
    'linux-x64', early.BLINK_LIFT, '--verify-prefix', '64']);
  assert.equal(choose([v], opts).partial, true);
  launch(true);
  prepareBatches(v, opts);
  assert.ok(!choose([v], opts).partial);
  launch(true);
  launch(false, true);
  const replacement = fs.readFileSync(guest);
  const pos = replacement.indexOf('42\n1042\n');
  assert.ok(pos >= 0 && pos === replacement.lastIndexOf('42\n1042\n'));
  replacement.write('43\n', pos);
  fs.writeFileSync(guest, replacement);
  launch(false, false, '43\n');

  // Restore the verified version and add a different installed release.
  const next = { version: '2.1.354', path: path.join(path.dirname(guest), '2.1.354') };
  fs.writeFileSync(next.path, replacement, { mode: 0o700 });
  replacement.write('42\n', pos);
  fs.writeFileSync(guest, replacement);
  assert.equal(sha256Of(guest), hash);
  const mirror = path.join(root, 'mirror');
  const nextHash = sha256Of(next.path);
  const map = path.join(root, next.version + '-' + nextHash + '.map');
  fs.writeFileSync(map, nextHash + '\nfunctions-v1\n' + [start, end, 3].join(' ') + '\n');
  require('../../../tools/lift/deliver.cjs').mirror(map, mirror);
  fs.unlinkSync(map);
  if (process.env.LIFT_PRIVATE_CLODE) {
    const rel = path.join(root, 'releases');
    const dest = path.join(rel, next.version);
    const provider = 'linux-x64-musl';
    fs.mkdirSync(path.join(dest, provider), { recursive: true });
    fs.renameSync(next.path, path.join(dest, provider, 'claude'));
    fs.writeFileSync(path.join(rel, 'latest'), next.version);
    fs.writeFileSync(path.join(dest, 'manifest.json'),
      JSON.stringify({ platforms: { [provider]: { checksum: nextHash } } }));
    const update = source => spawnSync(process.env.LIFT_PRIVATE_CLODE, ['update'], {
      env: { ...launchEnv(process.env.LIFT_PRIVATE_CLODE), CLODE_RELEASES_URL: 'file://' + rel, CLODE_LIFT_MAPS: source },
      encoding: 'utf8', timeout: 30000,
    });
    const blocked = update('');
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /no tested map/);
    assert.ok(!fs.existsSync(next.path));
    const allowed = update(require('node:url').pathToFileURL(mirror).href);
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(sha256Of(next.path), nextHash);
    assert.equal(sha256Of(map), sha256Of(path.join(mirror, path.basename(map))));
    fs.unlinkSync(map);
  }
  env.CLODE_LIFT_BACKGROUND = '1';
  env.CLODE_LIFT_MAPS = require('node:url').pathToFileURL(mirror).href;
  const pending = () => fs.readdirSync(opts.work).some(name => name.endsWith('.pending'));
  if (process.env.LIFT_PRIVATE_CLODE) {
    const scheduler = path.join(root, 'wait for parent');
    fs.writeFileSync(scheduler, `#!/bin/sh
set -eu
while test "$1" != --; do shift; done
shift
touch "$HOME/scheduler-ready"
for i in $(seq 1 15); do
  if test -f "$HOME/go"; then exec "$@"; fi
  sleep 1
done
exit 75
`, { mode: 0o700 });
    env.CLODE_LIFT_SCHEDULER = scheduler;
    run(process.env.LIFT_PRIVATE_CLODE, ['run'], true, false, '42\n');
    const ready = path.join(root, 'scheduler-ready');
    const until = Date.now() + 10000;
    while (!fs.existsSync(ready) && pending() && Date.now() < until)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(ready), 'scheduler did not start');
    assert.ok(pending(), 'expected native background job waiting for parent');
    assert.ok(!fs.existsSync(map));
    fs.writeFileSync(path.join(root, 'go'), '');
    delete env.CLODE_LIFT_SCHEDULER;
  } else {
    launch(true);
  }
  const deadline = Date.now() + 60000;
  while (pending() && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
  assert.ok(!pending(), 'background job still pending');
  assert.equal(sha256Of(next.path), nextHash);
  const logs = fs.readdirSync(opts.work).filter(name => name.endsWith('.log'));
  assert.equal(logs.length, 1);
  const readLog = () => fs.readFileSync(path.join(opts.work, logs[0]), 'utf8');
  const before = readLog();
  assert.equal(choose([next, v], opts)?.selected, next, before);
  assert.match(before, /pending=0/);
  if (process.env.LIFT_PRIVATE_CLODE)
    run(process.env.LIFT_PRIVATE_CLODE, ['run'], true, false, '43\n');
  launch(true, false, '43\n');
  assert.equal(readLog(), before);
  assert.ok(!pending());

  const exported = path.join(root, 'transfer.so');
  const result = spawnSync(process.execPath, ['scripts/stage0.mjs', 'lift', '--for', opts.target,
    '--guest', next.path, '--map', map, '--build', opts.build, '--work', opts.work, '--out', exported],
    { env, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  const token = result.stderr.match(/^transfer-sha256=([a-f0-9]{64})$/m);
  assert.ok(token, result.stderr);
  if (process.env.LIFT_PRIVATE_CLODE) {
    const defaults = launchEnv(process.env.LIFT_PRIVATE_CLODE);
    const lift = (args, overrides) => spawnSync(process.env.LIFT_PRIVATE_CLODE, ['lift', ...args],
      { env: { ...defaults, ...overrides }, timeout: 30000, encoding: 'utf8' });
    const cached = lift([]);
    assert.equal(cached.status, 0, cached.stderr);
    assert.equal(cached.stdout.trim(), choose([next], opts).env.BLINK_LIFT);
    assert.ok(cached.stderr.includes(token[0]));
    const cross = lift(['--for', 'netbsd-arm64']);
    assert.equal(cross.status, 0, cross.stderr);
    assert.equal(cross.stdout.trim(), choose([next], { ...opts, target: 'netbsd-arm64' }).env.BLINK_LIFT);
    assert.equal(fs.readFileSync(cross.stdout.trim()).readUInt16LE(18), 183);
    const { transferDigest } = require('../../../tools/lift/local.cjs');
    const prefix = path.basename(path.dirname(cross.stdout.trim()));
    const crossToken = transferDigest(prefix, cross.stdout.trim());
    assert.ok(cross.stderr.split('\n').includes('transfer-sha256=' + crossToken));
    assert.ok(!cross.stderr.includes(token[0]));
    const receipt = path.join(path.dirname(cached.stdout.trim()), 'receipt');
    const validReceipt = fs.readFileSync(receipt);
    fs.writeFileSync(receipt, 'damaged');
    try {
      const broken = lift([]);
      assert.equal(broken.status, 1);
      assert.equal(broken.stdout, '');
      assert.match(broken.stderr, /invalid translation receipt/);
      assert.doesNotMatch(broken.stderr, /transfer-sha256/);
    } finally { fs.writeFileSync(receipt, validReceipt); }
    assert.equal(lift(['--map', map]).status, 2);
    assert.notEqual(lift([], { CLODE_LIFT: '0' }).status, 0);
    fs.renameSync(map, map + '.saved');
    try { assert.notEqual(lift([]).status, 0); }
    finally { fs.renameSync(map + '.saved', map); }
    for (const [build, extra] of [[defaults.CLODE_LIFT_BUILD, []], [opts.build, []],
      ['relative', ['--build', opts.build]]]) {
      const out = path.join(root, 'private-export.so');
      const r = spawnSync(process.env.LIFT_PRIVATE_CLODE, ['lift', '--for', opts.target,
        '--guest', next.path, '--map', map, '--work', opts.work, '--out', out, ...extra],
        { env: { ...env, CLODE_LIFT_BUILD: build }, timeout: 30000, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(sha256Of(out), sha256Of(exported));
      assert.ok(r.stderr.includes(token[0]));
      fs.unlinkSync(out);
    }
  }
  env.CLODE_LIFT_WORK = path.join(root, 'receiver');
  env.CLODE_LIFT_BUILD = path.join(root, 'manifest-only');
  fs.mkdirSync(env.CLODE_LIFT_BUILD, { mode: 0o700 });
  fs.copyFileSync(path.join(opts.build, 'translator.manifest'),
    path.join(env.CLODE_LIFT_BUILD, 'translator.manifest'));
  delete env.CLODE_LIFT_BACKGROUND;
  delete env.CLODE_LIFT_MAPS;
  launch(false, false, '43\n');
  execFileSync(process.execPath, ['tools/lift/accept.cjs', next.version, next.path, exported, token[1]],
    { env, timeout: 30000 });
  fs.unlinkSync(exported);
  launch(true, false, '43\n');
});

function startupGuest(root, version, BLINK_BUILT, visit) {
  const dir = path.join(root, version, 'linux-x64-musl');
  fs.mkdirSync(dir, {recursive: true});
  const guest = path.join(dir, 'claude');
  // A tiny musl program with a v6 image and just one cold AOT entry.
  fs.writeFileSync(path.join(root, 'guest.S'), `
    .text
    .global _start
    _start:
      ${visit ? 'call cold' : 'nop'}
      mov $1,%edi
      mov $1,%eax
      cmpq $2,(%rsp)
      jne prompt
      mov $banner,%esi
      mov $(end-banner),%edx
      syscall
      xor %edi,%edi
      jmp done
    prompt:
      mov $error,%esi
      mov $(banner-error),%edx
      syscall
    done:
      mov $60,%eax
      syscall
    .section .rodata
    error: .ascii "Not logged in\\n"
    banner: .ascii "${version} (Claude Code)\\n"
    end:
    .section .bun_aot,"a"
    image:
      .ascii "BUNAOT01"
      .org 32
      .quad 4099,4096,3,image,3
      .long 6
      .org 120
      .long 384,8
      .org 336
      .long 1,0,3
      .org 372
      .long 3,3,0,0,0
      .org 4096
    .section .cold,"ax"
    cold:
      mov %ebx,%ebx
      ret
  `);
  fs.writeFileSync(path.join(root, 'layout'), `
    ENTRY(_start)
    PHDRS {
      interp PT_INTERP FLAGS(4);
      data PT_LOAD FILEHDR PHDRS FLAGS(4);
      id PT_NOTE FLAGS(4);
      dynamic PT_DYNAMIC FLAGS(6);
      runtime PT_LOAD FLAGS(5);
      metadata PT_LOAD FLAGS(4);
      image 0x6fb00002 FLAGS(4);
      cold PT_LOAD FLAGS(5);
      writable PT_LOAD FLAGS(6);
    }
    SECTIONS {
      . = 0x400000 + SIZEOF_HEADERS;
      .interp : { *(.interp) } :data :interp
      .note.gnu.build-id : { *(.note.gnu.build-id) } :data :id
      .rodata : { *(.rodata) } :data
      .text ALIGN(4096) : { *(.text) } :runtime
      .bun_aot ALIGN(4096) : { *(.bun_aot) } :metadata :image
      .cold : { *(.cold) } :cold :image
      .dynamic ALIGN(4096) : { *(.dynamic) } :writable :dynamic
    }
  `);
  execFileSync('as', ['-o', 'guest.o', 'guest.S'], { cwd: root });
  execFileSync('ld', ['--build-id=sha1', '-T', 'layout', 'guest.o', '-o', guest,
    '--dynamic-linker', '/lib/' + LOADER_NAME, '--no-as-needed', path.resolve(BLINK_BUILT, 'musl/lib', LOADER_NAME)], { cwd: root });
  const digest = sha256Of(guest);
  fs.writeFileSync(path.join(root, version, 'manifest.json'),
    JSON.stringify({ platforms: { 'linux-x64-musl': { checksum: digest } } }));
  return { guest, digest };
}

test('private delivery validates a carried cold range across two local releases', async t => {
  const { LIFT_CHECKOUT_BUILD, BLINK_BUILT } = process.env;
  if (!BLINK_BUILT || !LIFT_CHECKOUT_BUILD || process.platform !== 'linux' || process.arch !== 'x64')
    return t.skip('requires Linux x64 translator and Blink');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'carry-lift-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { deliver } = require('../../../tools/lift/deliver.cjs');
  const mirror = path.join(root, 'mirror');
  const env = { CLODE_RELEASES_URL: require('node:url').pathToFileURL(root).href };
  const run = async version => fs.readFileSync(await deliver(BLINK_BUILT, LIFT_CHECKOUT_BUILD,
    path.join(root, 'stage'), mirror, version, env), 'utf8').trim().split('\n');
  startupGuest(root, '2.1.352', BLINK_BUILT, true);
  const prior = await run('2.1.352');
  assert.equal(prior.length, 4);
  assert.match(prior[3], / 2$/);
  startupGuest(root, '2.1.353', BLINK_BUILT, false);
  const current = await run('2.1.353');
  assert.equal(current.length, 4);
  assert.equal(current[3], prior[3].replace(/ 2$/, ' 1'));
  assert.equal(fs.readdirSync(mirror).length, 4);
});

test('private worker builds a local startup map without checkout scripts', async t => {
  const { LIFT_CHECKOUT_BUILD, BLINK_BUILT, LIFT_PRIVATE_CLODE } = process.env;
  if (!LIFT_PRIVATE_CLODE || !BLINK_BUILT || !LIFT_CHECKOUT_BUILD ||
      process.platform !== 'linux' || process.arch !== 'x64') return t.skip('requires private Linux x64 builder');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'startup-lift-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const version = '2.1.353';
  const { guest, digest } = startupGuest(root, version, BLINK_BUILT, false);
  const opts = { build: path.resolve(LIFT_CHECKOUT_BUILD), work: path.join(root, 'work'),
    stage: root, blink: path.resolve(BLINK_BUILT), target: 'linux-amd64' };
  const v = { path: guest, version };
  const { schedule } = require('../../../tools/lift/background.cjs');
  let ran = false;
  assert.ok(schedule(v, opts, (_, args) => {
    const r = spawnSync(LIFT_PRIVATE_CLODE, ['--lift-worker', args.at(-1)], {
      env: { HOME: root, PATH: process.env.PATH, TMPDIR: root, CLODE_LIFT_WORK: opts.work,
        CLODE_LIFT_BACKGROUND: '1', CLODE_RELEASES_URL: 'file://' + root },
      cwd: root, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr || String(r.error));
    ran = true;
    return { once() {}, unref() {} };
  }));
  assert.ok(ran);
  const map = fs.readFileSync(path.join(root, version + '-' + digest + '.map'), 'utf8');
  assert.match(map, new RegExp('^' + digest + '\\nfunctions-v1\\n4198400 [0-9]+ [1-9][0-9]*\\n$'));
  assert.ok(choose([v], opts)?.env.BLINK_LIFT);
});

test('installed launcher discovers a local kit, detaches translation and switches only after verification',
  { skip: process.platform === 'win32' ? 'POSIX private translator and detached shell' : false }, async t => {
    const { installed } = require('../../../tools/lift/installed.cjs');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'installed-lift-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const env = { HOME: root, PATH: process.env.PATH, TMPDIR: root };
    const kit = path.join(clodeDataDir(env), 'lift');
    const build = path.join(kit, 'translator');
    const stage = path.join(kit, 'stage');
    const work = path.join(kit, 'work');
    const entry = [require.resolve('../../../libexec/clode-main.cjs')];
    const hooks = (extra = {}) => installed({ ...env, ...extra }, entry, 'linux-amd64');
    assert.equal(hooks().chooseLift, undefined);
    fs.mkdirSync(build, { recursive: true, mode: 0o700 });
    fs.mkdirSync(stage, { mode: 0o700 });
    const v = { version: '2.1.353', path: path.join(root, 'guest') };
    fs.writeFileSync(v.path, 'guest');
    const sum = sha256Of(v.path);
    const map = path.join(stage, v.version + '-' + sum + '.map');
    const manifest = path.join(build, 'translator.manifest');
    const tool = path.join(build, 'lift-tool');
    fs.writeFileSync(manifest, 'lift-tool 2\nmemory tlb\n');
    assert.equal(hooks().chooseLift([v]), null);
    fs.writeFileSync(tool, `#!/bin/sh
set -eu
if [ "$5" = --verify ]; then
  test "$(cat "$4")" = "translated"
  echo verified > verified
  exit
fi
echo started > started
for n in 1 2 3 4 5 6 7 8 9 10; do
  if test -e proceed; then
    echo translated > "$4"
    echo "target=$3 guest=${sum} translator=${sha256Of(manifest)} workers=2" >&2
    exit
  fi
  sleep 1
done
exit 1
`, { mode: 0o700 });
    fs.rmdirSync(stage);
    assert.equal(hooks().chooseLift, undefined);
    assert.equal(typeof hooks({ CLODE_LIFT_MAPS: 'file:///mirror' }).chooseLift, 'function');
    fs.mkdirSync(stage, { mode: 0o700 });
    assert.equal(hooks({ CLODE_LIFT: '0' }).chooseLift, undefined);
    assert.equal(hooks({ CLODE_LIFT_BUILD: 'relative' }).chooseLift, undefined);
    assert.equal(hooks().chooseLift([v]), null);
    assert.ok(!fs.existsSync(work) || !fs.readdirSync(work).length);
    fs.writeFileSync(map, sum + '\nfunctions-v1\n100 101 1\n');
    assert.equal(hooks({ CLODE_LIFT_BACKGROUND: '0' }).chooseLift([v]), null);
    assert.ok(!fs.readdirSync(work).length);
    fs.chmodSync(tool, 0o777);
    assert.equal(hooks().chooseLift, undefined);
    fs.chmodSync(tool, 0o700);
    const pending = () => fs.readdirSync(work).filter(file => file.endsWith('.pending'));
    const wait = async condition => {
      for (let i = 0; i < 200 && !condition(); ++i) await new Promise(resolve => setTimeout(resolve, 50));
      assert.ok(condition(), fs.readdirSync(work).filter(f => f.endsWith('.log'))
        .map(f => fs.readFileSync(path.join(work, f), 'utf8')).join('\n'));
    };
    const missing = installed(env, [path.join(root, 'no-such-entry.cjs')], 'linux-amd64');
    assert.equal(missing.chooseLift([v]), null);
    await wait(() => pending().length === 0);
    // A failed fetch must release its marker so a subsequent launch can retry.
    fs.unlinkSync(map);
    const mirror = path.join(root, 'mirror');
    const fromMirror = () => hooks({ CLODE_LIFT_MAPS: require('node:url').pathToFileURL(mirror).href });
    assert.equal(fromMirror().chooseLift([v]), null);
    assert.equal(pending().length, 1);
    await wait(() => pending().length === 0);
    assert.ok(!fs.existsSync(path.join(work, 'started')));
    fs.writeFileSync(map, sum + '\nfunctions-v1\n100 101 1\n');
    assert.equal(hooks().chooseLift([v]), null);
    await wait(() => fs.existsSync(path.join(work, 'started')));
    assert.equal(hooks().chooseLift([v]), null);
    assert.equal(pending().length, 1);
    fs.writeFileSync(path.join(work, 'proceed'), '');
    await wait(() => pending().length === 0);
    assert.ok(fs.existsSync(path.join(work, 'verified')));
    const choice = hooks().chooseLift([v]);
    assert.equal(fs.readFileSync(choice.env.BLINK_LIFT, 'utf8'), 'translated\n');
    assert.equal(choice.env.BLINK_LIFT_ID_CACHE, undefined);
    assert.equal(choice.payloadHash, undefined);
    assert.equal(hooks({ CLODE_LIFT_WORK: work, CLODE_LIFT_STAGE: stage, CLODE_LIFT_BUILD: build,
      CLODE_LIFT_TRUST_STAT: '1' }).chooseLift([v]).env.BLINK_LIFT_ID_CACHE,
      path.join(path.dirname(choice.env.BLINK_LIFT), 'guest.id'));
    const newer = { version: '2.1.354', path: path.join(root, 'newer') };
    fs.writeFileSync(newer.path, 'new guest');
    assert.equal(hooks().chooseLift([newer, v]), null);
    fs.unlinkSync(tool);
    assert.equal(hooks().chooseLift([v]).env.BLINK_LIFT, choice.env.BLINK_LIFT);
    const dir = path.dirname(choice.env.BLINK_LIFT);
    const receipt = fs.readFileSync(path.join(dir, 'receipt'), 'utf8');
    fs.renameSync(dir, dir + '.early');
    const first = path.join(dir + '.early', 'receipt');
    fs.writeFileSync(first, receipt.replace(':', '.early:'));
    assert.equal(hooks().chooseLift([v]), null);
    fs.writeFileSync(first, receipt);
    fs.renameSync(dir + '.early', dir);
    assert.equal(fromMirror().chooseLift([newer, v]), null);
    assert.equal(pending().length, 0);
    fs.writeFileSync(choice.env.BLINK_LIFT, 'broken');
    assert.equal(hooks().chooseLift([v]), null);
  });

test('ordinary commands do not become translation workers with background settings', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lift-argv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = require.resolve('../../../libexec/clode-main.cjs');
  const env = { HOME: root, PATH: process.env.PATH, CLODE_LIFT_WORK: root, CLODE_LIFT_BACKGROUND: '1' };
  for (const mode of ['--lift-supervise', '--lift-worker']) {
    const r = spawnSync(process.execPath, [entry, mode, 'not a job'], { env, encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /unknown/);
    const launched = spawnSync(process.execPath, [entry, mode, 'not a job'],
      { env: { ...env, CLODE_FORCE_ROUTE: 'invalid', CLODE_LIFT_JOB: 'unused' },
        encoding: 'utf8', argv0: 'claude' });
    assert.equal(launched.status, 1);
    assert.match(launched.stderr, /cannot be claude|run clode from its entry|CLODE_FORCE_ROUTE/);
  }
});
