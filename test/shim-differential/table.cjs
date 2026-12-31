'use strict';
// HOW each inventoried API is called. The inventory (test/shim-surface/call-sites.cjs, read from the
// carve) says WHICH APIs the bundle calls and WITH WHICH ARGUMENT SHAPES; this table only says what
// to put where the carve passes an expression the scan cannot read, and how to describe what comes
// back. It never decides which APIs are judged: an inventoried API with no driver here, and no reason
// in UNCOVERED, is a finding of the gate (test/shim/node-shim-differential.test.cjs).
//
// A driver:
//   args   the KIND of each argument position (the carve's shape is cut to this length; a callback
//          is added by the `callback` style, not listed). Kinds are sampled from SAMPLES below.
//   style  sync | promise | callback | new | value; default from the name (fs/promises.* promise,
//          fs.*Sync sync, other fs.* callback, everything else sync).
//   post   how to describe the result (exec.cjs post()): fd, filehandle, readstream, writestream,
//          dir, close, sorted, typeof, keys, sign, tmpname; default show().
//   mutates  the call changes the tree: each side runs it in a fresh tree of its own and the tree is
//          compared afterwards.
//   paths  the fixtures a `path` argument takes (default READ_PATHS; a FIFO blocks any open-for-read).
//   keys   per-driver samples for option keys the carve passes as expressions.
//   extra  hand-picked argument lists, ADDED to the carve's shapes (never instead of them).
//   addition  set (with a reason) on a driver for an API the carve does not call: hand-picked.
//   only   the carve platforms that call it (one upstream version carves differently per platform);
//          elsewhere its absence from the inventory is expected. UNCOVERED entries may be
//          { why, only } for the same reason.

const READ_PATHS = ['file', 'empty', 'dir', 'emptydir', 'symlink', 'dirlink', 'dangling', 'missing', 'notdir'];
const STAT_PATHS = [...READ_PATHS, 'fifo', { abs: '/dev/null' }];

// Samples for an argument KIND, used where the carve passes an expression.
const SAMPLES = {
  path: READ_PATHS.map((p) => ({ path: p })),
  statpath: STAT_PATHS.map((p) => (typeof p === 'string' ? { path: p } : p)),
  dest: ['new', 'file', 'emptydir', 'dir', 'missing/x'].map((p) => ({ path: p })),
  newpath: ['new', 'file', 'dir', 'missing/x'].map((p) => ({ path: p })),
  data: [{ v: 'data\n' }, { buf: '00ff0a' }, { v: '' }],
  fdr: [{ fd: 'file:r' }, { fd: 'dir:r' }, { fd: 'bad' }],
  fdw: [{ fd: 'file:r+' }, { fd: 'file:r' }, { fd: 'bad' }, { fd: 'brokenpipe' }],
  fdany: [{ fd: 'file:r' }, { fd: 'file:r+' }, { fd: 'bad' }],
  buffer: [{ buf: '0000000000000000' }],
  // bytes for buffer.isAscii: empty, plain ASCII, the 0x7f/0x80 edge, a UTF-8 multibyte, a NUL
  bytes: ['', '414243', '7f', '80', '41ff', 'e282ac', '00'].map((buf) => ({ buf })),
  offset: [{ v: 0 }, { v: 2 }],
  length: [{ v: 8 }, { v: 3 }],
  position: [{ v: null }, { v: 0 }, { v: 6 }],
  mode: [{ v: 384 }, { v: 493 }],
  flags: [{ v: 'r' }, { v: 'w' }, { v: 'wx' }, { v: 'a' }, { v: 'r+' }],
  enc: [{ v: 'utf8' }, { v: 'base64' }, { v: 'hex' }],
  opts: [{ undef: true }],
  any: [{ undef: true }],
  prefix: [{ path: 'tmp-' }, { path: 'missing/tmp-' }],
  time: [{ v: 1000 }, { v: 1700000000.5 }],
  target: [{ v: 'file' }, { v: 'nowhere' }, { v: '../x' }],
  len: [{ v: 0 }, { v: 3 }],
  // chown's ids: -1 leaves the id as it is (a no-op that succeeds); 0 is root's, EPERM for anyone else (and a success
  // run as root, on both sides alike)
  ugid: [{ v: -1 }, { v: 0 }],
  int: [{ v: 0 }],
  pathstr: ['', '.', '..', '/', 'a', 'a/b', '/a/b/', 'a//b/../c', './a/./b', '/a/b.c.d', '.hidden', 'a/b.',
    '~/x', 'C:\\a\\b', '/a/b/c.txt', 'file:///x', 'a/b/', '/..', 'x.tar.gz'].map((v) => ({ v })),
  ext: [{ v: '.txt' }, { v: '.gz' }, { v: '' }],
  ip: ['127.0.0.1', '::1', '1.2.3', '256.1.1.1', '::ffff:127.0.0.1', 'fe80::1%en0', '', 'localhost', '01.2.3.4', '2001:db8::'].map((v) => ({ v })),
  fd0: [{ v: 0 }, { v: 1 }, { v: 2 }, { v: 99 }, { v: -1 }],
  errno: [{ v: -2 }, { v: -13 }, { v: -32 }, { v: -9999 }],
  fmt: ['%s', '%d', '%i', '%f', '%j', '%o', '%O', '%%', 'a %s b %d', '%c', 'plain', ''].map((v) => ({ v })),
  fmtarg: [{ v: 'str' }, { v: 42 }, { v: 1.5 }, { obj: { a: { v: 1 }, b: { v: 'x' } } }, { arr: [{ v: 1 }, { v: 'two' }] }, { v: null }, { undef: true }],
  value: [{ v: 1 }, { v: 'a' }, { obj: { a: { v: 1 } } }, { arr: [{ v: 1 }, { v: 2 }] }, { v: null }, { undef: true }, { obj: { a: { arr: [{ v: 1 }] } } }],
  vtstr: ['\u001b[31mred\u001b[0m', 'plain', '\u001b]8;;http://x\u0007link\u001b]8;;\u0007', '\u001b[1;2H', 'a\u009b31mb'].map((v) => ({ v })),
};

// Option values for keys the carve passes as an expression, shared by every driver unless the
// driver's own `keys` says otherwise. A key the carve passes as an expression with no sample here
// is a finding: it means the carve exercises an option the harness cannot.
const KEY_SAMPLES = {
  encoding: { v: 'utf8' },
  flag: { v: 'w' },
  flags: { v: 'w' },
  mode: { v: 384 },
  recursive: { v: true },
  maxRetries: { v: 0 },
  signal: { signal: true },
  end: { v: 3 },
  persistent: { v: false },
  // child_process
  cwd: { cwd: true },
  env: { env: true },
  detached: { v: false },
  shell: { v: false },
  stdio: { v: 'pipe' },
  timeout: { v: 10000 },
  input: { v: 'input\n' },
  killSignal: { v: 'SIGTERM' },
  maxBuffer: { v: 1048576 },
  windowsVerbatimArguments: { v: false },
  argv0: { v: 'argv0-name' },
  // net
  host: { v: '127.0.0.1' },
  port: { v: 1 },
  path: { v: '/nonexistent/diff.sock' },
  // stream
  read: { undef: true },
  // util.inspect (the carve passes depth:1/0 and colors:process.stdout.isTTY). colors:true is not driven: the shim
  // never colours (libexec/node-shim/modules/util.cjs), and node colours only when asked.
  depth: { v: 10 },
  colors: { v: false },
  // zlib
  chunkSize: { v: 16384 },
  maxOutputLength: { v: 1048576 },
  // fs.createReadStream's fd: an open descriptor of `file`
  fd: { fd: 'file:r' },
  // 2.1.330 (re-measured at the pin bump, 2026-11-21)
  highWaterMark: { v: 65536 },
  position: { v: 0 },
  // fs.createWriteStream's `fs` (a custom fs implementation): undefined, the default
  fs: { undef: true },
  // util.inspect on an error-shaped object (the carve spreads an error's fields beside its options)
  name: { v: 'Error' },
  code: { v: 'ENOENT' },
  errno: { v: -2 },
  syscall: { v: 'open' },
  address: { v: '127.0.0.1' },
  breakLength: { v: 80 },
  maxStringLength: { v: 100 },
  maxArrayLength: { v: 10 },
  // 2.1.332: a hook decision object ({decision, reason}) reaches path.dirname at one site (a minified name the
  // inventory reads as path's); the sample makes the call a node ERR_INVALID_ARG_TYPE to compare
  reason: { v: 'why' },
};

const D = (args, more = {}) => ({ args, ...more });

const DRIVERS = {
  // ---- fs, sync
  'fs.accessSync': D(['statpath', 'int']),
  'fs.appendFileSync': D(['newpath', 'data', 'opts'], { mutates: true }),
  'fs.chmodSync': D(['path', 'mode'], { mutates: true }),
  'fs.closeSync': D(['fdany']),
  'fs.existsSync': D(['statpath']),
  'fs.fchmodSync': D(['fdany', 'mode'], { mutates: true }),
  'fs.fstatSync': D(['fdany', 'opts']),
  'fs.fsyncSync': D(['fdany']),
  'fs.ftruncateSync': D(['fdany', 'len'], { mutates: true }),
  'fs.lstatSync': D(['statpath', 'opts']),
  'fs.mkdirSync': D(['newpath', 'opts'], { mutates: true, extra: [[{ rel: 'new/sub' }, { obj: { recursive: { v: true } } }]] }),
  'fs.mkdtempSync': D(['prefix', 'opts'], { mutates: true, post: 'tmpname' }),
  'fs.openSync': D(['newpath', 'flags', 'mode'], { mutates: true, post: 'fd' }),
  'fs.opendirSync': D(['path', 'opts'], { post: 'dir' }),
  'fs.lutimesSync': D(['path', 'time', 'time'], { mutates: true }),
  'fs.utimesSync': D(['path', 'time', 'time'], { mutates: true }),
  'fs.futimesSync': D(['fdany', 'time', 'time'], { mutates: true }),
  'fs.readdirSync': D(['path', 'opts'], { post: 'sorted' }),
  'fs.statfsSync': D(['path', 'opts'], { post: 'typeof', only: ['linux'] }),
  // a FIFO path is not in READ_PATHS (opening one for reading blocks without a writer, under node too);
  // the read that cannot pread is judged on a filled pipe's descriptor instead
  'fs.readFileSync': D(['path', 'opts'], { extra: [[{ fd: 'pipe' }, { v: 'utf8' }]] }),
  'fs.readlinkSync': D(['statpath', 'opts']),
  'fs.readSync': D(['fdr', 'buffer', 'offset', 'length', 'position'], { post: 'readsync' }),
  'fs.realpathSync': D(['statpath', 'opts']),
  'fs.renameSync': D(['path', 'dest'], { mutates: true }),
  'fs.rmdirSync': D(['path', 'opts'], { mutates: true }),
  'fs.rmSync': D(['path', 'opts'], { mutates: true }),
  'fs.statSync': D(['statpath', 'opts']),
  // 2.1.332 (re-measured at the pin bump, 2026-11-25): target, then the link to create
  'fs.symlinkSync': D(['statpath', 'newpath'], { mutates: true }),
  'fs.unlinkSync': D(['path'], { mutates: true }),
  'fs.writeFileSync': D(['newpath', 'data', 'opts'], { mutates: true }),
  'fs.writeSync': D(['fdw', 'data', 'position'], { mutates: true }),
  // ---- fs, callback
  'fs.fchmod': D(['fdany', 'mode'], { mutates: true }),
  'fs.fstat': D(['fdany', 'opts']),
  'fs.readFile': D(['path', 'opts']),
  'fs.stat': D(['statpath', 'opts']),
  // 2.1.330 calls these (it no longer calls fs.unlink or fs.writeFile, which were driven here at 2.1.283)
  'fs.close': D(['fdany']),
  'fs.open': D(['newpath', 'flags', 'mode'], { mutates: true, post: 'fd' }),
  'fs.read': D(['fdr', 'buffer', 'offset', 'length', 'position']),
  'fs.realpath': D(['statpath', 'opts']),
  'fs.utimes': D(['path', 'time', 'time'], { mutates: true }),
  'fs.mkdir': D(['newpath', 'opts'], { mutates: true, extra: [[{ rel: 'new/sub' }, { obj: { recursive: { v: true } } }]] }),
  'fs.rmdir': D(['path', 'opts'], { mutates: true }),
  'fs.write': D(['fdw', 'data', 'position'], { mutates: true }),
  'fs.createReadStream': D(['path', 'opts'], { post: 'readstream', style: 'sync' }),
  'fs.createWriteStream': D(['newpath', 'opts'], { post: 'writestream', style: 'sync', mutates: true }),
  // ---- fs/promises
  'fs/promises.access': D(['statpath', 'int']),
  'fs/promises.appendFile': D(['newpath', 'data', 'opts'], { mutates: true }),
  'fs/promises.chmod': D(['path', 'mode'], { mutates: true }),
  'fs/promises.copyFile': D(['path', 'dest', 'int'], { mutates: true }),
  'fs/promises.link': D(['path', 'dest'], { mutates: true }),
  'fs/promises.lstat': D(['statpath', 'opts']),
  'fs/promises.lutimes': D(['path', 'time', 'time'], { mutates: true }),
  'fs/promises.mkdir': D(['newpath', 'opts'], { mutates: true, extra: [[{ rel: 'new/sub' }, { obj: { recursive: { v: true } } }]] }),
  'fs/promises.mkdtemp': D(['prefix', 'opts'], { mutates: true, post: 'tmpname' }),
  'fs/promises.open': D(['newpath', 'flags', 'mode'], { mutates: true, post: 'filehandle' }),
  'fs/promises.opendir': D(['path', 'opts'], { post: 'dir' }),
  'fs/promises.readdir': D(['path', 'opts'], { post: 'sorted' }),
  'fs/promises.readFile': D(['path', 'opts']),
  'fs/promises.readlink': D(['statpath', 'opts']),
  'fs/promises.realpath': D(['statpath', 'opts']),
  'fs/promises.rename': D(['path', 'dest'], { mutates: true }),
  'fs/promises.rm': D(['path', 'opts'], { mutates: true }),
  'fs/promises.rmdir': D(['path', 'opts'], { mutates: true }),
  'fs/promises.stat': D(['statpath', 'opts']),
  'fs/promises.statfs': D(['path', 'opts'], { post: 'typeof' }),
  'fs/promises.symlink': D(['target', 'dest', 'any'], { mutates: true }),
  'fs/promises.unlink': D(['path'], { mutates: true }),
  'fs/promises.utimes': D(['path', 'time', 'time'], { mutates: true }),
  'fs/promises.chown': D(['path', 'ugid', 'ugid'], { mutates: true }),
  'fs/promises.writeFile': D(['newpath', 'data', 'opts'], { mutates: true }),
  // ---- os (no arguments; volatile answers are judged by type or sign)
  'os.arch': D([]),
  'os.availableParallelism': D([], { post: 'sign' }),
  'os.freemem': D([], { post: 'sign' }),
  // run under a deliberate nice (run.cjs DIFF_NICE), so a constant cannot match; and a pid that is no process
  'os.getPriority': D(['int'], { extra: [[{ v: 2147483646 }]] }),
  'os.homedir': D([]),
  'os.hostname': D([]),
  'os.loadavg': D([], { post: 'typeof' }),
  'os.networkInterfaces': D([], { post: 'typeof' }),
  'os.platform': D([]),
  'os.release': D([]),
  'os.tmpdir': D([]),
  'os.totalmem': D([]),
  'os.type': D([]),
  'os.uptime': D([], { post: 'sign' }),
  'os.userInfo': D(['opts']),
  'os.version': D([]),
  'os.endianness': D([]),
  'os.machine': D([]),
  // ---- path (property-driven: every sample string, in every position the carve fills)
  'path.basename': D(['pathstr', 'ext'], { extra: [[{ undef: true }], [{ v: 42 }]] }),
  'path.dirname': D(['pathstr'], { extra: [[{ undef: true }]] }),
  'path.extname': D(['pathstr']),
  'path.isAbsolute': D(['pathstr']),
  'path.join': D(['pathstr', 'pathstr', 'pathstr', 'pathstr'], { cap: 120, extra: [[{ undef: true }, { v: 'x' }], []] }),
  'path.normalize': D(['pathstr']),
  'path.parse': D(['pathstr']),
  'path.relative': D(['pathstr', 'pathstr']),
  'path.resolve': D(['pathstr', 'pathstr', 'pathstr'], { cap: 120, extra: [[{ undef: true }, { v: '..' }]] }),
  // ---- process
  'process.cwd': D([]),
  // ---- util
  // ---- buffer: 2.1.330 imports isAscii (`import{isAscii as X}from"buffer"`, and the JSONL reader's
  // `te.isAscii(e)`), and its carve now names isUtf8 too
  'buffer.isAscii': D(['bytes'], { extra: [[{ v: 'not bytes' }], [{ v: null }]] }),
  'buffer.isUtf8': D(['bytes'], { extra: [[{ v: 'not bytes' }], [{ v: null }]] }),
  // ---- stream
  'stream.Duplex': D(['opts'], { style: 'new', post: 'typeof' }),
  'util.format': D(['fmt', 'fmtarg', 'fmtarg'], { cap: 80 }),
  'util.formatWithOptions': D(['opts', 'fmt', 'fmtarg'], { extra: [[{ obj: { colors: { v: false } } }, { v: '%s %o' }, { v: 'a' }, { obj: { b: { v: 1 } } }]] }),
  'util.getSystemErrorName': D(['errno']),
  'util.inspect': D(['value', 'opts']),
  'util.isDeepStrictEqual': D(['value', 'value'], { cap: 60 }),
  'util.stripVTControlCharacters': D(['vtstr']),
  // ---- net
  'net.isIP': D(['ip']),
  'net.isIPv4': D(['ip']),
  'net.isIPv6': D(['ip']),
  'net.createServer': D(['opts'], { post: 'close' }),
  // ---- tty
  'tty.isatty': D(['fd0']),
  // ---- zlib
  'zlib.gzipSync': D(['data', 'opts'], { post: 'gzip' }),
  'zlib.deflateSync': D(['data', 'opts'], { post: 'deflate' }),
  'zlib.deflateRawSync': D(['data', 'opts'], { post: 'deflateraw' }),
  // 2.1.332: reached as Bun.hash.crc32 (libexec/bun-shim.cjs hands it to zlib.crc32)
  'zlib.crc32': D(['data']),
  'zlib.inflateRawSync': D(['data', 'opts'], { extra: [[{ buf: '4b494c4ae40200' }]] }),
};

// Inventoried APIs the table does not drive yet, each with WHY. A reason is a promise to a reader,
// not a pass: the gate lists these by name on every run.
const UNCOVERED = {
  'child_process.exec': 'callback with a child; a scenario driver is not written yet',
  'child_process.execFile': 'callback with a child; a scenario driver is not written yet',
  // darwin's carve calls it and linux's does not (2.1.337: CI's linux node-shim-oracle found it listed and not called)
  'child_process.execFileSync': { why: 'spawns; a scenario driver is not written yet (node-shim-child-process.test.cjs judges it by hand)', only: ['darwin'] },
  'child_process.execSync': 'spawns through a shell; a scenario driver is not written yet',
  'child_process.spawn': 'returns a live ChildProcess; a scenario driver is not written yet (node-shim-child-process.test.cjs judges it by hand)',
  'child_process.spawnSync': 'spawns; a scenario driver is not written yet (node-shim-child-process.test.cjs judges it by hand)',
  'events.once': 'needs an emitter; a scenario driver is not written yet',
  'events.setMaxListeners': 'needs an emitter or signal; a scenario driver is not written yet',
  'fs.watch': 'event-driven; a scenario driver is not written yet (node-shim-fs-watch.test.cjs judges it by hand)',
  'fs.watchFile': 'event-driven polling; a scenario driver is not written yet',
  'fs.unwatchFile': 'pairs with watchFile; a scenario driver is not written yet',
  'net.connect': 'needs a peer; a scenario driver is not written yet (node-shim-net-client.test.cjs judges it by hand)',
  'net.createConnection': 'needs a peer; a scenario driver is not written yet (node-shim-net-client.test.cjs judges it by hand)',
  'os.setPriority': 'changes the scheduling of the running process (judged instead by test/shim/node-shim-os-priority.test.cjs, under nice)',
  'stream.finished': 'needs a stream; a scenario driver is not written yet (node-shim-stream-finished.test.cjs judges it by hand)',
  'stream.PassThrough': 'a class; a scenario driver is not written yet (node-shim-stream.test.cjs judges it by hand)',
  'stream.pipeline': 'needs streams; a scenario driver is not written yet',
  'stream.Readable': 'a class; a scenario driver is not written yet (node-shim-stream.test.cjs judges it by hand)',
  'stream.Transform': 'a class; a scenario driver is not written yet',
  'stream.Writable': 'a class; a scenario driver is not written yet (2.1.332 subclasses it once; node-shim-stream.test.cjs judges it by hand)',
  // the win32 carve never calls it (ci 47978115857: "listed UNCOVERED but the carve no longer calls it")
  'tty.ReadStream': { why: 'needs a terminal; node-shim-tty.test.cjs judges it under a pty', only: ['darwin', 'linux'] },
  'util.deprecate': 'its warning is process-global; a scenario driver is not written yet',
  'util.inherits': 'a class wiring helper; a scenario driver is not written yet',
  'util.promisify': 'wraps a callback API; a scenario driver is not written yet',
  'zlib.createBrotliDecompress': 'absent from the shim (test/shim-surface/golden.json layer 2)',
  'zlib.createGunzip': 'a stream; a scenario driver is not written yet',
  'zlib.createGzip': 'a stream; a scenario driver is not written yet',
  'zlib.createInflate': 'a stream; a scenario driver is not written yet',
  'zlib.createInflateRaw': 'a stream; a scenario driver is not written yet',
  'zlib.createUnzip': 'a stream; a scenario driver is not written yet',
  'zlib.createZstdDecompress': 'absent from the shim (test/shim-surface/golden.json layer 2)',
};

// What each kind of description (a driver's `post`, a value's VALUE_POST, plan.cjs's own) compares: 'value', the answer or
// its effect, or 'shape', only what kind of thing the answer is (its type, its sign, its member names, its class). A
// case judged by shape can show a divergence but never that the API behaves as node's (presence is not behavior), so an
// API whose equal cases are all shape has no fidelity cell (judge.cjs). plan.cjs makes a kind missing here a finding.
const POST_KINDS = {
  typeof: 'shape', sign: 'shape', keys: 'shape', close: 'shape',
  show: 'value', readsync: 'value', tmpname: 'value', gzip: 'value', deflate: 'value', deflateraw: 'value', fd: 'value',
  filehandle: 'value', readstream: 'value', writestream: 'value', dir: 'value', sorted: 'value', timeless: 'value',
};

// Values (non-function exports) the carve reads, and how each is described when it is volatile or
// runtime-specific by nature (the executable's path, the pid, the argv): by its type only.
const VALUE_POST = {
  'process.pid': 'sign',
  'process.argv': 'typeof',
  'process.execArgv': 'typeof',
  'process.execPath': 'typeof',
  'process.env': 'typeof',
  'process.stdout': 'typeof',
  'process.stderr': 'typeof',
  'process.stdin': 'typeof',
  'process.versions': 'typeof',
  'process.exitCode': 'show',
  // Seen since the scan binds the GLOBAL process (2026-11-22). title is the executable's path (as execPath);
  // version is the host's own node version on the reference side, so only its type is comparable.
  'process.title': 'typeof',
  'process.version': 'typeof',
  'fs.promises': 'keys',
  'path.win32': 'keys',
  'path.posix': 'keys',
  'util.types': 'keys',
};

// /proc/self/<entry> describes the process that READS it, and the two sides are different processes. Every entry
// a carve literal names is classified here, by its first component ('' is /proc/self itself):
//   'own'  the reader's own state (its fds, counters, memory, executable, argv): judged by type only, as process.pid is
//   'same' the same answer for both children of one runner (mounts, cgroup, namespace): judged exactly
// CI 45381323279: /proc/self/io (rchar, syscr: this process's I/O so far) was judged exactly and differed, as it must,
// on the first linux run that planned it. An entry not listed is a plan finding, so the next one is decided, not met.
const PROC_SELF = {
  '': 'own', fd: 'own', fdinfo: 'own', io: 'own', stat: 'own', statm: 'own', status: 'own', smaps: 'own',
  smaps_rollup: 'own', sched: 'own', schedstat: 'own', task: 'own', auxv: 'own', exe: 'own', cmdline: 'own',
  environ: 'own', uid_map: 'same', limits: 'same', cgroup: 'same', mountinfo: 'same', mounts: 'same', ns: 'same', timerslack_ns: 'same',
};

// Every other absolute path a carve literal names: 'same' (a fixed fact of the machine, judged exactly), 'times' (the
// same but for its times, which any other process's use moves: judged exactly without them) or 'volatile' (changes
// between two reads moments apart, judged by type). node's own two runs check every 'same' and 'times' claim on every
// run (plan.cjs misclassified). Filled from what the carves plan; an unlisted path is a
// plan finding.
const ABS_PATHS = {
  // The darwin and linux carves of 2.1.330, 2026-11-24. Facts of the machine, read twice moments apart: the same.
  '/': 'same',
  '/.dockerenv': 'same',
  '/Applications': 'same',
  // Every write anywhere on the machine moves its mtime and ctime (the misclassified ratchet's first local run).
  '/dev/null': 'times',
  '/etc/auto_master': 'same',
  '/etc/localtime': 'same',
  '/etc/machine-id': 'same',
  '/etc/os-release': 'same',
  '/etc/resolv.conf': 'same',
  '/etc/ssh/ssh_config.d': 'same',
  '/home': 'same',
  '/Library/Developer/CommandLineTools': 'same',
  '/mnt/c/Users': 'same',
  '/net': 'same',
  '/proc/sys/fs/binfmt_misc/WSLInterop': 'same',
  '/proc/sys/kernel/overflowuid': 'same',
  '/proc/version': 'same',
  '/run/.containerenv': 'same',
  '/sys/hypervisor/uuid': 'same',
  '/Users': 'same',
  '/var/db/xcode_select_link': 'same',
  // 2.1.337, 2026-12-06: the Claude desktop app's managed (MDM) preferences.
  '/Library/Managed Preferences/com.anthropic.claudefordesktop.plist': 'same',
  // The READER's own descriptors, as /proc/self/fd is (PROC_SELF 'own'): on linux it is /proc/self/fd, and its
  // stat size counts the reader's open fds (node 19, quaude 11 on CI's linux node-shim-oracle, 2026-12-06). It was
  // 'same' from one darwin measurement, where devfs happens to answer alike; the class is the reader's state.
  '/dev/fd': 'own',
  // The kernel's cumulative CPU and interrupt counters: they move between any two reads.
  '/proc/stat': 'volatile',
  // One entry per live process, and its link count with them: CI 48153459462 listed it exactly and a pid came and
  // went between the runs. ('' in PROC_SELF, /proc/self itself, is likewise the reader's pid: 'own'.)
  '/proc': 'volatile',
};

module.exports = { READ_PATHS, STAT_PATHS, SAMPLES, KEY_SAMPLES, DRIVERS, UNCOVERED, VALUE_POST, POST_KINDS, PROC_SELF, ABS_PATHS };
