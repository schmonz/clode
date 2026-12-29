// A fixed-address guest with a separately callable function for the lift tests.
#include <stdio.h>
#include <string.h>

__attribute__((noinline, used)) long L_add(long a, long b) {
  return a + b;
}

int main(int argc, char **argv) {
  volatile long a = 3, b = 4;
  if (argc != 2) return 2;
  if (!strcmp(argv[1], "personality")) {
    char value[16] = {0};
    FILE *f = fopen("/proc/self/personality", "r");
    if (!f || !fgets(value, sizeof value, f)) return 3;
    fclose(f);
    printf("personality: %s", value);
    return 0;
  }
  if (strcmp(argv[1], "add")) return 2;
  printf("add: %ld\n", L_add(a, b));
  return 0;
}
