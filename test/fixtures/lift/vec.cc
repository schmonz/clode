// vec.cc: the vector instructions that liftblink does itself, on edge and pseudo-random operands. Our own code. Every line must be the same natively
// and under Blink with the lifted L_* functions.   c++ -O1 -static -no-pie -fcf-protection=none -Wl,--build-id -o vec vec.cc
#include <initializer_list>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef uint64_t u64; struct V { u64 a, b; } __attribute__((aligned(16)));
#define F(n, op) extern "C" void L_r_##n(V *, V *, V *, V *), L_m_##n(V *, V *, V *, V *); \
  asm(".globl L_r_" #n "\n.type L_r_" #n ",@function\nL_r_" #n ": movdqu (%rdi),%xmm1; movdqu (%rsi),%xmm9; movdqu (%rdx),%xmm0; " op " %xmm9,%xmm1; movdqu %xmm1,(%rcx); ret\n.size L_r_" #n ",.-L_r_" #n "\n" \
      ".globl L_m_" #n "\n.type L_m_" #n ",@function\nL_m_" #n ": movdqu (%rdi),%xmm12; movdqu (%rdx),%xmm0; " op " (%rsi),%xmm12; movdqu %xmm12,(%rcx); ret\n.size L_m_" #n ",.-L_m_" #n);
#define G(n, r, m) extern "C" void L_r_##n(V *, V *, V *, V *), L_m_##n(V *, V *, V *, V *); \
  asm(".globl L_r_" #n "\n.type L_r_" #n ",@function\nL_r_" #n ": movdqu (%rdi),%xmm1; mov (%rsi),%rax; mov 8(%rsi),%r9; " r "; movdqu %xmm1,(%rcx); mov %rax,16(%rcx); mov %r9,24(%rcx); ret\n.size L_r_" #n ",.-L_r_" #n "\n" \
      ".globl L_m_" #n "\n.type L_m_" #n ",@function\nL_m_" #n ": movdqu (%rdi),%xmm1; mov (%rsi),%rax; mov 8(%rsi),%r9; " m "; movdqu %xmm1,(%rcx); mov %rax,16(%rcx); mov %r9,24(%rcx); ret\n.size L_m_" #n ",.-L_m_" #n);
#define ALL1(X) X(pblendw, "pblendw $0xa6,") X(pblendvb, "pblendvb %xmm0,") X(blendvpd, "blendvpd %xmm0,") X(blendvps, "blendvps %xmm0,") X(pmulld, "pmulld") X(pmaxuw, "pmaxuw") X(pmaxud, "pmaxud") X(pmaxsb, "pmaxsb") X(pmaxsd, "pmaxsd") \
  X(pminud, "pminud") X(pminsb, "pminsb") X(pminsd, "pminsd") X(pminuw, "pminuw") X(packusdw, "packusdw") X(minpd, "minpd") X(minps, "minps") X(maxpd, "maxpd") X(maxps, "maxps") X(pshufb, "pshufb") X(pmaddubsw, "pmaddubsw") X(pmaddwd, "pmaddwd") X(pavgb, "pavgb") X(pavgw, "pavgw") \
  X(eqsd, "cmpeqsd") X(ltsd, "cmpltsd") X(lesd, "cmplesd") X(unordsd, "cmpunordsd") X(neqsd, "cmpneqsd") X(nltsd, "cmpnltsd") X(nlesd, "cmpnlesd") X(ordsd, "cmpordsd") X(eqss, "cmpeqss") X(ltss, "cmpltss") X(nless, "cmpnless")
#define ALL2(X) X(ttsd, "cvttsd2si %xmm1,%rax; cvttsd2si %xmm1,%r9d", "cvttsd2si (%rsi),%eax; cvttsd2si 8(%rsi),%r9") X(tsd, "cvtsd2si %xmm1,%rax; cvtsd2si %xmm1,%r9d", "cvtsd2si (%rsi),%eax; cvtsd2si 8(%rsi),%r9") X(ttss, "cvttss2si %xmm1,%rax; cvttss2si %xmm1,%r9d", "cvtss2si (%rsi),%eax; cvttss2si 4(%rsi),%r9") X(pd2dq, "cvttpd2dq %xmm1,%xmm1", "cvttpd2dq (%rdi),%xmm1") X(ps2dq, "cvttps2dq %xmm1,%xmm1", "cvtps2dq (%rdi),%xmm1") X(adcx, "add %rax,%rax; adcx %r9,%rax; adox %rax,%r9; setc %al; adox %rax,%r9; adcx %r9,%rax", "clc; adcx (%rsi),%rax") X(adcx_set, "stc; adcx %r9,%rax; setc %r9b", "stc; adcx 8(%rsi),%rax; setc %r9b") X(adcx_clear, "clc; adcx %r9,%rax; setc %r9b", "clc; adcx 8(%rsi),%rax; setc %r9b") X(mskpd, "movmskpd %xmm1,%eax; movmskpd %xmm1,%r9d", "movmskpd %xmm1,%r9d") X(mskps, "movmskps %xmm1,%eax; movmskps %xmm1,%r9d", "movmskps %xmm1,%eax") X(pinsrb, "pinsrb $5,%eax,%xmm1; pinsrb $15,%r9d,%xmm1", "pinsrb $3,7(%rsi),%xmm1") \
  X(pinsrd, "pinsrd $1,%eax,%xmm1; pinsrd $2,%r9d,%xmm1", "pinsrd $3,4(%rsi),%xmm1") X(pinsrq, "pinsrq $1,%rax,%xmm1; pinsrq $0,%r9,%xmm1", "pinsrq $1,8(%rsi),%xmm1")
ALL1(F) ALL2(G)
int main() {
  static const u64 e[] = {0, 0x7ff8000000000000, 0xfff0000000000000, 0x8000000000000000, 0x3ff0000000000000, 0x3ff0000000000001, 0x7fc000007f800000, 0x80000000bf800000, 0x8080808080808080, 0x7f7f7f7fffffffff, 0x0001ffff80007fff, 0x0f0e0d0c0b0a0908, 0x8001000200030004};
  const int n = sizeof e / sizeof *e; V out[2]; u64 s = 88172645463325252ull; auto rnd = [&] { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; };
#define T1(n_, op) t(#n_, L_r_##n_, L_m_##n_);
#define T2(n_, a, b) T1(n_, a)
  auto t = [&](const char *name, void (*r)(V *, V *, V *, V *), void (*m)(V *, V *, V *, V *)) {
    for (auto f : {r, m}) { u64 h = 0; for (int i = 0; i < n * n + 2000; i++) { V a, b, c; if (i < n * n) a = {e[i % n], e[i / n]}, b = {e[i / n], e[(i * 7 + 3) % n]}, c = {e[(i * 5) % n], e[(i * 3) % n]}; else a = {rnd(), rnd()}, b = {rnd(), rnd()}, c = {rnd(), rnd()};
      memset(out, 0, sizeof out); f(&a, &b, &c, out); for (u64 x : {out[0].a, out[0].b, out[1].a, out[1].b}) h = (h ^ x) * 0x9E3779B97F4A7C15ull, h ^= h >> 29; } printf("%s %s %lx\n", name, f == r ? "reg" : "mem", h); } };
  ALL1(T1) ALL2(T2)
}
