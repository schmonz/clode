// dazshim.c — patch 0043's test only: a host (not guest) shared object, LD_PRELOADed into Blink on a Linux host, which
// starts the process with denormals taken as zero and flushed to zero, as NetBSD 11.0_RC2 does in some arm64 VMs. It
// makes the file $DAZSHIM_LOADED, since a static Blink, or one that LD_PRELOAD is dropped for, never loads it, and then
// a test that passes says nothing.
#include <fcntl.h>
#include <stdlib.h>
#include <unistd.h>
static void loaded(void) {
  const char *f = getenv("DAZSHIM_LOADED");
  if (f) close(open(f, O_WRONLY | O_CREAT, 0600));
}
#if defined(__x86_64__)
#include <xmmintrin.h>
__attribute__((constructor)) static void f(void) { loaded(); _mm_setcsr(_mm_getcsr() | 0x8040); }
#elif defined(__aarch64__)
__attribute__((constructor)) static void f(void) { loaded(); asm volatile("msr fpcr, %0" :: "r"(1ul << 24)); }
#endif
