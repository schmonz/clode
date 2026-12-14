/* Copyright libuv project contributors. All rights reserved.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
 * sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */

/* Cosmopolitan (APE) platform file for libuv.
 *
 * Cosmopolitan targets no single OS at compile time, so libuv builds against
 * the generic poll(2) event loop (posix-poll.c) plus this file for the few
 * facilities Cosmopolitan's libc does not provide. Where Cosmopolitan lacks a
 * portable primitive, we return an empty/absent result rather than a wrong one:
 * none of these paths is exercised by a global-DNS client such as quaude
 * (interface enumeration, and IPv6 scoped/link-local zone resolution). If a
 * consumer ever needs them, replace the stubs with a per-runtime-OS
 * implementation dispatched through Cosmopolitan's syscall layer. */

#include "uv.h"
#include "internal.h"

#include <errno.h>
#include <unistd.h>
#include <string.h>
#include <cosmo.h>
#include <sys/sysinfo.h>

/* Cosmopolitan's libc exports no interface index<->name helpers. Absent an
 * interface scope, if_nametoindex() reports "no scope" (0), which leaves
 * global and DNS-resolved addresses fully functional; only named-zone
 * link-local IPv6 (e.g. "fe80::1%eth0") loses its zone id. */
unsigned int if_nametoindex(const char* ifname) {
  (void) ifname;
  return 0;
}

char* if_indextoname(unsigned int ifindex, char* ifname) {
  (void) ifindex;
  (void) ifname;
  return NULL;
}

/* No portable interface enumeration on Cosmopolitan (no getifaddrs, no
 * SIOCGIFCONF struct). Report an empty set; uv_free_interface_addresses()
 * (common code) is a no-op on NULL. */
int uv_interface_addresses(uv_interface_address_t** addresses, int* count) {
  *addresses = NULL;
  *count = 0;
  return 0;
}

/* Misc platform-info functions the per-OS file (hurd.c/linux.c) normally
 * supplies. Cosmopolitan has no single portable source for load average, uptime,
 * or per-CPU info across its host OSes, so report empty/zero (os.loadavg() ->
 * [0,0,0], os.uptime() -> 0, os.cpus() -> []). uv_exepath uses Cosmopolitan's
 * cross-host /proc/self/exe emulation, so process.execPath works everywhere. */
void uv_loadavg(double avg[3]) {
  avg[0] = avg[1] = avg[2] = 0;
}

int uv_uptime(double* uptime) {
  *uptime = 0;
  return 0;
}

int uv_cpu_info(uv_cpu_info_t** cpu_infos, int* count) {
  *cpu_infos = NULL;
  *count = 0;
  return 0;
}

/* Total and free memory, which node's os.totalmem()/os.freemem() are (node_os.cc), and which txiki-memory-global.patch
 * asks for. Cosmopolitan's sysinfo(2) fills totalram on every host it runs on and freeram on Linux and Windows only (its
 * BSD/XNU branch reads hw.physmem alone, libc/calls/sysinfo.c at 4.0.2), so free memory is 0 there; libuv's own
 * linux.c falls back to the same call, and a failed call answers 0, as libuv's does on error. */
uint64_t uv_get_total_memory(void) {
  struct sysinfo info;
  if (sysinfo(&info) != 0)
    return 0;
  return (uint64_t) info.totalram * info.mem_unit;
}

uint64_t uv_get_free_memory(void) {
  struct sysinfo info;
  if (sysinfo(&info) != 0)
    return 0;
  return (uint64_t) info.freeram * info.mem_unit;
}

/* Available memory, the figure node's process.availableMemory() is: libuv's linux.c reads /proc/meminfo's MemAvailable
 * and falls back to free memory; cosmo has no /proc on most of its hosts, so it is free memory, as that fallback is. */
uint64_t uv_get_available_memory(void) {
  return uv_get_free_memory();
}

/* The memory limit a container or cgroup puts on this process, node's process.constrainedMemory(): 0, libuv's answer
 * where it knows of none (as on darwin), since cosmo reads no cgroup on any host. */
uint64_t uv_get_constrained_memory(void) {
  return 0;
}

/* The process's resident set, node's process.memoryUsage().rss: no call answers it on every host cosmo runs on
 * (/proc/self/statm is Linux's, task_info XNU's), so UV_ENOSYS, as libuv answers where it cannot; the engine's
 * __tjs_memory_usage then leaves rss out (txiki-process-globals.patch). */
int uv_resident_set_memory(size_t* rss) {
  (void) rss;
  return UV_ENOSYS;
}

int uv_exepath(char* buffer, size_t* size) {
  if (buffer == NULL || size == NULL || *size == 0)
    return UV_EINVAL;
  /* Cosmopolitan resolves the running APE's absolute path per host OS; use it
   * (readlink("/proc/self/exe") is not portable across cosmo's host OSes). */
  const char* exe = GetProgramExecutableName();
  if (exe == NULL || exe[0] == '\0')
    return UV_ENOENT;
  size_t n = strlen(exe);
  if (n >= *size)
    n = *size - 1;
  memcpy(buffer, exe, n);
  buffer[n] = '\0';
  *size = n;
  return 0;
}

/* Translate a POSITIVE system errno to libuv fixed UV_E* codes. Under cosmo
 * the enum uses fixed -40xx values (errno macros are runtime symbols), but
 * syscalls set the runtime errno; without this libuv returns -runtime_errno
 * which uv_err_name/uv_strerror cannot name, so the node-shim e.code checks
 * (e.g. ENOENT for a missing spawn binary) fail. Map at the UV__ERR boundary. */
int uv__translate_sys_errno(int e) {
  if (e <= 0) return e;
#ifdef E2BIG
  if (e == E2BIG) return UV_E2BIG;
#endif
#ifdef EACCES
  if (e == EACCES) return UV_EACCES;
#endif
#ifdef EADDRINUSE
  if (e == EADDRINUSE) return UV_EADDRINUSE;
#endif
#ifdef EADDRNOTAVAIL
  if (e == EADDRNOTAVAIL) return UV_EADDRNOTAVAIL;
#endif
#ifdef EAFNOSUPPORT
  if (e == EAFNOSUPPORT) return UV_EAFNOSUPPORT;
#endif
#ifdef EAGAIN
  if (e == EAGAIN) return UV_EAGAIN;
#endif
#ifdef EALREADY
  if (e == EALREADY) return UV_EALREADY;
#endif
#ifdef EBADF
  if (e == EBADF) return UV_EBADF;
#endif
#ifdef EBUSY
  if (e == EBUSY) return UV_EBUSY;
#endif
#ifdef ECANCELED
  if (e == ECANCELED) return UV_ECANCELED;
#endif
#ifdef ECHARSET
  if (e == ECHARSET) return UV_ECHARSET;
#endif
#ifdef ECONNABORTED
  if (e == ECONNABORTED) return UV_ECONNABORTED;
#endif
#ifdef ECONNREFUSED
  if (e == ECONNREFUSED) return UV_ECONNREFUSED;
#endif
#ifdef ECONNRESET
  if (e == ECONNRESET) return UV_ECONNRESET;
#endif
#ifdef EDESTADDRREQ
  if (e == EDESTADDRREQ) return UV_EDESTADDRREQ;
#endif
#ifdef EEXIST
  if (e == EEXIST) return UV_EEXIST;
#endif
#ifdef EFAULT
  if (e == EFAULT) return UV_EFAULT;
#endif
#ifdef EFBIG
  if (e == EFBIG) return UV_EFBIG;
#endif
#ifdef EFTYPE
  if (e == EFTYPE) return UV_EFTYPE;
#endif
#ifdef EHOSTDOWN
  if (e == EHOSTDOWN) return UV_EHOSTDOWN;
#endif
#ifdef EHOSTUNREACH
  if (e == EHOSTUNREACH) return UV_EHOSTUNREACH;
#endif
#ifdef EILSEQ
  if (e == EILSEQ) return UV_EILSEQ;
#endif
#ifdef EINTR
  if (e == EINTR) return UV_EINTR;
#endif
#ifdef EINVAL
  if (e == EINVAL) return UV_EINVAL;
#endif
#ifdef EIO
  if (e == EIO) return UV_EIO;
#endif
#ifdef EISCONN
  if (e == EISCONN) return UV_EISCONN;
#endif
#ifdef EISDIR
  if (e == EISDIR) return UV_EISDIR;
#endif
#ifdef ELOOP
  if (e == ELOOP) return UV_ELOOP;
#endif
#ifdef EMFILE
  if (e == EMFILE) return UV_EMFILE;
#endif
#ifdef EMLINK
  if (e == EMLINK) return UV_EMLINK;
#endif
#ifdef EMSGSIZE
  if (e == EMSGSIZE) return UV_EMSGSIZE;
#endif
#ifdef ENAMETOOLONG
  if (e == ENAMETOOLONG) return UV_ENAMETOOLONG;
#endif
#ifdef ENETDOWN
  if (e == ENETDOWN) return UV_ENETDOWN;
#endif
#ifdef ENETUNREACH
  if (e == ENETUNREACH) return UV_ENETUNREACH;
#endif
#ifdef ENFILE
  if (e == ENFILE) return UV_ENFILE;
#endif
#ifdef ENOBUFS
  if (e == ENOBUFS) return UV_ENOBUFS;
#endif
#ifdef ENODATA
  if (e == ENODATA) return UV_ENODATA;
#endif
#ifdef ENODEV
  if (e == ENODEV) return UV_ENODEV;
#endif
#ifdef ENOENT
  if (e == ENOENT) return UV_ENOENT;
#endif
#ifdef ENOEXEC
  if (e == ENOEXEC) return UV_ENOEXEC;
#endif
#ifdef ENOMEM
  if (e == ENOMEM) return UV_ENOMEM;
#endif
#ifdef ENONET
  if (e == ENONET) return UV_ENONET;
#endif
#ifdef ENOPROTOOPT
  if (e == ENOPROTOOPT) return UV_ENOPROTOOPT;
#endif
#ifdef ENOSPC
  if (e == ENOSPC) return UV_ENOSPC;
#endif
#ifdef ENOSYS
  if (e == ENOSYS) return UV_ENOSYS;
#endif
#ifdef ENOTCONN
  if (e == ENOTCONN) return UV_ENOTCONN;
#endif
#ifdef ENOTDIR
  if (e == ENOTDIR) return UV_ENOTDIR;
#endif
#ifdef ENOTEMPTY
  if (e == ENOTEMPTY) return UV_ENOTEMPTY;
#endif
#ifdef ENOTSOCK
  if (e == ENOTSOCK) return UV_ENOTSOCK;
#endif
#ifdef ENOTSUP
  if (e == ENOTSUP) return UV_ENOTSUP;
#endif
#ifdef ENOTTY
  if (e == ENOTTY) return UV_ENOTTY;
#endif
#ifdef ENXIO
  if (e == ENXIO) return UV_ENXIO;
#endif
#ifdef EOVERFLOW
  if (e == EOVERFLOW) return UV_EOVERFLOW;
#endif
#ifdef EPERM
  if (e == EPERM) return UV_EPERM;
#endif
#ifdef EPIPE
  if (e == EPIPE) return UV_EPIPE;
#endif
#ifdef EPROTO
  if (e == EPROTO) return UV_EPROTO;
#endif
#ifdef EPROTONOSUPPORT
  if (e == EPROTONOSUPPORT) return UV_EPROTONOSUPPORT;
#endif
#ifdef EPROTOTYPE
  if (e == EPROTOTYPE) return UV_EPROTOTYPE;
#endif
#ifdef ERANGE
  if (e == ERANGE) return UV_ERANGE;
#endif
#ifdef EREMOTEIO
  if (e == EREMOTEIO) return UV_EREMOTEIO;
#endif
#ifdef EROFS
  if (e == EROFS) return UV_EROFS;
#endif
#ifdef ESHUTDOWN
  if (e == ESHUTDOWN) return UV_ESHUTDOWN;
#endif
#ifdef ESOCKTNOSUPPORT
  if (e == ESOCKTNOSUPPORT) return UV_ESOCKTNOSUPPORT;
#endif
#ifdef ESPIPE
  if (e == ESPIPE) return UV_ESPIPE;
#endif
#ifdef ESRCH
  if (e == ESRCH) return UV_ESRCH;
#endif
#ifdef ETIMEDOUT
  if (e == ETIMEDOUT) return UV_ETIMEDOUT;
#endif
#ifdef ETXTBSY
  if (e == ETXTBSY) return UV_ETXTBSY;
#endif
#ifdef EUNATCH
  if (e == EUNATCH) return UV_EUNATCH;
#endif
#ifdef EXDEV
  if (e == EXDEV) return UV_EXDEV;
#endif
  return -e;
}
