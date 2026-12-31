'use strict';
// THE PROVIDER-PLATFORM GATE — "was this graph carved from a binary for the target
// we are building?"
//
// Bun constant-folds `process.platform` at carve time, so a provider binary does not
// produce a portable graph: it produces a graph for ITS OWN platform, with every other
// platform's branches dead-coded away. A darwin quaude blobulated from a linux carve is not
// "mostly right" — upstream's entire macOS credential store is simply absent from it.
//
// That shipped. The 2026-08-27 quaude contained ZERO of the three markers a darwin carve
// always carries (`[keychain] read failed`, `[keychain] readAsync failed`, `exceeds
// security -i stdin limit`), so it could not read the login Keychain, fell back to a
// stale ~/.claude/.credentials.json, and failed every turn with `401 OAuth access token
// has been revoked`. --version, --help, the mock PONG smoke and the CI matrix were all
// green on it, because none of them reads a credential.
//
// The mechanism that allowed it: clode-extract.cjs keys its cache on the VERSION alone
// (`~/.cache/clode/2.1.243/`) and guards reuse with the EXTRACTOR's signature. Neither
// encodes the provider's platform, so extracting a linux provider for version X silently
// poisons every later darwin build of X. Same bug class as the templates cache key that
// shipped a sha256 mismatch — a key missing a dimension that changes the content.
//
// Two layers, same doctrine as test/build/extract-bundle-format.test.cjs:
//
//   1. SELF-CONTAINED (always runs): synthetic executable headers prove the detector
//      names each platform from the bytes rather than from a filename or the host.
//
//   2. REAL PROVIDER (skips when absent): the provider this checkout would actually
//      build against must report THIS host's platform. On a mac that is 'darwin'; if it
//      says otherwise, the cache is poisoned and a build from it would ship the defect
//      above.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ex = require('../../libexec/extract-claude-js.cjs');

// Real first bytes of each container. Mach-O 64 little-endian (arm64/x86_64 macOS),
// ELF with its OSABI byte at e_ident[7], and PE/COFF's 'MZ'. Kept as literal bytes so
// the test asserts on the WIRE format, not on a constant the implementation also uses.
const HEADERS = {
  'macho64-le':   { bytes: [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01], want: 'darwin' },
  'macho64-be':   { bytes: [0xfe, 0xed, 0xfa, 0xcf, 0x00, 0x00, 0x00, 0x12], want: 'darwin' },
  'macho-fat':    { bytes: [0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02], want: 'darwin' },
  'elf-sysv':     { bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00], want: 'linux' },
  'elf-linux':    { bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x03], want: 'linux' },
  'elf-freebsd':  { bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x09], want: 'freebsd' },
  'elf-openbsd':  { bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x0c], want: 'openbsd' },
  'elf-netbsd':   { bytes: [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x02], want: 'netbsd' },
  'pe':           { bytes: [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00], want: 'win32' },
};

test('providerPlatformOf names the platform from the container bytes', () => {
  assert.strictEqual(typeof ex.providerPlatformOf, 'function',
    'extract-claude-js.cjs must export providerPlatformOf(binpath)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provplat-'));
  try {
    for (const [name, { bytes, want }] of Object.entries(HEADERS)) {
      // Pad past any plausible header read so a short-file guard cannot pass by accident.
      const buf = Buffer.concat([Buffer.from(bytes), Buffer.alloc(4096, 0)]);
      const p = path.join(dir, name);
      fs.writeFileSync(p, buf);
      assert.strictEqual(ex.providerPlatformOf(p), want, `${name} should detect as ${want}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('providerPlatformOf refuses to guess at an unrecognized container', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provplat-'));
  try {
    const p = path.join(dir, 'not-an-executable');
    fs.writeFileSync(p, Buffer.alloc(4096, 0x41));
    // NOT the host's platform, and NOT a throw: an honest null the caller can refuse on.
    // Defaulting to the host is exactly how a linux carve passes for darwin.
    assert.strictEqual(ex.providerPlatformOf(p), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// LAYER 2 — the provider this checkout would really build from.
function resolveProvider() {
  if (process.env.CLODE_CLAUDE_BIN && fs.existsSync(process.env.CLODE_CLAUDE_BIN)) {
    return process.env.CLODE_CLAUDE_BIN;
  }
  // a CI job's installed pinned native (scripts/probe/record-provider.mjs), which the suite rows have and never looked at
  if (process.env.CLODE_PROVIDER_RECORDED_PATH && fs.existsSync(process.env.CLODE_PROVIDER_RECORDED_PATH)) {
    return process.env.CLODE_PROVIDER_RECORDED_PATH;
  }
  const vdir = process.env.CLODE_TEST_NATIVE_VERSIONS || path.join(os.homedir(), '.local', 'share', 'claude', 'versions');
  if (!fs.existsSync(vdir)) return null;
  const found = fs.readdirSync(vdir)
    .map((n) => path.join(vdir, n))
    .filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } })
    .sort();
  return found.length ? found[found.length - 1] : null;
}

test('the real provider carves for THIS host, not another platform', (t) => {
  const bin = resolveProvider();
  if (!bin) return t.skip('no provider binary resolved (set CLODE_CLAUDE_BIN)');
  const got = ex.providerPlatformOf(bin);
  assert.strictEqual(got, process.platform,
    `provider ${bin} is a ${got} binary but this host is ${process.platform} — `
    + 'a graph carved from it would have this platform\'s branches dead-coded away');
});

// THE HEADER A MINIMISED PROVIDER CARRIES (containerHeader, which scripts/probe/make-min-provider.cjs
// prefixes its output with) must answer platform AND arch as the whole container does. A PE's
// Machine sits at e_lfanew + 4, past the first 64 bytes (upstream's claude.exe: e_lfanew 0x78), and
// a 64-byte prefix carried 'win32' but not 'x64': windows-latest read 'unknown' for its minimised
// x64 provider (CI 44443821699, RG-VERSION-SIMD). Built from test/fixtures/binfmt.cjs, so the
// containers are whole, real-shaped executables, the fixture's PE signature at 0x80.
test('containerHeader carries the platform and the arch of every container, a PE\'s Machine included', () => {
  const bf = require('../fixtures/binfmt.cjs');
  const cases = [
    ['pe-x64', bf.pe({ machine: 0x8664 }), 'win32', 'x64'],
    ['pe-arm64', bf.pe({ machine: 0xaa64 }), 'win32', 'arm64'],
    ['elf-x64', bf.elf({ machine: 62 }), 'linux', 'x64'],
    ['elf-arm64', bf.elf({ machine: 0xb7 }), 'linux', 'arm64'],
    ['macho-arm64', bf.macho({ cputype: bf.CPU_ARM64 }), 'darwin', 'arm64'],
    ['macho-x64', bf.macho({ cputype: bf.CPU_X86_64 }), 'darwin', 'x64'],
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provhdr-'));
  try {
    for (const [name, whole, plat, arch] of cases) {
      const full = path.join(dir, name), min = path.join(dir, `${name}-min`);
      fs.writeFileSync(full, whole);
      // what make-min-provider writes: the header, then bytes that are no header at all
      fs.writeFileSync(min, Buffer.concat([ex.containerHeader(whole), Buffer.from('// @bun @bytecode\n'.repeat(64))]));
      assert.deepStrictEqual([ex.providerPlatformOf(full), ex.providerArchOf(full)], [plat, arch], `${name}: the fixture itself`);
      assert.deepStrictEqual([ex.providerPlatformOf(min), ex.providerArchOf(min)], [plat, arch], `${name}: its carried header`);
    }
    // the control: the 64-byte prefix the minimiser used to carry loses a PE's arch, and only a PE's
    const short = path.join(dir, 'pe-64');
    fs.writeFileSync(short, Buffer.concat([bf.pe({ machine: 0x8664 }).subarray(0, 64), Buffer.from('// @bun @bytecode\n'.repeat(64))]));
    assert.deepStrictEqual([ex.providerPlatformOf(short), ex.providerArchOf(short)], ['win32', null]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// THE BUN A PROVIDER WAS BUILT WITH (providerBunOf) rides the same prefix (providerFactsHeader): native answers Bun.version
// and Bun.revision from it, and the shim answers what the carve's prelude hands it. The minimiser carried the header but
// not the banner, so every CI-built quaude answered a hand-written 1.4.0 (2026-12-07).
test('providerFactsHeader carries the Bun banner and full revision; the bare container header does not', () => {
  const bf = require('../fixtures/binfmt.cjs');
  const rev = '1ed812db0cf79f27b4196b0cfc59aacf93d349d9';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-provbun-'));
  try {
    const whole = Buffer.concat([bf.elf({ machine: 62 }), Buffer.alloc(9 << 20, 0x2e),
      Buffer.from(`Bun v1.4.6 (1ed812db0)\0...${rev}\0`, 'latin1')]);
    const full = path.join(dir, 'elf'), min = path.join(dir, 'elf-min'), bare = path.join(dir, 'elf-bare');
    fs.writeFileSync(full, whole);
    const want = { platform: 'linux', arch: 'x64', bun: { version: '1.4.6', revision: rev } };
    assert.deepStrictEqual(ex.providerFacts(full), want, 'the fixture itself (its banner past the first 8 MB chunk)');
    fs.writeFileSync(min, Buffer.concat([ex.providerFactsHeader(full), Buffer.from('// @bun @bytecode\n'.repeat(64))]));
    assert.deepStrictEqual(ex.providerFacts(min), want, 'its carried prefix');
    // the control: what the minimiser carried before, the container header alone
    fs.writeFileSync(bare, Buffer.concat([ex.containerHeader(whole), Buffer.from('// @bun @bytecode\n'.repeat(64))]));
    assert.strictEqual(ex.providerFacts(bare).bun, null);
    // a banner split across two scan chunks is still found
    const across = path.join(dir, 'across');
    const pad = (8 << 20) - 10;
    fs.writeFileSync(across, Buffer.concat([Buffer.alloc(pad, 0x2e), Buffer.from(`Bun v1.4.6 (1ed812db0)\0${rev}`, 'latin1')]));
    assert.deepStrictEqual(ex.providerBunOf(across), want.bun);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preludeFor puts the provider\'s Bun ahead of the PRELUDE, and bun-shim answers it as Bun.version, Bun.revision and process.versions.bun', () => {
  const bun = { version: '9.8.7', revision: 'abcdef0123456789abcdef0123456789abcdef01' };
  const prelude = ex.preludeFor(bun);
  assert.ok(prelude.endsWith(ex.PRELUDE) && prelude.startsWith('globalThis.__clodeProviderBun = '), prelude.slice(0, 120));
  const code = `${prelude.slice(0, prelude.length - ex.PRELUDE.length)}const B = require(process.argv[1]);`
    + 'process.stdout.write(JSON.stringify([B.version, B.revision, process.versions.bun]))';
  const r = require('node:child_process').spawnSync(process.execPath, ['-e', code, path.join(__dirname, '../..', 'libexec', 'bun-shim.cjs')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout), [bun.version, bun.revision, bun.version]);
});
