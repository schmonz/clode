'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runLoader, skipUnlessTjs } = require('../lib/node-shim-helper.cjs');

// Executed verbatim by both runtimes. Keep the order, including when patterns overlap.
async function probe(cwd, links) {
  const fs = require('node:fs');
  const assert = require('node:assert');
  assert.equal(fs.promises.glob, require('node:fs/promises').glob);
  const { glob } = fs.promises;
  const out = {};
  async function collect(pattern, opts = {}) {
    const found = [];
    for await (const d of glob(pattern, { cwd, ...opts })) {
      if (found.length > 100) throw Error('unbounded glob traversal');
      found.push(typeof d === 'string' ? d :
        [d.name, d.parentPath, d instanceof fs.Dirent, d.isDirectory(), d.isFile(), d.isSymbolicLink()]);
    }
    return found;
  }
  if (links) {
    out.entries = await collect('**', { withFileTypes: true });
    out.explicit = await collect('alias/*.txt');
    out.recursive = await collect('**/*');
    out.follow = await collect('**/*', { followSymlinks: true });
    out.parent = await collect('**/../root.txt', { followSymlinks: true });
    return out;
  }
  for (const p of ['*', '.*', '**', '**/*', '**/', '**/.*', '**/*.txt', './a/*', '*/', '**/sub/**',
    '**/..', '**/../root.txt', '**/../*.txt', '**/../a/x1.js', '**/../sub/inner.txt', 'b/**/../root.txt',
    '{a,b}/[a-z]?.{js,txt}', 'a/{x,y}1.js', 'a/[!b]*', 'a/{1..3}.txt',
    'a/{a..z}1.js', 'a/{z..9}1.js', 'a/{9..z}1.js',
    ['**/*.txt', '**/*.js', 'a/*.js'], [], '', '.', 'missing/**', '[bad', '[z-a]', 'a\0b']) {
    out[JSON.stringify(p)] = await collect(p);
  }
  out.absolute = await collect(cwd.replace(/\\/g, '/') + '/a/*.js');
  out.url = await collect('*.txt', { cwd: require('node:url').pathToFileURL(cwd) });
  out.dirents = await collect('**/*', { withFileTypes: true });
  out.exclude = await collect('**/*', { exclude: ['a/**', '**/*.js'] });
  out.excludeAll = await collect('**/*', { exclude: ['**'] });
  out.visits = [];
  out.filtered = await collect('**/*', { exclude(name) { out.visits.push(name); return name === 'b'; } });
  out.typed = await collect('**/*.txt', { withFileTypes: true, exclude: d => d.isDirectory() && d.name === 'a' });
  let calls = 0;
  const it = glob('**/*', { cwd, exclude() { calls++; return false; } });
  out.early = [calls, it[Symbol.asyncIterator]() === it, await it.next(), calls, await it.return(), await it.next(), calls];
  out.errors = [];
  for (const args of [[42], [null], [['a', false]], ['*', null], ['*', { cwd: 42 }],
    ['*', { exclude: 'a' }], ['*', { exclude: [4] }], ['*'.repeat(70000)],
    ['**/*', { cwd, exclude() { throw Error('exclude failed'); } }]]) {
    let iter;
    try {
      iter = glob(...args);
      out.errors.push(await iter.next());
    } catch (e) { out.errors.push([!!iter, e.name, e.code, e.message, iter && await iter.next()]); }
  }
  return out;
}

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'glob-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'tree');
  for (const name of ['.hidden', '.dir/h.txt', 'root.txt', 'a/x1.js', 'a/1.txt', 'a/3.txt',
    'a/.secret', 'a/sub/inner.txt', 'a/{9..z}1.js', 'b/y1.txt', 'b/pruned.js']) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), '');
  }
  const entry = path.join(base, 'probe.cjs');
  fs.writeFileSync(entry, '(' + probe + ')(...process.argv.slice(2)).then(x => console.log(JSON.stringify(x)), e => { console.error(String(e), e.stack); process.exit(1); })');
  return { entry, cwd };
}

function compare(entry, args) {
  const host = JSON.parse(execFileSync(process.execPath, [entry, ...args], { timeout: 10000 }));
  const r = runLoader(entry, args, { timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), host);
  return host;
}

test('promise glob matches Node names, order, Dirents, exclusions, errors and early return', t => {
  if (skipUnlessTjs(t)) return;
  const { entry, cwd } = fixture(t);
  const out = compare(entry, [cwd]);
  assert.deepEqual(out['"**/*.txt"'], ['root.txt', 'b/y1.txt', 'a/1.txt', 'a/3.txt', 'a/sub/inner.txt'].map(p => path.normalize(p)));
  assert.ok(!out.visits.includes('pruned.js'));
  assert.ok(out.dirents.some(([name, parent, instance, dir, file]) => name === 'root.txt' && parent === cwd && instance && !dir && file));
});

test('promise glob handles an explicit symlink, a directory alias and an ancestor loop', t => {
  if (skipUnlessTjs(t)) return;
  const { entry, cwd } = fixture(t);
  fs.symlinkSync(path.join(cwd, 'a'), path.join(cwd, 'alias'), 'junction');
  fs.symlinkSync(cwd, path.join(cwd, 'a/up'), 'junction');
  // Node 24 follows one extra level for **/* and lacks the Node 26 followSymlinks option.
  const args = [cwd, 'links'];
  let out;
  if (Number(process.versions.node.split('.')[0]) >= 26) out = compare(entry, args);
  else {
    const r = runLoader(entry, args, { timeout: 10000 });
    assert.equal(r.status, 0, r.stderr);
    out = JSON.parse(r.stdout);
  }
  assert.deepEqual(out.explicit, ['1.txt', '3.txt'].map(n => path.join('alias', n)));
  assert.ok(out.entries.some(([n, , instance, , , link]) => n === 'alias' && instance && link));
  assert.ok(!out.recursive.includes(path.join('alias', '1.txt')));
  assert.ok(out.follow.includes(path.join('alias', '1.txt')));
  assert.ok(!out.follow.includes(path.join('a', 'up', 'root.txt')));
  assert.deepEqual(out.parent, ['root.txt']);
});

test('promise glob prunes excluded directories and return stops further reads', t => {
  if (skipUnlessTjs(t)) return;
  const { entry, cwd } = fixture(t);
  fs.writeFileSync(entry, `
    const fs = require('node:fs/promises');
    const cwd = process.argv[2];
    const reads = [];
    const readdir = fs.readdir;
    fs.readdir = (dir, opts) => { reads.push(dir); return readdir(dir, opts); };
    (async () => {
      const it = fs.glob('**/*', { cwd });
      const before = reads.length;
      await it.next();
      await it.return();
      const after = reads.splice(0);
      for await (const item of fs.glob('**/*', { cwd, exclude: ['a/**'] })) {}
      console.log(JSON.stringify({ before, after, reads }));
    })().catch(e => { console.error(String(e)); process.exit(1); });
  `);
  const r = runLoader(entry, [cwd]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { before: 0, after: [cwd], reads: [cwd, path.join(cwd, 'b')] });
});
