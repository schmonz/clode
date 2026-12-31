'use strict';
// os.getPriority / os.setPriority, as node answers them, on every platform: libuv's uv_os_getpriority and
// uv_os_setpriority, the calls node makes (node_os.cc GetPriority, SetPriority), through the engine's __tjs_priority
// (txiki-process-globals.patch). On Windows libuv itself maps the six priority classes to nice-shaped numbers and back
// (src/win/util.c), so there is no table here.
//
// Before the engine bound them, this file asked the system another way: /proc/<pid>/stat or `ps -o nice=` to read,
// `renice` to set, and PowerShell's PriorityClass on Windows, with a hand-copied class table. Those answered node's
// numbers by imitation; now they are node's own calls. They used to answer a constant 0 and do nothing before that,
// so the 2.1.283 bundle's background daemon, which lowers its own priority by 5 off Windows (`if (platform !==
// "windows") try { setPriority(0, Math.min(getPriority(0) + 5, 19)) } catch {}`), silently ran at full priority.
// Judged under a deliberate nice by test/shim/node-shim-os-priority.test.cjs (host node is the oracle, on every CI leg
// that runs it, Windows included), and the contract with the engine by test/shim/node-shim-os-priority-native.test.cjs.
//
// Arguments are validated as node's validateInt32 does; a failure is node's SystemError (ERR_SYSTEM_ERROR, info
// { errno, code, message, syscall: uv_os_getpriority / uv_os_setpriority }) with libuv's code. An engine without
// __tjs_priority is refused by name (ERR_CLODE_ENGINE_FLOOR), never a guessed answer.
//
// The engine call is INJECTED (makePriority's deps), so this file is loadable by host node and testable without tjs.

function argTypeError(name, v) {
  const e = new TypeError(`The "${name}" argument must be of type number. Received ${v === null ? 'null' : `type ${typeof v} (${String(v)})`}`);
  e.code = 'ERR_INVALID_ARG_TYPE';
  return e;
}
function validateInt32(v, name, min = -2147483648, max = 2147483647) {
  if (typeof v !== 'number') throw argTypeError(name, v);
  if (!Number.isInteger(v)) { const e = new RangeError(`The value of "${name}" is out of range. It must be an integer. Received ${v}`); e.code = 'ERR_OUT_OF_RANGE'; throw e; }
  if (v < min || v > max) { const e = new RangeError(`The value of "${name}" is out of range. It must be >= ${min} && <= ${max}. Received ${v}`); e.code = 'ERR_OUT_OF_RANGE'; throw e; }
}

// deps.native(): the engine's __tjs_priority, or undefined on an engine that predates it.
// deps.errno: the engine's errno table (positive numbers), for a code libuv's table here does not carry.
function makePriority(deps) {
  const { native, errno } = deps;
  // node's SystemError (node-errors.cjs systemError), info in node's order for this call; errno is libuv's number for
  // the code (Windows: UV_ESRCH is -4040, not -3), else -errno; the message is libuv's uv_strerror text.
  function systemError(syscall, code) {
    let uv = null;
    try { uv = require('./uv-errors.cjs').uvErrorByName(code); } catch { /* no engine table here */ }
    const n = uv && typeof uv.errno === 'number' ? uv.errno : (errno && typeof errno[code] === 'number' ? -errno[code] : undefined);
    const message = uv && uv.text ? uv.text : code;
    return require('./node-errors.cjs').systemError('ERR_SYSTEM_ERROR', { errno: n, code, message, syscall });
  }
  function call(syscall, ...args) {
    const f = native();
    if (typeof f !== 'function') {
      const e = new Error('node-shim: this engine has no __tjs_priority (it predates txiki-process-globals.patch), so '
        + `os.${syscall === 'uv_os_getpriority' ? 'getPriority' : 'setPriority'}() cannot make libuv's call; rebuild it: `
        + './build.sh --only engine.compile');
      e.code = 'ERR_CLODE_ENGINE_FLOOR';
      try { require('./engine-floor-log.cjs').engineFloorLog(e.message); } catch { /* host node: no log */ }
      throw e;
    }
    const r = f(...args);
    if (r && typeof r.error === 'string') throw systemError(syscall, r.error);
    return r;
  }

  function getPriority(pid) {
    if (pid === undefined) pid = 0; else validateInt32(pid, 'pid');
    return call('uv_os_getpriority', pid).priority;
  }
  function setPriority(pid, priority) {
    if (priority === undefined) { priority = pid; pid = 0; }
    validateInt32(pid, 'pid');
    validateInt32(priority, 'priority', -20, 19);
    call('uv_os_setpriority', pid, priority);
  }
  return { getPriority, setPriority };
}

module.exports = { makePriority };
