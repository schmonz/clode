#include "lift.h"
#include <llvm/ADT/StringExtras.h>
#include <llvm/Support/raw_ostream.h>
#include <cstddef>

using namespace llvm;

void emitTable(Module &m, const Image &image) {
  static_assert(sizeof(LiftLib2) == 160 && offsetof(LiftLib2, guest) == 64);
  size_t entries = 0;
  for (auto &b : image.blocks) entries += b.entry;
  if (!entries || entries > (1u << 23)) fail("invalid dispatch size");
  unsigned bits = 1;
  while ((1u << bits) < entries * 2) ++bits;
  std::vector<std::pair<uint32_t, uint32_t>> slots(1u << bits);
  for (auto &b : image.blocks) {
    if (!b.entry) continue;
    unsigned i = b.pc * 0x9e3779b1u >> (32 - bits);
    while (slots[i].first) i = (i + 1) & (slots.size() - 1);
    slots[i] = {b.pc, b.target ? b.target : b.pc};
  }
  std::vector<LiftRange> ranges;
  // Cover even fallback gaps inside each compiled function. Dispatch
  // remains sparse and contains only the actual translated entries.
  for (const auto &unit : image.units) {
    const auto &b = unit.region;
    if (!ranges.empty() && ranges.back().hi == b.pc)
      ranges.back().hi = b.end;
    else
      ranges.push_back({b.pc, b.end});
  }
  if (ranges.size() > 65536) fail("too many invalidation ranges");
  std::string text;
  raw_string_ostream out(text);
  out << ".section .rodata\n.balign 8\n.Lentries:\n";
  for (auto [pc, target] : slots) {
    if (pc) out << ".long " << pc << ",block_" << instance(target) << "-.Lentries\n";
    else out << ".quad 0\n";
  }
  out << ".Lranges:\n";
  for (auto &r : ranges) out << ".quad " << r.lo << "," << r.hi << "\n";
  out << ".Lid:\n";
  for (auto byte : image.id.bytes()) out << ".byte " << unsigned(byte) << "\n";
  out << ".balign 4\n";
  if (image.memory == MemoryMode::Registers) {
    for (auto &b : image.blocks) {
      if (!binding(b).hasSlot()) continue;
      auto op = binding(b);
      if (op.slotSize() == 8) out << ".balign 8\n";
      auto slot = "value_" + instance(b.pc);
      out << ".globl " << slot << "\n.hidden " << slot << "\n.type " << slot
          << ",%object\n" << slot << (op.slotSize() == 8 ? ":\n.quad " : ":\n.long ") << op.value
          << "\n.size " << slot << "," << op.slotSize() << "\n";
    }
  }
  const uint32_t kind = image.memory == MemoryMode::Tlb ? LIFT_MEMORY_TLB : LIFT_MEMORY_REGISTERS;
  out << ".section .data.rel.ro,\"aw\"\n.balign 8\n.globl lift_lib\n"
         ".type lift_lib,%object\nlift_lib:\n.long "
      << LIFT_MAGIC << "," << LIFT_ABI_IDENTIFIED << "," << kind
      << "," << bits << "," << ranges.size() << "," << image.id.size()
      << "\n.quad 0," << image.idaddr << ",.Lid,.Lentries,.Lranges\n";
  for (auto byte : fromHex(image.guestHash + image.mapHash + LIFT_BUILD))
    out << ".byte " << unsigned(static_cast<uint8_t>(byte)) << "\n";
  out << ".size lift_lib,.-lift_lib\n.text\n";
  if (image.memory == MemoryMode::Tlb) {
    bool arm = m.getTargetTriple().isAArch64();
    unsigned shift = 32 - bits;
    uint32_t mask = (1u << bits) - 1u;
    out << ".balign 16\n.globl __lift_go\n.hidden __lift_go\n"
           ".type __lift_go,%function\n__lift_go:\n";
    if (arm) {
      out << "  cbz x2, .Lgo_miss\n"
             "  lsr x3, x1, #32\n"
             "  cbnz x3, .Lgo_miss\n"
             "  cbz x1, .Lgo_miss\n"
             "  movz w3, #0x79b1\n"
             "  movk w3, #0x9e37, lsl #16\n"
             "  mul w4, w1, w3\n"
             "  lsr w4, w4, #" << shift << "\n"
             "  adrp x5, .Lentries\n"
             "  add x5, x5, :lo12:.Lentries\n"
             ".Lgo_loop:\n"
             "  add x7, x5, w4, uxtw #3\n"
             "  ldr w3, [x7]\n"
             "  cmp w3, w1\n"
             "  b.eq .Lgo_hit\n"
             "  cbz w3, .Lgo_miss\n"
             "  add w4, w4, #1\n"
             "  and w4, w4, #" << mask << "\n"
             "  b .Lgo_loop\n"
             ".Lgo_hit:\n"
             "  ldrsw x3, [x7, #4]\n"
             "  add x3, x5, x3\n"
             "  br x3\n"
             ".Lgo_miss:\n"
             "  mov x0, x1\n"
             "  ret\n";
    } else {
      out << "  mov %rsi, %rax\n"
             "  test %rdx, %rdx\n"
             "  jz .Lgo_ret\n"
             "  mov %rsi, %rcx\n"
             "  shr $32, %rcx\n"
             "  jnz .Lgo_ret\n"
             "  test %rsi, %rsi\n"
             "  jz .Lgo_ret\n"
             "  mov %esi, %eax\n"
             "  imul $0x9e3779b1, %eax, %eax\n"
             "  shr $" << shift << ", %eax\n"
             "  lea .Lentries(%rip), %r8\n"
             ".Lgo_loop:\n"
             "  mov (%r8,%rax,8), %ecx\n"
             "  cmp %esi, %ecx\n"
             "  je .Lgo_hit\n"
             "  test %ecx, %ecx\n"
             "  jz .Lgo_miss\n"
             "  inc %eax\n"
             "  and $" << mask << ", %eax\n"
             "  jmp .Lgo_loop\n"
             ".Lgo_hit:\n"
             "  movslq 4(%r8,%rax,8), %rcx\n"
             "  add %r8, %rcx\n"
             "  jmp *%rcx\n"
             ".Lgo_miss:\n"
             "  mov %rsi, %rax\n"
             ".Lgo_ret:\n"
             "  ret\n";
    }
    out << ".size __lift_go,.-__lift_go\n";
  }
  m.appendModuleInlineAsm(text);
}
