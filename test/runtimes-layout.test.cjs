'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { defineGuard, guardTests } = require('./guard.cjs');

const root = path.resolve(__dirname, '..');
const required = {
  engine: ['PINS.md', 'patch-order.cjs', 'patches/', '../scripts/build-tjs.cjs',
    '../test/runtimes/tjs/engine-patch-base.test.cjs', '../test/runtimes/tjs/build-tjs-boot.test.cjs'],
  blink: ['PIN', 'patches/', 'LICENSE.blink', 'LICENSE.musl', '../scripts/build-blink.sh',
    '../scripts/build/fetch-musl-loader.sh', '../test/runtimes/blink/build-blink-script.test.cjs', '../test/runtimes/blink/blink-build.test.cjs'],
  node: ['../deps/clode/node-pin.json', '../scripts/build-naude.mjs', '../scripts/sea-sign.cjs',
    '../libexec/naude-entry.cjs', '../libexec/naude-sea.cjs', '../test/runtimes/node/node-pins-agree.test.cjs',
    '../test/runtimes/node/naude-build.test.cjs', '../test/runtimes/node/naude-entry.test.cjs', '../test/runtimes/node/naude-sea.test.cjs'],
};

function read() {
  const text = file => fs.readFileSync(path.join(root, file), 'utf8');
  const pins = text('engine/PINS.md');
  const licenses = {
    engine: ['https://github.com/saghul/txiki.js/blob/' + pins.match(/^txiki\.js \S+ (\w+)/m)[1] + '/LICENSE',
      'https://github.com/quickjs-ng/quickjs/blob/' + pins.match(/^quickjs-ng \S+ (\w+)/m)[1] + '/LICENSE'],
    blink: [],
    node: ['https://github.com/nodejs/node/blob/v' + JSON.parse(text('deps/clode/node-pin.json')).version + '/LICENSE'],
  };
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return Object.entries(required).map(([home, links]) => ({
    home, links: [...links, ...licenses[home]], markdown: text(home + '/README.md'), files,
  }));
}

function scan(indexes) {
  const findings = [];
  for (const { home, links, markdown, files } of indexes) {
    const targets = new Set(Array.from(markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g), m => m[1]));
    for (const link of links) if (!targets.has(link)) findings.push(home + ' missing link to ' + link);
    for (const target of targets) {
      if (target.startsWith('https://')) continue;
      const file = path.posix.join(home, target);
      if (target.endsWith('/') ? !files.some(f => f.startsWith(file)) : !files.includes(file))
        findings.push(home + ' broken link to ' + target);
    }
    for (const file of files.filter(f => f.startsWith(home + '/'))) {
      const relative = file.slice(home.length + 1);
      if (relative === 'README.md' || targets.has(relative)) continue;
      if (![...targets].some(t => t.endsWith('/') && relative.startsWith(t))) findings.push('orphan ' + file);
    }
    if (home === 'node' && !/prebuilt Node[\s\S]*no patch series/i.test(markdown))
      findings.push('node must explain the prebuilt runtime and absence of patches');
  }
  return { findings, examined: indexes.length };
}

const control = () => [{ home: 'blink', links: ['LICENSE.musl'], markdown: '[tests](../test/gone.test.cjs)',
  files: ['blink/LICENSE.musl', 'blink/PIN'] }];
guardTests(defineGuard({ name: 'runtimes-layout', floor: 3, read, scan, control }));

test('the runtime index reports missing licenses, stale test pointers and orphaned inputs', () => {
  assert.deepEqual(scan(control()).findings, ['blink missing link to LICENSE.musl',
    'blink broken link to ../test/gone.test.cjs', 'orphan blink/LICENSE.musl', 'orphan blink/PIN']);
});
