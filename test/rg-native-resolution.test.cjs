'use strict';
require('./suite-home.cjs').applySuiteHome();
// A TEST THAT RUNS NATIVE'S EMBEDDED RG GETS IT FROM rgNative (test/provider-resolve.cjs), and only so. rgNative tries
// every native the job has (the provider handed to the tests, then the full native the job installed) and, when none
// answers as rg, skips in the shape gates-ran-in-ci reads as NATIVE-MISSED. A test that took providerBin() and probed
// it itself judged the wrong binary (2026-12-08, ci 47978115857): four guards skipped "did not answer as rg here", a
// reason no gate read, while the recorded native sat installed; the darwin oracle gated on rgOracle, then ran
// providerBin's minimised carve and died EACCES. This guard refuses providerBin() and a hand probe in any test that
// runs native's rg.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('./guard.cjs');

const REPO = path.join(__dirname, '..');
// A file "runs native's rg" when it calls one of these.
const RUNS_NATIVE_RG = /\b(?:runNativeRg|nativeRgVersion|measureNative|rgNative|rgOracle)\s*\(/;
// What such a file must not do: resolve its own provider for rg, or probe one by hand.
const HAND_RESOLVED = [
  [/\bnativeRgVersion\s*\(/g, 'probes a native by hand: take { bin, version } from rgNative()'],
  [/\brunNativeRg\s*\(\s*providerBin\s*\(/g, 'runs providerBin()\'s binary as rg: take the binary from rgNative()'],
  [/\bconst\s+bin\s*=\s*providerBin\s*\(/g, 'resolves its rg native through providerBin(): take it from rgNative()'],
];
const EXEMPT = {
  'test/provider-resolve.cjs': 'defines rgNative, the one place that probes',
  'test/rg-native-resolution.test.cjs': 'this guard, which quotes what it refuses',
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
