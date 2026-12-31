/* argv0-exec DIR ARGV0 FILE [ARG...]: chdir(DIR), then execv(FILE) with argv[0] set to ARGV0. A HOST program (not
 * a Blink guest), built by test/runtimes/blink/baude-unpack.test.cjs with the host's cc: it runs a baude, or plain Blink, under an
 * argv[0] and a start directory of the test's choosing, inside a chroot without /proc as well as outside one.
 * Exits 126 with a message when chdir or execv fails. */
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  char *file;
  if (argc < 4) {
    fprintf(stderr, "usage: argv0-exec DIR ARGV0 FILE [ARG...]\n");
    return 126;
  }
  if (chdir(argv[1])) {
    fprintf(stderr, "argv0-exec: chdir %s: %s\n", argv[1], strerror(errno));
    return 126;
  }
  file = argv[3];
  argv[3] = argv[2]; /* argv + 3 is now ARGV0 ARG... */
  execv(file, argv + 3);
  fprintf(stderr, "argv0-exec: execv %s: %s\n", file, strerror(errno));
  return 126;
}
