'use strict';
require('../lib/suite-home.cjs').applySuiteHome();
// A TEST THAT RUNS NATIVE'S EMBEDDED RG GETS IT FROM rgNative (test/lib/provider-resolve.cjs), and only so. rgNative tries
// every native the job has (the provider handed to the tests, then the full native the job installed) and, when none
// answers as rg, skips in the shape gates-ran-in-ci reads as NATIVE-MISSED. A test that took providerBin() and probed
// it itself judged the wrong binary (2026-12-08, ci 47978115857): four guards skipped "did not answer as rg here", a
// reason no gate read, while the recorded native sat installed; the darwin oracle gated on rgOracle, then ran
// providerBin's minimised carve and died EACCES. This guard refuses providerBin() and a hand probe in any test that
// runs native's rg.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.join(__dirname, '../..');
// A file "runs native's rg" when it calls one of these.
const RUNS_NATIVE_RG = /\b(?:runNativeRg|nativeRgVersion|measureNative|rgNative|rgOracle)\s*\(/;
// What such a file must not do: resolve its own provider for rg, or probe one by hand.
const HAND_RESOLVED = [
  [/\bnativeRgVersion\s*\(/g, 'probes a native by hand: take { bin, version } from rgNative()'],
  [/\brunNativeRg\s*\(\s*providerBin\s*\(/g, 'runs providerBin()\'s binary as rg: take the binary from rgNative()'],
  [/\bconst\s+bin\s*=\s*providerBin\s*\(/g, 'resolves its rg native through providerBin(): take it from rgNative()'],
];
const EXEMPT = {
  'test/lib/provider-resolve.cjs': 'defines rgNative, the one place that probes',
  'test/shim/rg-native-resolution.test.cjs': 'this guard, which quotes what it refuses',
};

function testSources() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(c|m)?js$/.test(e.name)) out.push({ file: path.relative(REPO, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.join(REPO, 'test'));
  return out;
}

function scan({ sources, exempt }) {
  const findings = [];
  let examined = 0;
  for (const { file, text } of sources) {
    if (exempt[file] || !RUNS_NATIVE_RG.test(text)) continue;
    examined++;
    for (const [re, why] of HAND_RESOLVED) {
      for (const m of text.matchAll(re)) findings.push(`${file}:${text.slice(0, m.index).split('\n').length}: ${why}`);
    }
  }
  return { findings, examined };
}

guardTests(defineGuard({
  name: 'rg-native-via-rgNative',
  // rg-differential, rg-regex-gates, rg-types-gates, rg-bundle-line
  floor: 4,
  read: () => ({ sources: testSources(), exempt: EXEMPT }),
  scan,
  control: () => ({ exempt: {}, sources: [
    { file: 'test/a.cjs', text: 'const bin = providerBin(process.env);\nconst v = nativeRgVersion(bin);' },
    { file: 'test/b.cjs', text: 'if (rgOracle(env)) P.runNativeRg(providerBin(env), argv, tree);' },
    { file: 'test/c.cjs', text: 'const bin = providerBin(process.env);\nrunNativeRg(bin, argv);' },
    { file: 'test/d.cjs', text: 'rgOracle(env);' },
  ] }),
}));

test('rg-native-via-rgNative: the binaryArch use of providerBin, in a file that also runs rg, is not a finding', () => {
  const r = scan({ exempt: {}, sources: [{ file: 'test/e.cjs', text: "const { bin } = rgNative(env);\nif (providerBin(process.env)) gen.binaryArch(providerBin(process.env));" }] });
  assert.deepStrictEqual(r, { findings: [], examined: 1 });
});

// "NO NATIVE RUNS HERE" IS A SKIP, SO IT IS NEVER SAID OF A NATIVE THAT FAILED (Task 8g). Both answers were kept for the
// process: one `--version` that ran into its 60 s limit skipped every later native and naude test of that file, green.
// Stand-ins: each fails the first time it is asked, and answers the second, as claude or (argv0 rg) as rg.
test('a native that started and failed is an error, and is asked again; one this host cannot run is a skip', { skip: process.platform === 'win32' && 'the stand-ins are #!/bin/sh scripts' }, () => {
  const pr = require('../lib/provider-resolve.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-resolve-fails-'));
  const { TRAILER } = require('../../libexec/bun-graph.cjs');   // what makes a file a provider (isBunContainer)
  const RG = 'ripgrep 14.1.1';
  // A script's own argv0 is lost to its interpreter, so each kind of native is its own stand-in.
  const put = (name, first, answer, mode = 0o755) => {
    const bin = path.join(root, name);
    fs.writeFileSync(bin, `#!/bin/sh\nif [ ! -f '${bin}.asked' ]; then : >'${bin}.asked'; ${first}; fi\necho '${answer}'\nexit 0\n${TRAILER}`, { mode });
    return { CLODE_PROVIDER_BIN: bin, HOME: root };
  };
  try {
    const fails = {
      timeout: ['exec sleep 30', /did not answer --version within 1500 ms/],
      signal: ['kill -SEGV $$', /was killed by SIGSEGV/],
      exit: ['echo "out of memory" >&2; exit 3', /exited 3, having said "out of memory"/],
    };
    for (const [what, [first, said]] of Object.entries(fails)) {
      // the short limit only where it is the point: on a loaded box the others can take longer than that to fail
      const limit = what === 'timeout' ? { timeoutMs: 1500 } : {};
      const n = put(`native-${what}`, first, '9.8.7 (Claude Code)'), g = put(`rg-${what}`, first, RG);
      assert.throws(() => pr.runnableNative(n, limit), said, `native: ${what}`);
      assert.strictEqual(pr.runnableNative(n), n.CLODE_PROVIDER_BIN, `native: the ${what} was kept`);
      assert.throws(() => pr.rgOracle(g, limit), said, `rg: ${what}`);
      assert.deepStrictEqual(pr.rgNative(g), { bin: g.CLODE_PROVIDER_BIN, version: RG }, `rg: the ${what} was kept`);
    }
    const carve = put('carve', ':', RG, 0o644);   // a minimised carve is not executable
    assert.strictEqual(pr.runnableNative(carve), null);
    assert.match(pr.rgNative(carve).skip, pr.NATIVE_ABSENT_SKIP);
    // a candidate that cannot run gives way to the native the job installed
    const both = { ...carve, CLODE_PROVIDER_RECORDED_PATH: put('installed', ':', RG).CLODE_PROVIDER_BIN };
    assert.strictEqual(pr.rgNative(both).bin, both.CLODE_PROVIDER_RECORDED_PATH);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
