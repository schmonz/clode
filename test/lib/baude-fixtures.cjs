'use strict';
// baude-fixtures.cjs — the guests the Blink and baude tests run, by name, each built from a source in
// test/fixtures/blink/. One list, shared by the tests (which build them through compileGuest) and by
// test/lib/build-guests.cjs (which builds them all on a host that has an x86-64 compiler, for a host that has none: it
// points BAUDE_GUESTS at the result, see test/lib/baude-guest.cjs).
//   src      the source in test/fixtures/blink/
//   args     the compiler arguments between the program and the source: -static C programs, -nostdlib asm
//   musl     true: linked as upstream's claude is (dynamic, PT_INTERP `interp`, NEEDED the real musl loader)
const path = require('node:path');

const LOADER_NAME = 'ld-musl-x86_64.so.1';
const DIR = path.join(__dirname, '..', 'fixtures', 'blink');

const ASM = ['-nostdlib', '-static'];
const C = ['-static', '-O1'];
const FIXTURES = {
  'hello-static': { src: 'hello.S', args: ASM },
  'exec-static': { src: 'exec.S', args: ASM }, // execs argv[1] with argv[1..]: what the guest runs, Blink decides
  'netbsdnote-static': { src: 'netbsdnote.S', args: ASM }, // patch 0022: a Linux program with a NetBSD ABI note
  'netbsdnote-multi-static': { src: 'netbsdnote.S', args: [...ASM, '-DMULTI'] }, // a GNU ABI note, then NetBSD's
  'netbsdnote-align8-static': { src: 'netbsdnote.S', args: [...ASM, '-DALIGN8'] }, // 8-aligned: GNU property, NetBSD
  'badnote-static': { src: 'netbsdnote.S', args: [...ASM, '-DBADNOTE'] }, // its NetBSD note's descsz runs past EOF
  'freebsdnote-static': { src: 'netbsdnote.S', args: [...ASM, '-DFREEBSD'] }, // a FreeBSD ABI tag note instead
  'apenote-static': { src: 'netbsdnote.S', args: [...ASM, '-DAPE'] }, // Cosmopolitan's notes: BSDs' then APE's
  'bigmap-static': { src: 'bigmap.S', args: ASM }, // argv[1]: the byte count to map
  'cpuid-static': { src: 'cpuid.S', args: ASM },
  'blocked-static': { src: 'blocked.c', args: ['-static', '-pthread', '-O1'] },
  'dontneed-static': { src: 'dontneed.c', args: C },
  'dnlinear-static': { src: 'dnlinear.c', args: C },
  'dnfork-static': { src: 'dnfork.c', args: C },
  'dnmany-static': { src: 'dnmany.c', args: C }, // argv[1]: the mapping count (12000)
  'dntrunc-static': { src: 'dntrunc.c', args: C },
  'dnstop-static': { src: 'dnstop.c', args: C },
  'dnsplit-static': { src: 'dnsplit.c', args: C },
  'dncap-static': { src: 'dncap.c', args: C }, // patch 0039: held-file limit and checked pathname fallback
  'mugrun-static': { src: 'mugrun.c', args: C },
  'epoll-static': { src: 'epoll.c', args: C },
  'procfd-static': { src: 'procfd.c', args: C }, // patch 0028: readlink of the guest's own /proc/self/fd/N
  'preadv2-static': { src: 'preadv2.c', args: C }, // patch 0029: preadv2/pwritev2's six-argument ABI
  'procfddir-static': { src: 'procfddir.c', args: C }, // patch 0030: paths through /proc/self/fd/N/ of a directory
  'unamerel-static': { src: 'unamerel.c', args: C }, // patch 0031: uname's release names the real host
  'eventfd-static': { src: 'eventfd.c', args: [...C, '-pthread'] }, // patch 0024: eventfd2's semantics, host eventfd or not
  'futexbs-static': { src: 'futexbs.c', args: [...C, '-pthread'] },
  'sigmask-static': { src: 'sigmask.c', args: C },
  'handmask-static': { src: 'handmask.c', args: [...C, '-pthread'] }, // patch 0032: a handler waits for a signal
  'signest-static': { src: 'signest.c', args: [...C, '-pthread'] }, // patches 0032-0034: signals during a handler
  'xmmedge-static': { src: 'xmmedge.c', args: C },
  'jitretire-static': { src: 'jitretire.c', args: [...C, '-pthread'] },
  'minsd-static': { src: 'minsd.c', args: C },
  'addcf-static': { src: 'addcf.c', args: C },
  'denormal-static': { src: 'denormal.c', args: C }, // patch 0043: denormals, whatever the host started Blink with
  'popmem-static': { src: 'popmem.c', args: C }, // patch 0044: pop to an operand addressed by rsp
  'x87env-static': { src: 'x87env.c', args: C }, // patch 0045: fnstenv and fnsave across the end of a page
  'lockatomic-static': { src: 'lockatomic.c', args: [...C, '-pthread'] }, // patches 0047 to 0051: lock btc, cmpxchg8b...
  'lockfault-static': { src: 'lockfault.c', args: C }, // patches 0044, 0046, 0047, 0049, 0050, 0052: faults leave nothing
  'lockholder-static': { src: 'lockholder.c', args: [...C, '-pthread'] }, // patch 0047: a holder that's stopped, one that's dead
  'rostore-static': { src: 'rostore.c', args: [...C, '-mno-red-zone', '-msse4.1'] }, // patch 0054: stores to a read-only page
  'onepiece-static': { src: 'onepiece.c', args: [...C, '-pthread', '-msse4.1'] }, // patch 0055: aligned accesses are seen whole
  'strops-static': { src: 'strops.c', args: C }, // patch 0052: scas flags, lodsl, maskmovdqu
  'fkmt-static': { src: 'fkmt.c', args: [...C, '-pthread'] }, // patch 0056: children of a program with threads
  'linmap-static': { src: 'linmap.c', args: [...C, '-z', 'execstack'] }, // patches 0036 and 0038: direct-memory mappings
  'liftguest-static': { src: 'liftguest.c', args: [...C, '-pthread', '-no-pie', '-Wl,--build-id=sha1', '-Wl,-Ttext-segment=0x400000', '-Wl,--section-start=.liftchange=0x700000'] },
  'liftguest-high-static': { src: 'liftguest.c', args: [...C, '-pthread', '-no-pie', '-Wl,--build-id=sha1', '-Wl,-Ttext-segment=0x30000000', '-Wl,--section-start=.liftchange=0x30300000'] },
  'dnanon-static': { src: 'dnanon.c', args: C }, // patch 0037: direct-memory anonymous DONTNEED
  'faultflags-static': { src: 'faultflags.c', args: C }, // patch 0068
  'incflags-static': { src: 'incflags.c', args: [...C, '-mno-red-zone'] }, // patch 0067
  'futexkill-static': { src: 'futexkill.c', args: [...C, '-pthread'] }, // patch 0057: futexes and killed children
  'bench-static': { src: 'bench.c', args: ['-static', '-O2'] },
  'jitstage-static': { src: 'jitstage.c', args: [...C, '-pthread', '-mno-red-zone'] },
  'liftpartial-musl': { src: 'liftpartial.S', musl: true, args: ['-no-pie', '-Wl,--build-id=sha1'] },
  'hello-musl': { src: 'hello.S', musl: true },
  'hello-musl-longinterp': { src: 'hello.S', musl: true, interp: `/${'x'.repeat(400)}` },
  'logs-musl': { src: 'logs.S', musl: true },
  'argv-musl': { src: 'argv.S', musl: true },
  'pause-musl': { src: 'pause.S', musl: true },
  'exec-musl': { src: 'exec.S', musl: true },
  'crash-musl': { src: 'crash.S', musl: true },
};

// The compiler arguments that build fixture `name` to `out`. `loader`: the musl loader a musl fixture is linked
// against (a Blink build's musl/lib/ld-musl-x86_64.so.1); without one the musl fixtures cannot be built.
function fixtureArgs(name, out, loader) {
  const f = FIXTURES[name];
  if (!f) throw new Error(`no such guest fixture: ${name}`);
  const src = path.join(DIR, f.src);
  if (!f.musl) return [...f.args, '-o', out, src];
  if (!loader) throw new Error(`fixture ${name} is linked against the musl loader (${LOADER_NAME}): pass its path`);
  return ['-nostdlib', ...(f.args || []), '-o', out, src, `-Wl,-dynamic-linker,${f.interp || `/lib/${LOADER_NAME}`}`,
    '-Wl,--no-as-needed', loader];
}

module.exports = { FIXTURES, LOADER_NAME, fixtureArgs };
