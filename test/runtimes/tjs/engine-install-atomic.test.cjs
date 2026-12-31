'use strict';
// The engine install must not shoot the build in the head.
//
// THE DEFECT. scripts/build-tjs.cjs ends by putting the freshly built engine at
// outDir/tjs. outDir defaults to scripts/platform-tag.cjs's tjsDir(), which is the SAME
// path scripts/build/bootstrap-engine.sh's step 2 hands back as "an engine this checkout already
// built" — so `./build.sh` resolves that engine, runs the graph under it, and the graph's
// engine.compile step overwrites the binary the interpreter running it is executing from.
// The install was a copy onto the live path, and the build died three lines later in its
// exec smoke: `smoke failed: engine did not run: Command failed`, or `Killed: 9`.
// Reproduced twice by hand. It hits every caller — scripts/build/build-tjs-boot.sh in CI resolves
// the same engine the same way — which is why the fix is in build-tjs.cjs and not a dodge
// inside build.sh.
//
// WHO DIES, MEASURED (2026-12-25, macOS 27.3, Apple Silicon, 3 runs in 3). Not the running
// process: it finishes. What is SIGKILLed is the NEXT exec of that path while the old
// process still runs, although the new file is a complete, validly signed program; once the
// old process has exited, or if the file was never run, the same bytes run. Renamed into
// place, they run at once.
// This test used to say the running process dies, and passed here for a wrong reason: it
// waited 500 ms for its victim to start, and a fresh copy of node takes about 1.6 s here, so
// the rewrite hit a program still being loaded (the crash reports are in dyld, before main).
// GitHub's macOS runner started the victim within 0.35 s, so there it was really running,
// and survived (CI 51849239267): the first host where the test asked what it said it asked.
// So a victim now says when it runs, and both the old process and the new file are asked.
//
// THE FIX. Write the new engine to a temporary name IN THE DESTINATION'S OWN DIRECTORY
// (rename(2) is EXDEV across filesystems, so a $TMPDIR staging file would break whichever
// legs do not share a device with outDir), close it, then rename() it into place. POSIX
// rename unlinks the old directory entry rather than truncating the old inode, so a
// process already executing the old image keeps running from it and finishes cleanly.
//
// The two tests below are the two halves of that claim: the OS property the fix rests on,
// proved by running it against a real executing process, and the source actually using it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { stripComments } = require('../../lib/strip-comments.cjs');
const { defineGuard, guardTests } = require('../../guard.cjs');

const repo = path.join(__dirname, '../../..');

// The replacement: a different file that is a complete program, as a new engine is. On darwin that means its own valid
// signature (re-signed ad hoc); elsewhere a byte past the end changes the file and not the program.
function newProgram(dir) {
  const file = path.join(dir, `new-program${path.extname(process.execPath)}`);
  fs.copyFileSync(process.execPath, file);
  fs.chmodSync(file, 0o755);
  if (process.platform === 'darwin') {
    const r = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', file], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `could not re-sign the replacement: ${r.error || r.stderr}`);
  } else fs.appendFileSync(file, '\n');
  const bytes = fs.readFileSync(file);
  assert.ok(!bytes.equals(fs.readFileSync(process.execPath)), 'the replacement must differ from the running image');
  assert.strictEqual(execProgram(file).ran, true, 'CONTROL: the replacement runs on its own');
  return bytes;
}
function execProgram(file) {
  const r = spawnSync(file, ['-p', '"NEW RUNS"'], { encoding: 'utf8', timeout: 60000 });
  return { ran: r.status === 0 && r.stdout.trim() === 'NEW RUNS', how: r.error ? r.error.code : r.signal || `exit ${r.status}` };
}

// Replace `dest` in place, the way the tail of scripts/build-tjs.cjs used to. Written as a
// truncating rewrite rather than fs.copyFileSync because "copy the file over" is not ONE
// behavior: node on darwin clones-and-replaces, while libexec/node-shim/modules/fs.cjs
// implements copyFileSync as `writeFileSync(dst, readFileSync(src))` — and the build that
// dies is the node-free one, running under that shim.
function replaceInPlace(dest, bytes) {
  try { fs.writeFileSync(dest, bytes); fs.chmodSync(dest, 0o755); } catch (e) { return e; }
  return null;
}

// Replace `dest` the way scripts/build-tjs.cjs does now: stage beside it, then rename.
function replaceByRename(dest, bytes) {
  const staged = path.join(path.dirname(dest), `.${path.basename(dest)}.new-${process.pid}`);
  fs.writeFileSync(staged, bytes);
  fs.chmodSync(staged, 0o755);
  try { fs.renameSync(staged, dest); } catch (e) { fs.rmSync(staged, { force: true }); return e; }
  return null;
}

// Start a victim: a COPY of this node, which says it is running and finishes when told to.
// A real executing binary is the whole point — a shell script would be re-read from the
// path by the shell and would prove nothing about a paged-in image.
async function runVictim(dir, name) {
  // The extension comes from the interpreter we are copying, not from a platform branch:
  // Windows CreateProcess resolves an image by extension, so a copy of `node.exe` saved as
  // a bare `victim-inplace` is ENOENT the moment we try to run it -- which is how this
  // arrived, as `spawn ...\\victim-inplace ENOENT` on windows-latest and nowhere else.
  // `path.extname(process.execPath)` is '' on every POSIX host, so this is one spelling.
  const victim = path.join(dir, name + path.extname(process.execPath));
  fs.copyFileSync(process.execPath, victim);
  fs.chmodSync(victim, 0o755);
  const child = spawn(victim, ['-e', 'process.stdin.once("data", () => process.stdout.write("SURVIVED", () => process.exit(0))); process.stdout.write("RUNNING ");'],
    { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdin.on('error', () => { /* a dead victim: `done` says so */ });
  // A victim that never STARTED makes this test vacuous, not red for the right reason, and
  // without this handler the failure arrives as an uncaughtException with no mention of the
  // victim -- which is exactly how the missing `.exe` above read on windows-latest.
  const done = new Promise((resolve, reject) => {
    child.on('error', (e) => reject(new Error(
      `the victim copy of ${process.execPath} at ${victim} never started: ${e.code} ${e.message}`)));
    child.on('close', (code, signal) => resolve({ code, signal }));   // 'close': stdio drained (test/lib/spawn-collect.cjs)
  });
  // RUNNING, said by the victim's own code: never a guess at how long a load takes (header).
  const running = new Promise((resolve) => child.stdout.on('data', (d) => { out += d; if (out.includes('RUNNING')) resolve(true); }));
  if (await Promise.race([running, done]) !== true) throw new Error(`the victim ended before it was replaced: ${JSON.stringify(await done)} ${err}`);
  const finish = async () => { child.stdin.write('go\n'); const r = await done; return { ...r, survived: r.code === 0 && out.includes('SURVIVED') }; };
  return { victim, finish };
}

// An OS that REFUSES to replace a running image (Linux: ETXTBSY; Windows: the file is
// locked) is not a failure of this test — it is the same protection the fix provides,
// enforced a layer down. These are the codes that mean exactly that.
const LOCKED = new Set(['ETXTBSY', 'EBUSY', 'EPERM', 'EACCES']);

// Replace a running victim, exec the new file while the old process still runs, then let the old one finish.
async function replaceRunning(dir, name, replace, bytes) {
  const v = await runVictim(dir, name);
  const refused = replace(v.victim, bytes);
  const next = refused ? null : execProgram(v.victim);
  return { refused, next, old: await v.finish() };
}

// Where the damage is ASSERTED: Apple Silicon hardware, where it was measured. In a virtual machine (GitHub's macOS
// runner is one) and on every other host that allows the rewrite, what happens is stated, not assumed.
function damageMeasuredHere() {
  const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
  return appleSilicon && String(spawnSync('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present'], { encoding: 'utf8' }).stdout).trim() === '0';
}

test('replacing a RUNNING executable: a rename leaves the old process and the new file both working; in place does not', { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-install-'));
  try {
    const bytes = newProgram(dir);

    // Half 1 — the defect itself, observed end to end, and what this host proves of it.
    const a = await replaceRunning(dir, 'victim-inplace', replaceInPlace, bytes);
    const host = `${process.platform}-${process.arch} ${os.release()}`;
    if (a.refused) {
      assert.ok(LOCKED.has(a.refused.code), `unexpected refusal of the in-place rewrite: ${a.refused.code} ${a.refused.message}`);
      assert.ok(a.old.survived, `a refused rewrite must leave the running program alone: ${JSON.stringify(a.old)}`);
      t.diagnostic(`${host}: the OS refuses to rewrite a running executable in place (${a.refused.code}), so the defect cannot happen here`);
    } else {
      const damage = [a.old.survived ? null : `the running process died (${a.old.signal || a.old.code})`,
        a.next.ran ? null : `the new file does not run while the old process does (${a.next.how})`].filter(Boolean);
      const asserted = damageMeasuredHere();
      t.diagnostic(`${host}: rewriting a running executable in place ${damage.length ? `breaks it: ${damage.join('; ')}`
        : 'did no harm, so this host proves only the rename half'}. ${asserted ? 'ASSERTED here, and only on Apple Silicon outside '
          + 'a virtual machine' : 'OBSERVED, NOT ASSERTED: that is asserted only on Apple Silicon outside a virtual machine'}, `
        + 'which no CI job is');
      if (asserted) {
        assert.ok(damage.length, 'an in-place rewrite of a running executable did no harm on Apple Silicon hardware, where the '
          + 'next exec of the path was SIGKILLed every time (macOS 27.3): investigate what changed rather than relaxing this');
      }
    }

    // Half 2 — the fix, on every host. rename() either succeeds, and then the running process finishes AND the new
    // file runs, or the OS refuses it outright (Windows). What must NEVER happen is a rename that succeeds and still
    // breaks one of them — which is what a silent fall back to in-place copying, on a platform where rename is
    // refused, would produce.
    const b = await replaceRunning(dir, 'victim-rename', replaceByRename, bytes);
    assert.ok(b.old.survived, `replacing by rename did not let the running program finish: ${JSON.stringify(b.old)}`);
    if (b.refused) {
      assert.ok(LOCKED.has(b.refused.code), `unexpected refusal of the rename: ${b.refused.code} ${b.refused.message}`);
      t.diagnostic(`${host}: the OS refuses to rename over a running executable (${b.refused.code})`);
    } else {
      assert.ok(b.next.ran, `the file renamed over a running executable does not run (${b.next.how})`);
      t.diagnostic(`${host}: renamed over a running executable, the old process finishes and the new file runs`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The source half, as a real guard (test/guard.cjs): it reads an artifact and reports
// findings, so it owes a positive control proving it can fail. The control is the install
// exactly as it was shipped before this fix — if that stops producing findings, this guard
// has gone blind and says so instead of staying green.
const GUARD = defineGuard({
  name: 'engine-install-atomic',
  floor: 4,
  read: () => ({ buildTjs: stripComments(fs.readFileSync(path.join(repo, 'scripts/build-tjs.cjs'), 'utf8')) }),
  // The defect, verbatim from c5b01e6.
  control: () => ({
    buildTjs: "const builtExe = fs.existsSync(path.join(buildDir, 'tjs.exe'));\n"
      + "const outName = builtExe ? 'tjs.exe' : 'tjs';\n"
      + "fs.copyFileSync(path.join(buildDir, builtExe ? 'tjs.exe' : 'tjs'), path.join(outDir, outName));\n"
      + 'fs.chmodSync(path.join(outDir, outName), 0o755);\n',
  }),
  scan: (i) => {
    const findings = [];
    let examined = 0;
    const rule = (ok, finding) => { examined += 1; if (!ok) findings.push(finding); };
    rule(/fs\.renameSync\(staged, installedEngine\)/.test(i.buildTjs),
      'scripts/build-tjs.cjs must rename the staged engine into place');
    rule(/const staged = path\.join\(outDir,/.test(i.buildTjs),
      'the staging path must be inside outDir — rename(2) fails EXDEV across filesystems, '
      + 'so a $TMPDIR staging file would break every leg whose outDir is on another device');
    // Anchored to a write whose DESTINATION is the installed engine, not to copyFileSync
    // in general: build-tjs.cjs legitimately copies the atomic shim into the vendor
    // checkout, and legitimately copies the built binary to `staged`. Whole-file on
    // purpose, so it also catches the tempting Windows fallback — a catch block that
    // quietly copies in place when the rename is refused would reinstate the defect
    // exactly where it is hardest to see.
    rule(!/fs\.(copyFileSync|writeFileSync)\([^;]*?,\s*(installedEngine|path\.join\(outDir, outName\))\s*\)/.test(i.buildTjs),
      'the finished engine is written onto its final path: that truncates the inode a '
      + 'running build may be executing from (Killed: 9 / "smoke failed: engine did not run")');
    rule(!/fs\.chmodSync\((installedEngine|path\.join\(outDir, outName\))/.test(i.buildTjs),
      'chmod belongs on the staged file, before the rename — a chmod on the final path '
      + 'means something wrote to the final path');
    return { findings, examined };
  },
});

guardTests(GUARD);
