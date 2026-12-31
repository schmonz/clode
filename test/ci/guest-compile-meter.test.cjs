'use strict';
// ci/guest/compile-meter.sh: what a guest leg says while its engine compile runs. omnios-amd64's compile was silent for 26
// minutes and then cancelled (CI 51849239267, 51876838248), and nothing in the log said where it was. These run the REAL
// lines of .github/actions/build-leg/action.yml around a stub ./build.sh, under every sh this box has, and hold the meter
// to: the compile's exit status is the script's; the meter ends when the compile ends; and nothing of it keeps the step's
// stdout open, not even a diagnostic tool that hangs (cpa's ssh, like spawn here, waits for every holder).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.join(__dirname, '../..');
const ACTION = path.join(REPO, '.github/actions/build-leg/action.yml');
const METER = path.join(REPO, 'ci/guest/compile-meter.sh');
const UNIX_ONLY = { skip: process.platform === 'win32' && 'the guest script runs only in Unix guests; this harness needs /bin/sh and #!/bin/sh stubs' };

function callSite() {
  const lines = fs.readFileSync(ACTION, 'utf8').split('\n');
  const from = lines.findIndex((l) => l.trim() === '. ./ci/guest/compile-meter.sh');
  const to = lines.findIndex((l, i) => i > from && l.trim() === 'guest_compile_ended 0 || true');
  assert.ok(from > 0 && to > from, 'the metered call site moved: this extractor is blind');
  const block = lines.slice(from, to + 1).map((l) => l.trim());
  assert.ok(block.includes('./build.sh --only engine.compile --needs assume'), 'the metered block no longer runs the compile');
  return block.join('\n');
}

// A guest: a checkout with the meter and a stub ./build.sh, a build dir with an object file, and stub tools first on PATH.
function guest({ build, tools = {}, every = 1, dumps = '600', sh = '/bin/sh', limit = '', before = '' }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'compile-meter-')));
  const exe = (f, body) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); };
  exe(path.join(dir, 'build.sh'), build);
  for (const [name, body] of Object.entries(tools)) exe(path.join(dir, 'bin', name), body);
  fs.mkdirSync(path.join(dir, 'ci/guest'), { recursive: true });
  fs.copyFileSync(METER, path.join(dir, 'ci/guest/compile-meter.sh'));
  const objects = path.join(dir, 'tmp/clode-tjs-build/tjs-out-0/build');
  fs.mkdirSync(objects, { recursive: true });
  fs.writeFileSync(path.join(objects, 'old.c.o'), '');
  fs.utimesSync(path.join(objects, 'old.c.o'), 1e9, 1e9);
  fs.writeFileSync(path.join(objects, 'new.c.o'), '');
  // On stdin, as cross-platform-actions and vmactions hand a guest its script. The path is only an argument, for left().
  const script = `set -e\n${before}\n${callSite()}\necho REACHED_THE_BLOBULATE\n`;
  return { dir, script, cmd: [sh, ['-e', '-s', path.join(dir, 'guest.sh')], {
    cwd: dir, timeout: 40000,
    env: { PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: dir, TMPDIR: path.join(dir, 'tmp'), CLODE_METER_SECONDS: String(every), CLODE_METER_DUMPS: dumps, CLODE_METER_TOOL_SECONDS: limit },
  }] };
}
// Runs a guest to the end of its output (`close`: like ssh, it waits for every holder of stdout). With `until`, writes
// $HOME/seen, which that guest's compile waits for, once the log matches.
async function run(g, until = null) {
  const t0 = Date.now();
  const child = spawn(...g.cmd);
  child.stdin.on('error', () => {});   // a guest that stops early leaves the rest of its script unread
  child.stdin.end(g.script);
  let out = '';
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding('utf8');
    s.on('data', (d) => { out += d; if (until && until.test(out)) fs.writeFileSync(path.join(g.dir, 'seen'), ''); });
  }
  const code = await new Promise((resolve) => { child.on('close', resolve); });
  const t1 = Date.now();
  return { code, out, t1, ms: t1 - t0, dir: g.dir };
}
// for a stub ./build.sh: wait for a file, 25 s at most, then fail with 9
const waitFor = (name) => `n=0; while [ ! -f "$HOME/${name}" ]; do n=$((n + 1)); [ $n -lt 25 ] || exit 9; sleep 1; done`;
const HANG = 'trap "" TERM; : >"$HOME/hanging"; sleep 30';
// the meter is killed outright 5 s after the compile ends (guest_compile_ended); the rest is a loaded runner's margin
const HELD_MS = 10000;
// How long the step went on after its guest wrote $HOME/<name>. Never the whole run: before the compile the guest asks
// every tool for its version, and on a loaded runner that alone is most likely what took a step to 15.0 s (CI 51905880864,
// the first shell of the file; the other three took 3.5-4 s).
const sinceWrote = (r, name) => Math.round(r.t1 - fs.statSync(path.join(r.dir, name)).mtimeMs);
// processes still running for this guest: the meter is a subshell of the script, so its command line names it
const left = (dir) => spawnSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'args='], { encoding: 'utf8' }).stdout
  .split('\n').filter((l) => l.includes(path.join(dir, 'guest.sh')));
async function noneLeft(dir) {
  for (let i = 0; i < 30 && left(dir).length; i += 1) await new Promise((r) => { setTimeout(r, 100); });
  return left(dir);
}

const SHELLS = ['/bin/sh', '/bin/dash', '/bin/ksh', '/bin/bash', '/bin/mksh', '/opt/pkg/bin/mksh'].filter((s) => fs.existsSync(s));
// uname says SunOS, so the illumos branch runs, with stubs for its tools
const ILLUMOS = {
  uname: 'if [ "$1" = -s ]; then echo SunOS; else echo SunOS guest 5.11; fi',
  // the box's own processes, less those whose parent is 1: on a Mac that is the whole desktop
  ps: '/bin/ps "$@" | awk \'NR == 1 || $2 != 1\'',
  pkg: 'echo "pkg://omnios/developer/gcc14@14.3.0-151058.1 i--"',
  ptree: 'echo "TREE of $1"', prstat: 'echo PRSTAT', pstack: 'echo "STACK of $1"', pflags: 'echo "FLAGS of $1"', pfiles: 'echo "FILES of $1"',
};

// A ps that answers the columns it is asked for, in the order asked, for [pid, ppid, uid, args] (sh words: "$x" expands).
const PS_COLS = 'cols=; for a in "$@"; do [ "$was" != -o ] || cols="$cols $a"; was=$a; done';
const psTable = (...rows) => `${PS_COLS}; echo HEADER\n` + rows.map(([pid, ppid, uid, args = 'x']) => 'for o in $cols; do case $o in '
  + `pid) printf '%s ' ${pid} ;; ppid) printf '%s ' ${ppid} ;; uid) printf '%s ' ${uid} ;; args|command) printf '%s ' "${args}" ;; *) printf '%s ' x ;; esac; done; echo`).join('\n');
const as = (name) => `if [ "$1" = -s ]; then echo ${name}; else echo ${name} guest; fi`;
// A BSD ps: -e shows every process's environment. (Read in the ps.c of DragonFly, FreeBSD, NetBSD and OpenBSD.)
const ENV_MARKER = 'SECRET_FROM_AN_ENVIRONMENT';
const BSD_PS_E = `was=; for a in "$@"; do if [ "$was" != -o ]; then case "$a" in -*e*) echo "1 0 0 init TOKEN=${ENV_MARKER}"; exit 0 ;; esac; fi; was=$a; done`;

// One shell at a time, its cases side by side: most of each is waiting.
for (const sh of UNIX_ONLY.skip ? [] : SHELLS) test(`${sh}: the compile meter`, { concurrency: true }, async (t) => {
  const cases = [];
  const it = (name, fn) => cases.push(t.test(`${sh}: ${name}`, fn));
  it('the exit status of the compile is that of the script, and the script goes on only after a pass', async () => {
    for (const code of [0, 7, 137]) {
      const r = await run(guest({ sh, build: `echo COMPILED; exit ${code}` }));
      assert.strictEqual(r.code, code, r.out);
      assert.match(r.out, new RegExp(`guest: engine\\.compile ended \\(exit ${code}\\) after \\d+ s`));
      assert.strictEqual(r.out.includes('REACHED_THE_BLOBULATE'), code === 0);
    }
  });

  it('the meter ends with the compile, pass or fail, and holds nothing open', async () => {
    for (const code of [0, 7]) {
      // a 60 s sleep is in progress when the compile ends
      const r = await run(guest({ sh, every: 60, build: `sleep 1; : >"$HOME/compiled"; exit ${code}` }));
      assert.strictEqual(r.code, code, r.out);
      const held = sinceWrote(r, 'compiled');
      assert.ok(held < HELD_MS, `the meter held the step open for ${held} ms after the compile (the whole step: ${r.ms} ms)\n${r.out}`);
      assert.deepStrictEqual(await noneLeft(r.dir), [], 'the meter outlived the compile');
    }
  });

  // uptime and find are the once-a-minute line's own: they hung the meter itself, unlimited, until review round 1.
  for (const tool of ['pstack', 'uptime', 'find']) {
    it(`a ${tool} that hangs when the compile ends does not hold the job`, async () => {
      for (const code of [0, 5]) {
        const r = await run(guest({ sh, dumps: '1', tools: { ...ILLUMOS, [tool]: HANG },
          build: `${waitFor('hanging')}; : >"$HOME/compiled"; exit ${code}` }));
        assert.strictEqual(r.code, code, r.out);
        const held = sinceWrote(r, 'compiled');
        assert.ok(held < HELD_MS, `a hung ${tool} held the step open for ${held} ms after the compile`);
        assert.deepStrictEqual(await noneLeft(r.dir), [], 'the meter outlived the compile');
      }
    });
  }

  // The compile ends once a dump is complete, so a tool that stops the dump makes the stub fail with 9. `unkillable`: the
  // tool survives even kill -9, as one waiting in the kernel on a wedged filesystem does.
  const unkillable = 'kill() { if [ "$1" = -9 ] && [ "$2" = "$(cat "$gcm_dir/tool" 2>/dev/null)" ]; then return 0; fi; command kill "$@"; }';
  for (const [tool, before, how] of [['uptime', '', ''], ['find', '', ''], ['find', unkillable, ' and cannot be killed']]) {
    it(`the dump is printed though ${tool} hangs${how}`, async () => {
      const g = guest({ sh, before, dumps: '1', limit: '1', tools: { ...ILLUMOS, [tool]: HANG }, build: `${waitFor('seen')}; exit 5` });
      const r = await run(g, /^guest: end of the dump at/m);
      assert.strictEqual(r.code, 5, r.out);
      assert.match(r.out, /engine\.compile still running after/);
      assert.match(r.out, new RegExp(`${tool} did not finish`));
      // (what cannot be killed is left behind, with the shell waiting for it; the step ended all the same: `close`)
      if (!before) assert.deepStrictEqual(await noneLeft(g.dir), [], 'the meter outlived the compile');
    });
  }

  // cmake changed on omnios just before its compile began to stall
  it(`a cmake --version that hangs says so, and the compile still starts`, async () => {
    const r = await run(guest({ sh, limit: '1', tools: { ...ILLUMOS, cmake: HANG, node: 'echo v22.24.0' }, build: 'echo COMPILED' }));
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /cmake \(\S+\/bin\/cmake\): --version did not finish in 1 s/);
    assert.match(r.out, /node \(\S+\/bin\/node\): v22\.24\.0/);
    assert.match(r.out, /COMPILED[\s\S]*REACHED_THE_BLOBULATE/);
    const held = sinceWrote(r, 'hanging');
    assert.ok(held < 20000, `a hung cmake held the step for ${held} ms`);   // it sleeps 30 s
  });

  // A child whose parent is gone, with its arguments cut before they name the build (illumos ps, 80 characters)
  it(`an orphan of the script's user is examined though its arguments do not name the build`, async () => {
    const ps = psTable([4242, 1, process.getuid()], [4243, 1, 99999], [4244, 4242, process.getuid()]);
    const g = guest({ sh, dumps: '1', tools: { ...ILLUMOS, ps }, build: waitFor('seen') });
    const r = await run(g, /^guest: end of the dump at/m);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual([...r.out.matchAll(/STACK of (\d+)/g)].map((m) => m[1]), ['4242', '4244'], r.out);
  });

  // The log is public. Every -o is refused here, so whatever the meter falls back to is asked for too.
  it('no BSD, and no unknown system, is asked for environments', async () => {
    const leaked = [];
    await Promise.all(['DragonFly', 'FreeBSD', 'MidnightBSD', 'NetBSD', 'OpenBSD', 'Unheard-Of'].map(async (name) => {
      const ps = `echo "$*" >>"$HOME/ps-calls"\n${BSD_PS_E}\ncase " $* " in *" -o "*) echo "ps: keyword not found" >&2; exit 1 ;; esac\necho "PID COMMAND"`;
      const r = await run(guest({ sh, dumps: '1', tools: { uname: as(name), ps }, build: `${waitFor('seen')}; exit 5` }), /^guest: end of the dump at/m);
      assert.strictEqual(r.code, 5, r.out);
      const calls = fs.readFileSync(path.join(r.dir, 'ps-calls'), 'utf8').trim().split('\n');
      assert.ok(calls.length > 1, `${name}: no fallback was tried: ${calls}`);
      if (r.out.includes(ENV_MARKER)) leaked.push(name);
    }));
    assert.deepStrictEqual(leaked.sort(), [], 'environments reached the log');
  });

  // DragonFly's keyword.c has no etime, and its ps refuses the whole request for one unknown keyword
  it('DragonFly: ps is asked only for columns it has, and the compile is found', async () => {
    const ps = `case " $* " in *" etime "*) echo "ps: etime: keyword not found" >&2; exit 1 ;; esac\n${BSD_PS_E}\n${psTable([4242, 1, process.getuid(), 'cc1'])}`;
    const r = await run(guest({ sh, dumps: '1', tools: { uname: as('DragonFly'), ps, procstat: 'echo "KSTACK of $2"' }, build: waitFor('seen') }), /^guest: end of the dump at/m);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /\[processes\] exit 0\nHEADER\n4242 1 /);
    assert.match(r.out, /KSTACK of 4242/);
  });

  // Haiku's ps.c: getopt "-ihaso:", and with columns it does not know it prints blank lines and exits 0
  it('Haiku: ps -a, the one form its ps answers', async () => {
    const ps = 'if [ "$*" = -a ]; then echo "Team Id #Threads Gid Uid"; echo "cmake 4242 1 0 0"; else echo; echo; fi';
    const r = await run(guest({ sh, dumps: '1', tools: { uname: as('Haiku'), ps }, build: waitFor('seen') }), /^guest: end of the dump at/m);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /^cmake 4242 1 0 0$/m);
  });

  // pstack, pflags and pfiles stop what they look at: stopping the sshd that carries the step could stall it
  it('no stack or file tool is run on an ancestor of the script, or on an sshd', async () => {
    const me = process.getuid();
    const ps = psTable(['"$(cat "$HOME/script-pid")"', 700, me, 'sh -e'], [700, 600, me, 'bash $HOME/step.sh'], [600, 1, me, 'sshd: runner@notty'],
      [500, 1, me, '/usr/lib/ssh/sshd -D'], [501, 500, me, 'sshd-session: x $HOME/y'], [4242, 1, me, 'cc1']);
    const r = await run(guest({ sh, dumps: '1', tools: { ...ILLUMOS, ps }, build: `echo "$PPID" >"$HOME/script-pid"; ${waitFor('seen')}` }), /^guest: end of the dump at/m);
    assert.strictEqual(r.code, 0, r.out);
    for (const what of ['STACK', 'FLAGS', 'FILES']) {
      assert.deepStrictEqual([...r.out.matchAll(new RegExp(`${what} of (\\d+)`, 'g'))].map((m) => m[1]), ['4242'], r.out);
    }
  });

  // The compile ends only once the test has READ the dump, so a dump kept until the end never arrives and the stub fails.
  it(`the progress line and both dumps are in the log while the compile is still running`, async () => {
    const g = guest({ sh, dumps: '1 2', tools: ILLUMOS,
      build: 'echo $$ >"$HOME/compile-pid"; ' + waitFor('seen') });
    const { code, out } = await run(g, /^guest: end of the dump at[\s\S]*^guest: end of the dump at/m);
    assert.strictEqual(code, 0, out);
    assert.match(out, /pkg:\/\/omnios\/developer\/gcc14@14\.3\.0-151058\.1/);
    assert.ok(out.indexOf('developer/gcc14') < out.indexOf('still running'), 'the package versions come first');
    assert.match(out, /engine\.compile still running after 0m\d+s; load [^;]+; 2 object files \(\+2 since the last report\), newest: \S+\/new\.c\.o/);
    assert.match(out, /object files \(\+0 since the last report\)/);
    assert.match(out, /TREE of \d+[\s\S]*PRSTAT[\s\S]*STACK of \d+[\s\S]*FLAGS of \d+[\s\S]*FILES of \d+/);
    assert.match(out, /\[newest files in [^\]]+\] exit 0\n[^\n]*new\.c\.o/);
    // the stacks are the compile's: build.sh's own pid is among them, and ps showed it
    const pid = fs.readFileSync(path.join(g.dir, 'compile-pid'), 'utf8').trim();
    assert.match(out, new RegExp(`^ *${pid} .*\\./build\\.sh --only engine\\.compile`, 'm'));
    assert.match(out, new RegExp(`STACK of ${pid}\\n`));
  });
  await Promise.all(cases);
});

test('a guest with none of the tools still compiles, and the dump names what is missing', UNIX_ONLY, async () => {
  const r = await run(guest({ dumps: '1', tools: { uname: ILLUMOS.uname, ps: ILLUMOS.ps }, build: 'sleep 4' }));
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /\[process tree\] this guest has no ptree/);
  assert.match(r.out, /REACHED_THE_BLOBULATE/);
});

// The meter counts object files where build-tjs.cjs puts them: both spell the same three-step default.
guardTests(defineGuard({
  name: 'guest-compile-meter-build-dir',
  floor: 3,
  read: () => ({
    build: fs.readFileSync(path.join(REPO, 'scripts/build-tjs.cjs'), 'utf8'),
    meter: fs.readFileSync(METER, 'utf8'),
  }),
  scan: ({ build, meter }) => {
    const checks = [
      [/const buildRoot = process\.env\.CLODE_TJS_BUILD \|\| path\.join\(localScratchRoot\(\), 'clode-tjs-build'\);/.test(build), 'build-tjs.cjs buildRoot changed: move gcm_build with it'],
      [/return process\.env\.CLODE_TJS_LOCAL_ROOT \|\| process\.env\.TMPDIR \|\| os\.tmpdir\(\);/.test(build), 'build-tjs.cjs localScratchRoot changed: move gcm_build with it'],
      [meter.includes('gcm_build="${CLODE_TJS_BUILD:-${CLODE_TJS_LOCAL_ROOT:-${TMPDIR:-/tmp}}/clode-tjs-build}"'), 'the meter no longer looks in build-tjs.cjs\'s build root'],
    ];
    return { findings: checks.filter(([ok]) => !ok).map(([, why]) => why), examined: checks.length };
  },
  control: () => ({ build: "const buildRoot = path.join(os.tmpdir(), 'elsewhere');", meter: 'gcm_build=/tmp' }),
}));
