'use strict';
// Bun.ant is an INTENTIONAL, DOCUMENTED gap — this file is the decision, kept
// executable. See the long comment beside `spawnSync` in libexec/bun-shim.cjs
// for the full reasoning; the short version:
//
// Bun.ant arrived in Claude Code 2.1.243 with four syscall-backed methods
// (getPeerUid/getPeerPid on a unix socket, Linux prctl setDumpable, macOS
// memoryPressureLevel). The shim does not provide them, and MUST NOT stub them:
// upstream gates a capability on `typeof Bun.ant?.getPeerPid === "function"`,
// so any stub — throwing or not — makes upstream advertise a peer-credential
// capability we cannot honor. Absent is the faithful answer.
//
// 2.1.278 added a member whose absence is NOT survivable, CellSegmenter (the
// TUI's screen model; see test/shim/bun-shim-cell-segmenter.test.cjs), so Bun.ant now
// EXISTS. 2.1.330 added a second unsurvivable one, isVmContextGlobal: its sandbox
// builder refuses to make a node:vm context unless `Bun.ant.isVmContextGlobal(g)
// === true`, which killed every Workflow (test/shim/bun-shim-vm-context-global.test.cjs).
// It is pure-JS bookkeeping of the contexts the shim's vm made, not a stub of a
// syscall. The first test pins the membership exactly: a third member is a failure
// here, not a quiet capability change.
//
// The reason it is acceptable to leave absent is REACHABILITY, and reachability
// is a fact about OTHER code that can change without anyone thinking about
// Bun.ant. Both peer-credential call sites sit behind declared node-shim walls:
// the UDS client goes through net.connect, the daemon through net.createServer, and
// both throw first. The last test here pins that. The day either wall comes
// down, this file goes red and the decision gets re-taken — which is the point,
// because upstream's fallbacks are NOT uniformly graceful: the daemon's uid
// check fails OPEN, and the client's pid check refuses to send outright.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLoader, skipUnlessTjs, REPO } = require('../lib/node-shim-helper.cjs');
const { shimBunAntMembers } = require('../../libexec/inspect-claude-bundle.cjs');

const SHIM = path.join(REPO, 'libexec/bun-shim.cjs');

function writeProg(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-shim-ant-'));
  const f = path.join(dir, 'p.cjs');
  fs.writeFileSync(f, `require(${JSON.stringify(SHIM)});\n${body}`);
  return f;
}

// Members upstream feature-detects (typeof / === undefined) whose absence takes a reported fallback; a stub would
// switch the fallback off and claim a capability the shim lacks. Each is reviewed in
// libexec/inspect-claude-bundle.cjs KNOWN_BUN_ANT with its call site.
const MUST_STAY_ABSENT = ['setDumpable', 'memoryPressureLevel', 'waitForUrlEvent',
  'loginTty', 'posixFsAt', 'stringifyToBytes', 'stringifyToBytesFallbacks', 'ttyName', 'withThreadWorkingDirectory',
  'windowsFolderSecurity', 'windowsProcessCreationTime', 'windowsProcessList', 'windowsSandboxDeniesArg',
  'windowsFsAt', 'windowsProcessPin', 'windowsProcessUnpin'];

test('Bun.ant carries CellSegmenter, getPeerPid, getPeerUid, and isVmContextGlobal and NOTHING else', (t) => {
  if (skipUnlessTjs(t)) return;
  const f = writeProg(`
    console.log('members:' + JSON.stringify(Object.keys(Bun.ant).sort()));
    console.log('segmenter:' + typeof Bun.ant.CellSegmenter);
    // upstream, verbatim in shape:
    //   function D9(){ if(P()==="windows")return!1;
    //     return typeof Bun<"u" && typeof Bun.ant?.getPeerPid==="function" }
    console.log('probe:' + (typeof Bun < "u" && typeof Bun.ant?.getPeerPid === "function"));
    for (const k of ${JSON.stringify(MUST_STAY_ABSENT)})
      console.log(k + ':' + typeof Bun.ant[k]);
  `);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /members:\["CellSegmenter","getPeerPid","getPeerUid","isVmContextGlobal"\]/,
    'Bun.ant must hold exactly CellSegmenter, getPeerPid, getPeerUid, and isVmContextGlobal');
  assert.match(r.stdout, /segmenter:function/);
  // inspect-claude-bundle derives "what bun-shim provides" from bun-shim's SOURCE TEXT
  // (it must not require() the shim). That derivation is only trustworthy if it agrees
  // with the runtime, so a spelling its regex cannot see is red HERE, not a member that
  // silently stops counting as provided and resurfaces as a phantom gate finding.
  const runtime = JSON.parse(r.stdout.match(/members:(\[.*\])/)[1]);
  assert.deepStrictEqual(shimBunAntMembers(), runtime,
    'shimBunAntMembers() (text-derived) disagrees with Object.keys(Bun.ant) at runtime');
  assert.match(r.stdout, /probe:true/,
    'upstream\'s peer-credential capability probe should now evaluate true with real getPeerPid/getPeerUid');
  for (const k of MUST_STAY_ABSENT) {
    assert.match(r.stdout, new RegExp(`${k}:undefined`), `Bun.ant.${k} must stay absent`);
  }
});

test('net.createServer and net.connect({ path }) support real Unix-domain sockets with real peer credentials', (t) => {
  if (skipUnlessTjs(t)) return;
  if (process.platform === 'win32') { t.skip('Unix-domain peer credentials are POSIX-only'); return; }
  const sockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'uds-cred-')), 's.sock');
  const f = writeProg(`
    const net = require('net');
    const fs = require('fs');
    const sockPath = ${JSON.stringify(sockPath)};
    const bad = (() => { try { Bun.ant.getPeerUid(-1); return 'no-throw'; } catch (e) { return e.code; } })();
    const srv = net.createServer((c) => {
      const fd = c._handle && c._handle.fd;
      const uid = Bun.ant.getPeerUid(fd);
      const pid = Bun.ant.getPeerPid(fd);
      c.write(JSON.stringify({ fd: typeof fd === 'number' && fd >= 0, uid, pid }));
      c.end();
    });
    srv.listen(sockPath, () => {
      const addr = srv.address();
      const cli = net.connect({ path: sockPath });
      let data = '';
      cli.on('data', (d) => { data += d.toString(); });
      cli.on('end', () => {
        const cfd = cli._handle && cli._handle.fd;
        const cUid = Bun.ant.getPeerUid(cfd);
        const cPid = Bun.ant.getPeerPid(cfd);
        srv.close(() => {
          console.log(JSON.stringify({
            bad,
            addr,
            existsAfterClose: fs.existsSync(sockPath),
            srv: JSON.parse(data),
            cli: { fd: typeof cfd === 'number' && cfd >= 0, uid: cUid, pid: cPid },
            myUid: process.getuid(),
            myPid: process.pid,
          }));
        });
      });
    });
  `);
  const r = runLoader(f);
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.strictEqual(got.bad, 'EBADF');
  assert.strictEqual(got.addr, sockPath);
  assert.strictEqual(got.existsAfterClose, false);
  assert.strictEqual(got.srv.fd, true);
  assert.strictEqual(got.srv.uid, got.myUid);
  assert.strictEqual(got.srv.pid, got.myPid);
  assert.strictEqual(got.cli.fd, true);
  assert.strictEqual(got.cli.uid, got.myUid);
  assert.strictEqual(got.cli.pid, got.myPid);
});
