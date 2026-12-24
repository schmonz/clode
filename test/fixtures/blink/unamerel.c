// unamerel.c — patch 0031: what uname(2) tells the guest. Prints "sysname=", "release=" and "machine=" lines, each
// the field as the kernel (or Blink) wrote it, and "release-len=" the release's length in bytes. A raw syscall, so no
// libc decides what the program sees. Exits 1 if uname fails.
#include <stdio.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <unistd.h>

int main(void) {
  struct utsname u;
  memset(&u, 0, sizeof(u));
  if (syscall(SYS_uname, &u) != 0) {
    perror("uname");
    return 1;
  }
  printf("sysname=%s\nrelease=%s\nmachine=%s\nrelease-len=%zu\n", u.sysname, u.release, u.machine,
         strnlen(u.release, sizeof(u.release)));
  return 0;
}
