'use strict';
// forced-win32: spawn-injected: pure policy; isMusl and darwinMajor are injected, baudePin reads through a reader or the repo file
// libexec/machine-code-policy.cjs: the restated routing rule, the launcher floor, the baude pin.
const test = require('node:test');
const assert = require('node:assert');
const { defineGuard, guardTests } = require('../../guard.cjs');
const { routeMachineCode, LAUNCHER_FLOOR, checkLauncherFloor, baudePin } = require('../../../libexec/machine-code-policy.cjs');

const ALL = ['linux-x64', 'linux-x64-musl', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];

const rows = [
  ['linux', 'x64', { isMusl: false }, 'upstream', 'linux-x64'],
  ['linux', 'x64', { isMusl: true }, 'upstream', 'linux-x64-musl'],
  ['linux', 'arm64', { isMusl: false }, 'upstream', 'linux-arm64'],
  ['linux', 'arm64', { isMusl: true }, 'upstream', 'linux-arm64-musl'],
  ['darwin', 'arm64', { darwinMajor: 22 }, 'upstream', 'darwin-arm64'],
  ['darwin', 'x64', { darwinMajor: 25 }, 'upstream', 'darwin-x64'],
  ['darwin', 'x64', { darwinMajor: 21 }, 'compat', 'darwin-x64'],
  ['darwin', 'arm64', { darwinMajor: 13 }, 'compat', 'darwin-arm64'],
  ['win32', 'x64', {}, 'upstream', 'win32-x64'],
  ['win32', 'arm64', {}, 'upstream', 'win32-arm64'],
];
for (const [platform, arch, opts, route, provider] of rows) {
  test(`route: ${platform}-${arch} ${JSON.stringify(opts)} -> ${route} ${provider}`, () => {
    assert.deepStrictEqual(routeMachineCode(platform, arch, ALL, opts), { route, provider });
  });
}

for (const [platform, arch] of [['netbsd', 'amd64'], ['netbsd', 'arm64'], ['freebsd', 'x64'], ['freebsd', 'arm64'],
  ['openbsd', 'x64'], ['openbsd', 'arm64'], ['linux', 'riscv64']]) {
  test(`route: ${platform}-${arch} -> baude linux-x64-musl, logged`, () => {
    const lines = [];
    assert.deepStrictEqual(routeMachineCode(platform, arch, ALL, { log: (l) => lines.push(l) }),
      { route: 'baude', provider: 'linux-x64-musl' });
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /baude/);
    assert.ok(lines[0].includes(`${platform}-${arch}`), lines[0]);
  });
}

test('route: a baude route without linux-x64-musl available throws, naming the provider', () => {
  assert.throws(() => routeMachineCode('freebsd', 'x64', ['linux-x64', 'darwin-arm64']), /linux-x64-musl/);
});

test('launcher floor is 2.1.208; below it refuses naming it, at and above is null', () => {
  assert.strictEqual(LAUNCHER_FLOOR, '2.1.208');
  assert.match(checkLauncherFloor('2.1.207'), /2\.1\.208/);
  assert.strictEqual(checkLauncherFloor('2.1.208'), null);
  assert.strictEqual(checkLauncherFloor('2.1.353'), null);
});

test('baudePin: the claude-code line, not a comment that mentions one; absent is null', () => {
  assert.strictEqual(baudePin('/r', () => '# was: claude-code 2.1.1\nclaude-code 2.1.353\n'), '2.1.353');
  assert.strictEqual(baudePin('/r', () => { throw new Error('ENOENT'); }), null);
  assert.strictEqual(baudePin('/r', () => '# nothing\n'), null);
});

test('baudePin: this tree pins 2.1.353', () => {
  assert.strictEqual(baudePin(), '2.1.353');
});

test('route: CLODE_FORCE_ROUTE=baude sends a host upstream builds for to baude, logged; read from opts.env', () => {
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'arm64'], ['win32', 'x64']]) {
    const lines = [];
    assert.deepStrictEqual(routeMachineCode(platform, arch, ALL,
      { env: { CLODE_FORCE_ROUTE: 'baude' }, isMusl: false, darwinMajor: 25, log: (l) => lines.push(l) }),
    { route: 'baude', provider: 'linux-x64-musl' });
    assert.match(lines[0], /CLODE_FORCE_ROUTE=baude/);
  }
  assert.deepStrictEqual(routeMachineCode('linux', 'x64', ALL, { env: {}, isMusl: false }),
    { route: 'upstream', provider: 'linux-x64' });
});

test('route: CLODE_FORCE_ROUTE=baude still needs linux-x64-musl in the manifest; another value is refused', () => {
  assert.throws(() => routeMachineCode('linux', 'x64', ['linux-x64'], { env: { CLODE_FORCE_ROUTE: 'baude' } }),
    /linux-x64-musl/);
  assert.throws(() => routeMachineCode('linux', 'x64', ALL, { env: { CLODE_FORCE_ROUTE: 'compat' } }),
    /CLODE_FORCE_ROUTE=compat/);
});

// The one-shot host list stays in sync between help and man/clode.1 as more hosts pass the soak.
const HOSTS = 'Linux x64, Linux arm64, NetBSD 11 arm64, NetBSD 11 amd64 and OpenBSD 8.0 amd64';
guardTests(defineGuard({
  name: 'one-shot-claude-p-host-list-in-help-and-man',
  read() {
    const { SURFACE } = require('../../../libexec/cli-surface.cjs');
    const man = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../..', 'man', 'clode.1'), 'utf8');
    return { docs: JSON.stringify(SURFACE), man };
  },
  scan({ docs, man }) {
    const findings = [];
    if (!docs.includes(`\`claude -p\` is reliable on ${HOSTS};`)) findings.push('cli-surface CLODE_FORCE_ROUTE doc');
    if (!man.replace(/\n/g, ' ').includes(`runs are reliable on ${HOSTS} (100 of 100`)) findings.push('man/clode.1');
    return { findings, examined: 2, note: 'the CLODE_FORCE_ROUTE doc and man/clode.1' };
  },
  control() {
    const stale = 'Linux x64, Linux arm64, NetBSD 11 arm64 and NetBSD 11 amd64';
    return { docs: `\`claude -p\` is reliable on ${stale};`,
      man: `runs are reliable on ${stale} (100 of 100` };
  },
}), { test, assert });

// Plan 2e Task 5: the same for the idle-daemon host list (self-spawn through clode's wrapper), which moves on its own
// schedule: OpenBSD 8.0 amd64 joined it before its `claude -p` soak.
const DAEMON_HOSTS = 'Linux arm64, NetBSD 11 arm64, NetBSD 11 amd64 and OpenBSD 8.0 amd64';
guardTests(defineGuard({
  name: 'idle-daemon-host-list-in-help-and-man',
  read() {
    const { SURFACE } = require('../../../libexec/cli-surface.cjs');
    const man = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../..', 'man', 'clode.1'), 'utf8');
    return { docs: JSON.stringify(SURFACE), man };
  },
  scan({ docs, man }) {
    const findings = [];
    if (!docs.includes(`daemon is measured starting, idle, on ${DAEMON_HOSTS} only`)) findings.push('cli-surface CLODE_FORCE_ROUTE doc');
    if (!man.replace(/\n/g, ' ').includes(`own wrapper mode started the service on ${DAEMON_HOSTS} (with`)) findings.push('man/clode.1');
    return { findings, examined: 2, note: 'the CLODE_FORCE_ROUTE doc and man/clode.1' };
  },
  control() {
    const stale = 'Linux arm64, NetBSD 11 arm64 and NetBSD 11 amd64';
    return { docs: `daemon is measured starting, idle, on ${stale} only`,
      man: `own wrapper mode started the service on ${stale} (with` };
  },
}), { test, assert });

test('route: a Darwin major that does not read as a number is refused by name, not routed to compat', () => {
  for (const major of [NaN, undefined, 22.5]) {
    assert.throws(() => routeMachineCode('darwin', 'x64', ALL, { darwinMajor: major }),
      /clode: cannot tell which macOS this is .*darwin-x64/, String(major));
  }
  // Control: a readable one still routes.
  assert.strictEqual(routeMachineCode('darwin', 'x64', ALL, { darwinMajor: 21 }).route, 'compat');
});

test('baudePin: CRLF line endings read the same (the parser is upstream-pin.cjs\'s)', () => {
  assert.strictEqual(baudePin('/r', () => '# c\r\nclaude-code 2.1.353\r\n'), '2.1.353');
});
