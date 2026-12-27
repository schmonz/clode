// onepiece.c: an aligned load or store of up to 8 bytes is seen whole on x86, whichever instruction makes it. One thread
// stores all zeroes and all ones by turns, the other loads, and must never see a mixture. (Patch 0055.)
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
typedef uint64_t u64;
enum { WORDS = 512 };
static _Alignas(64) volatile u64 word[WORDS];
static _Alignas(64) u64 from[2][WORDS];  // zeroes and ones
static volatile int which, quit;
static const char *const name[] = {"movsd store",  "movq store", "movhps store", "movups store", "movss store", "stosq",       "rep stosq", "movsq",
                                   "fistpq",       "pextrq",     "movsd load",   "movhps load",  "movups load", "paddq load",  "movss load", "lodsq",
                                   "fildq load",   "rep movsq 2", "rep movsq 3",  "rep movsq 512", "rep movsl 3", "rep movsl 1023", "rep movsw 5",
                                   "rep movsq onto itself"};
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec * 1e-9;
}
static void *writer(void *arg) {
  static _Alignas(16) const u64 v[2][2] = {{0, 0}, {-1ull, -1ull}};
  for (u64 i = 0; !quit; i++) {
    const u64 *s = v[i & 1];
    void *d = (void *)word, *S = (void *)s;
    u64 n = 1;
    switch (which) {
      case 0: asm volatile("movsd %1,%%xmm0; movsd %%xmm0,(%0)" ::"r"(d), "m"(*s) : "xmm0", "memory"); break;
      case 1: asm volatile("movq %1,%%xmm0; movq %%xmm0,(%0)" ::"r"(d), "m"(*s) : "xmm0", "memory"); break;
      case 2: asm volatile("movaps %1,%%xmm0; movhps %%xmm0,(%0)" ::"r"(d), "m"(*(__int128 *)s) : "xmm0", "memory"); break;
      case 3: asm volatile("movaps %1,%%xmm0; movups %%xmm0,(%0)" ::"r"(d), "m"(*(__int128 *)s) : "xmm0", "memory"); break;
      case 4: asm volatile("movss %1,%%xmm0; movss %%xmm0,(%0); movss %%xmm0,4(%0)" ::"r"(d), "m"(*(int *)s) : "xmm0", "memory"); break;
      case 5: asm volatile("stosq" : "+D"(d) : "a"(*s) : "memory"); break;
      case 6: asm volatile("rep stosq" : "+D"(d), "+c"(n) : "a"(*s) : "memory"); break;
      case 7: asm volatile("movsq" : "+D"(d), "+S"(S)::"memory"); break;
      case 8: asm volatile("fildq %1; fistpq (%0)" ::"r"(d), "m"(*s) : "memory"); break;
      case 9: asm volatile("movaps %1,%%xmm0; pextrq $0,%%xmm0,(%0)" ::"r"(d), "m"(*(__int128 *)s) : "xmm0", "memory"); break;
#define MOVS(op, k) S = from[i & 1], n = k; asm volatile(op : "+D"(d), "+S"(S), "+c"(n)::"memory")
      case 17: MOVS("rep movsq", 2); break;
      case 18: MOVS("rep movsq", 3); break;
      case 19: MOVS("rep movsq", 512); break;
      case 20: d = (char *)d + 4; MOVS("rep movsl", 3); break;
      case 21: MOVS("rep movsl", 1023); break;
      case 22: d = (char *)d + 2; MOVS("rep movsw", 5); break;
      case 23: word[0] = *s; d = (void *)(word + 1); S = (void *)word; n = 3; asm volatile("rep movsq" : "+D"(d), "+S"(S), "+c"(n)::"memory"); break;
      default: word[0] = *s;
    }
  }
  return 0;
}
static u64 load(void) {
  static int at;
  u64 r = 0, two[2] = {0};
  void *s = (void *)word;
  if (which < 17) at = 0;
  switch (which) {
    case 10: asm volatile("movsd (%1),%%xmm0; movq %%xmm0,%0" : "=r"(r) : "r"(s) : "xmm0", "memory"); break;
    case 11: asm volatile("xorps %%xmm0,%%xmm0; movhps (%1),%%xmm0; pextrq $1,%%xmm0,%0" : "=r"(r) : "r"(s) : "xmm0", "memory"); break;
    case 12: asm volatile("movups (%1),%%xmm0; movq %%xmm0,%0" : "=r"(r) : "r"(s) : "xmm0", "memory"); break;
    case 13: asm volatile("pxor %%xmm0,%%xmm0; paddq (%1),%%xmm0; movq %%xmm0,%0" : "=r"(r) : "r"(s) : "xmm0", "memory"); break;
    case 14: asm volatile("movss (%1),%%xmm0; movq %%xmm0,%0" : "=r"(r) : "r"(s) : "xmm0", "memory"); break;
    case 15: asm volatile("lodsq" : "=a"(r), "+S"(s)::"memory"); break;
    case 16: asm volatile("fildq (%1); fistpq %0" : "=m"(two[0]) : "r"(s) : "memory"); r = two[0]; break;
    case 19: at = (at + 1) % 512; r = word[at]; break;
    case 20: at = (at + 1) % 3; r = ((volatile uint32_t *)word)[at + 1]; break;
    case 21: at = (at + 1) % 1023; r = ((volatile uint32_t *)word)[at]; break;
    case 22: at = (at + 1) % 5; r = ((volatile uint16_t *)word)[at + 1]; break;
    default: r = word[which == 17 ? (at ^= 1) : which == 18 || which == 23 ? (at = (at + 1) % 3) : 0];
  }
  return r;
}
int main(void) {
  int bad = 0;
  memset(from[1], -1, sizeof from[1]);
  for (which = 0; which < (int)(sizeof name / sizeof *name); which++) {
    pthread_t t;
    u64 r, half = 0, seen[2] = {0};
    memset((void *)word, 0, sizeof word);
    quit = 0;
    pthread_create(&t, 0, writer, 0);
    for (double end = now() + .1; now() < end;) {
      for (int i = 0; i < 1000; i++) {
        r = load();
        if (which == 4 || which == 14 || which == 20 || which == 21) r = (uint32_t)r | r << 32;  // these are promised 4 bytes
        if (which == 22) r = (uint16_t)r * 0x0001000100010001ull;                               // and these 2
        if (r == 0 || r == -1ull) seen[r & 1]++;
        else half++;
      }
    }
    quit = 1;
    pthread_join(t, 0);
    if (half) bad = 1;
    printf("%s: %s\n", name[which], half ? "seen in pieces" : "whole");
    if (!seen[0] || !seen[1]) fprintf(stderr, "%s: only one value seen\n", name[which]);
  }
  return bad;
}
