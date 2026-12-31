'use strict';
// Drives every path-taking fs function, in its sync, promises and callback forms, with an undefined path in each
// path position, and prints what it answered: test/shim/node-shim-fs-path-args.test.cjs runs it under host node and under
// tjs + node-shim and compares. argv[2] is an empty scratch dir, made the cwd, so a function that acts on a file
// named "undefined" acts there (and the probe reports what it left behind).
const fs = require('fs');
const P = require('fs/promises');
process.chdir(process.argv[2]);
// name -> how many leading path arguments it takes (the rest of the call is a plausible tail)
const FNS = { access: 1, appendFile: 1, chmod: 1, chown: 1, copyFile: 2, cp: 2, lchown: 1, link: 2, lstat: 1,
  lutimes: 1, mkdir: 1, open: 1, opendir: 1, readdir: 1, readFile: 1, readlink: 1, realpath: 1, rename: 2, rm: 1,
  rmdir: 1, stat: 1, statfs: 1, symlink: 2, truncate: 1, unlink: 1, utimes: 1, writeFile: 1 };
const TAIL = { appendFile: ['d'], chmod: [0o644], chown: [0, 0], lchown: [0, 0], lutimes: [1, 1], utimes: [1, 1],
  writeFile: ['d'], truncate: [0] };
const out = {};
const answer = (e) => (e && e.code === 'ERR_INVALID_ARG_TYPE' ? `${e.name} ${e.code} ${e.message}` : `(${e && e.code})`);
(async () => {
  for (const [n, k] of Object.entries(FNS)) {
    for (let at = 0; at < k; at++) {
      const args = [];
      for (let i = 0; i < k; i++) args.push(i === at ? undefined : `/nonexistent-${i}`);
      args.push(...(TAIL[n] || []));
      for (const [kind, f] of [['sync', fs[`${n}Sync`]], ['promises', P[n]], ['cb', fs[n]]]) {
        const key = `${kind}.${n}#${at}`;
        if (typeof f !== 'function') { out[key] = 'absent'; continue; }
        try {
          if (kind === 'cb') {
            out[key] = await new Promise((res) => {
              try { f.call(fs, ...args, (e) => res(e ? `cb ${answer(e)}` : 'cb ok')); } catch (e) { res(`threw ${answer(e)}`); }
            });
          } else {
            await f.apply(kind === 'sync' ? fs : P, args);
            out[key] = 'ok';
          }
        } catch (e) { out[key] = answer(e); }
      }
    }
  }
  // writeFile/appendFile's data argument: what node refuses, refused before a byte is written
  for (const n of ['writeFile', 'appendFile']) {
    for (const [tag, data] of [['none', undefined], ['null', null], ['number', 42], ['object', {}]]) {
      for (const [kind, f] of [['sync', fs[`${n}Sync`]], ['promises', P[n]], ['cb', fs[n]]]) {
        const key = `${kind}.${n}.data=${tag}`;
        const target = `data-${kind}-${n}-${tag}`;
        const args = tag === 'none' && kind !== 'cb' ? [target] : [target, data];
        try {
          if (kind === 'cb') {
            out[key] = await new Promise((res) => {
              try { f.call(fs, ...args, (e) => res(e ? `cb ${answer(e)}` : 'cb ok')); } catch (e) { res(`threw ${answer(e)}`); }
            });
          } else { await f.apply(kind === 'sync' ? fs : P, args); out[key] = 'ok'; }
        } catch (e) { out[key] = answer(e); }
        try { fs.unlinkSync(target); out[key] += ' (wrote a file)'; } catch (e) { /* none written */ }
      }
    }
  }
  out.leftBehind = fs.readdirSync('.').sort().join(',');
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
})();
