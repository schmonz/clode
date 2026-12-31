'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const loader = 'libexec/node-shim/loader.cjs';
const oracle = 'engine/bc-le-oracle.mjs';
const gate = 'scripts/probe/bc-le-gate.mjs';

function fixture(t, overrides = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-le-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, 'repo');
  function write(name, text) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  function run(script, ...args) {
    const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, ...overrides },
    });
    if (result.error) throw result.error;
    return result;
  }
  for (const name of [oracle, gate]) write(name, fs.readFileSync(path.resolve(__dirname, '..', name)));
  // Node as tjs: the oracle invokes "tjs eval <worker>". Read the actual selected source.
  fs.writeFileSync(path.join(cwd, 'eval'), `
    const inline = process.env.BC_ORACLE_NAME === '/oracle/stress(inline)';
    const unused = inline ? 'BC_ORACLE_FILE' : 'BC_ORACLE_B64';
    if (unused in process.env) throw new Error('unexpected ' + unused);
    const bytes = process.env.BC_ORACLE_FILE
      ? require('node:fs').readFileSync(process.env.BC_ORACLE_FILE)
      : Buffer.from(process.env.BC_ORACLE_B64, 'base64');
    console.log('BC:' + bytes.length + ':' + bytes.toString('hex'));
  `);
  return { run, write, root };
}

test('oracle includes the repository loader from another cwd without a built bundle', t => {
  const { run, write } = fixture(t);
  write(loader, 'module.exports = 1;');
  const result = run(oracle, process.execPath);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^sha256\(libexec\/node-shim\/loader\.cjs\) bytes=19 /m);
  assert.match(result.stdout, /^sha256\(stress\(inline\)\)/m);
});

test('oracle passes only the selected source despite inherited worker variables', t => {
  const { run, write } = fixture(t, {
    BC_ORACLE_FILE: 'unrelated.cjs',
    BC_ORACLE_B64: Buffer.from('unrelated').toString('base64'),
  });
  write(loader, 'module.exports = 1;');
  const result = run(oracle, process.execPath);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^sha256\(libexec\/node-shim\/loader\.cjs\) bytes=19 /m);
  assert.match(result.stdout, /^sha256\(stress\(inline\)\)/m);
});

test('a bundle cannot substitute for an absent loader', t => {
  const { run, write } = fixture(t);
  write('build/bundle/clode-main.bundle.cjs', 'module.exports = 2;');
  const result = run(oracle, process.execPath);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(loader), result.stderr);
});

for (const missing of [loader, 'stress(inline)']) {
  for (const side of ['LE', 'BE']) {
    test(`gate refuses missing ${side} ${missing} before comparison or update`, t => {
      const { run, write, root } = fixture(t);
      write(oracle, `
        for (const name of ['${loader}', 'stress(inline)']) {
          if (process.argv[2] === '${side}' && name === '${missing}') continue;
          const digit = name === '${loader}' && process.argv[2] === 'LE' ? 'b' : 'a';
          console.log('sha256(' + name + ') bytes=1 ' + digit.repeat(64));
        }
      `);
      const original = JSON.stringify({ verdicts: { [loader]: 'differs', 'stress(inline)': 'identical' } });
      write('baseline.json', original);
      const file = path.join(root, 'baseline.json');
      for (const flags of [[], ['--update']]) {
        const result = run(gate, '--le', 'LE', '--be', 'BE', '--baseline', file, ...flags);
        assert.equal(result.status, 1, result.stdout);
        assert.ok(result.stderr.includes(side) && result.stderr.includes(missing), result.stderr);
        assert.equal(fs.readFileSync(file, 'utf8'), original);
      }
    });
  }
}

test('gate accepts recorded loader and stress verdicts without an optional bundle', t => {
  const { run, write } = fixture(t);
  write(oracle, `
    console.log('sha256(stress(inline)) bytes=1 ' + 'a'.repeat(64));
    console.log('sha256(${loader}) bytes=1 ' + (process.argv[2] === 'LE' ? 'b' : 'c').repeat(64));
  `);
  write('test/fixtures/bc-le-baseline.json', JSON.stringify({ verdicts: {
    [loader]: 'differs', 'stress(inline)': 'identical', 'build/bundle/clode-main.bundle.cjs': 'differs',
  } }));
  const result = run(gate, '--le', 'LE', '--be', 'BE');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /not exercised this run: build\/bundle\/clode-main\.bundle\.cjs/);
});

const { defineGuard, guardTests } = require('./guard.cjs');
guardTests(defineGuard({
  name: 'bytecode baseline retains both mandatory samples',
  read: () => require('./fixtures/bc-le-baseline.json').verdicts,
  control: () => ({ [loader]: 'differs', 'stress(inline)': 'differs' }),
  scan(verdicts) {
    const required = [loader, 'stress(inline)'];
    const findings = required.filter(name => name === 'stress(inline)'
      ? verdicts[name] !== 'identical'
      : !['identical', 'differs'].includes(verdicts[name]));
    return { findings, examined: required.length };
  },
}));
