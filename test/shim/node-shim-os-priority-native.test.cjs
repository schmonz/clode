'use strict';
// os.getPriority / os.setPriority's contract with the engine (libexec/node-shim/internal/priority.cjs over
// txiki-process-globals.patch's __tjs_priority): what the shim passes libuv, what it makes of libuv's answer, and that
// an engine without the call is refused by name. The answers themselves are libuv's, held to host node on the real
// kernel (every platform, Windows included) by test/shim/node-shim-os-priority.test.cjs.
//
// The engine call is INJECTED, so this file spawns nothing and runs under host node anywhere.
const { test } = require('node:test');
const assert = require('node:assert');
const { makePriority } = require('../../libexec/node-shim/internal/priority.cjs');

const ERRNO = { ESRCH: 3, EINVAL: 22, EPERM: 1, EACCES: 13 };
function rig(answer) {
  const calls = [];
  const p = makePriority({ native: () => (...args) => { calls.push(args); return answer(...args); }, errno: ERRNO });
  return { ...p, calls };
}
const thrown = (f) => { try { f(); } catch (e) { return e; } assert.fail('did not throw'); };

test('getPriority asks libuv about the pid it was given (0, the current process, when none), and answers its number', () => {
  const r = rig(() => ({ priority: 7 }));
  assert.strictEqual(r.getPriority(), 7);
  assert.strictEqual(r.getPriority(0), 7);
  assert.strictEqual(r.getPriority(777), 7);
  assert.deepStrictEqual(r.calls, [[0], [0], [777]]);
});

test('setPriority passes pid and priority, the one-argument form pid 0; node\'s argument errors come before any call', () => {
  const r = rig(() => ({}));
  assert.strictEqual(r.setPriority(0, 10), undefined);
  r.setPriority(19);
  assert.deepStrictEqual(r.calls, [[0, 10], [0, 19]]);
  assert.strictEqual(thrown(() => r.setPriority(0, 99)).code, 'ERR_OUT_OF_RANGE');
  assert.strictEqual(thrown(() => r.setPriority(0, 1.5)).code, 'ERR_OUT_OF_RANGE');
  assert.strictEqual(thrown(() => r.getPriority('x')).code, 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(r.calls.length, 2);
});

test('libuv\'s error is node\'s SystemError: its code, the syscall, libuv\'s errno number', () => {
  const gone = thrown(() => rig(() => ({ error: 'ESRCH' })).getPriority(5));
  assert.deepStrictEqual([gone.code, gone.info.code, gone.info.syscall], ['ERR_SYSTEM_ERROR', 'ESRCH', 'uv_os_getpriority']);
  assert.strictEqual(gone.errno, -ERRNO.ESRCH);
  const denied = thrown(() => rig(() => ({ error: 'EACCES' })).setPriority(0, 0));
  assert.deepStrictEqual([denied.info.code, denied.info.syscall], ['EACCES', 'uv_os_setpriority']);
  // node's SystemError: NodeError under SystemError, its toString naming the key, errno and syscall read from info
  assert.deepStrictEqual([gone.constructor.name, Object.getPrototypeOf(Object.getPrototypeOf(gone)).constructor.name, gone.name], ['NodeError', 'SystemError', 'SystemError']);
  assert.strictEqual(String(gone), `SystemError [ERR_SYSTEM_ERROR]: ${gone.message}`);
  assert.deepStrictEqual(Object.keys(gone), ['code', 'info', 'errno', 'syscall']);
});

test('an engine without __tjs_priority is refused by name, never answered', () => {
  const p = makePriority({ native: () => undefined, errno: ERRNO });
  for (const f of [() => p.getPriority(), () => p.setPriority(5)]) {
    const e = thrown(f);
    assert.strictEqual(e.code, 'ERR_CLODE_ENGINE_FLOOR');
    assert.match(e.message, /no __tjs_priority .*txiki-process-globals\.patch/);
  }
});
