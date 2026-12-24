// unameshim.c — patch 0031's test only: a host (not guest) shared object, LD_PRELOADed into Blink on a Linux host,
// whose uname() answers what the environment says, so the test can see how Blink fits a host's name into the
// guest's release. UNAMESHIM_FAIL=1: answers -1 (EFAULT). Otherwise sysname $UNAMESHIM_SYSNAME ("Linux" if unset),
// release $UNAMESHIM_RELEASE and machine $UNAMESHIM_MACHINE (empty if unset; each cut to the field's size).
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/utsname.h>

static void put(char *field, size_t size, const char *s) {
  strncpy(field, s ? s : "", size - 1);
  field[size - 1] = 0;
}

int uname(struct utsname *u) {
  const char *fail = getenv("UNAMESHIM_FAIL");
  if (fail && !strcmp(fail, "1")) {
    errno = EFAULT;
    return -1;
  }
  memset(u, 0, sizeof(*u));
  const char *sysname = getenv("UNAMESHIM_SYSNAME");
  put(u->sysname, sizeof(u->sysname), sysname ? sysname : "Linux");
  put(u->release, sizeof(u->release), getenv("UNAMESHIM_RELEASE"));
  put(u->machine, sizeof(u->machine), getenv("UNAMESHIM_MACHINE"));
  return 0;
}
