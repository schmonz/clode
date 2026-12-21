
#include <pthread.h>
#include <stdlib.h>
#include <sys/epoll.h>
#include <unistd.h>
static int how, p[2];
static void *block(void *x) {
  char c;
  struct epoll_event ev;
  if (how == 0) (void)!read(p[0], &c, 1);
  else if (how == 1) epoll_wait(epoll_create1(0), &ev, 1, -1);
  else pause();
  return x;
}
int main(int argc, char **argv) {
  pthread_t t;
  how = atoi(argv[1]);
  if (pipe(p)) return 9;
  pthread_create(&t, 0, block, 0);
  usleep(200000);
  exit(3);
}
