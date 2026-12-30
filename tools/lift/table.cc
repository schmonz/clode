#include "lift.h"
#include <llvm/ADT/StringExtras.h>
#include <llvm/Support/raw_ostream.h>
#include <cstddef>

using namespace llvm;

void emitTable(Module &m, const Image &image) {
  static_assert(sizeof(LiftLib2) == 160 && offsetof(LiftLib2, guest) == 64);
  unsigned bits = 1;
  while ((1u << bits) < image.blocks.size() * 2) ++bits;
  std::vector<uint32_t> slots(1u << bits);
  for (auto &b : image.blocks) {
    unsigned i = b.pc * 0x9e3779b1u >> (32 - bits);
    while (slots[i]) i = (i + 1) & (slots.size() - 1);
    slots[i] = b.pc;
  }
  std::string text;
  raw_string_ostream out(text);
  out << ".section .rodata\n.balign 8\n.Lentries:\n";
  for (auto pc : slots) {
    if (pc) out << ".long " << pc << ",block_" << instance(pc) << "-.Lentries\n";
    else out << ".quad 0\n";
  }
  out << ".Lranges:\n";
  for (auto &b : image.blocks) out << ".quad " << b.pc << "," << b.end << "\n";
  out << ".Lid:\n";
  for (auto byte : image.id.bytes()) out << ".byte " << unsigned(byte) << "\n";
  out << ".balign 4\n";
  for (auto &b : image.blocks) {
    auto slot = "value_" + instance(b.pc);
    out << ".globl " << slot << "\n.hidden " << slot << "\n.type " << slot
        << ",%object\n" << slot << ":\n.long " << binding(b).value
        << "\n.size " << slot << ",4\n";
  }
  out << ".section .data.rel.ro,\"aw\"\n.balign 8\n.globl lift_lib\n"
         ".type lift_lib,%object\nlift_lib:\n.long "
      << LIFT_MAGIC << "," << LIFT_ABI_IDENTIFIED << "," << LIFT_MEMORY_REGISTERS
      << "," << bits << "," << image.blocks.size() << "," << image.id.size()
      << "\n.quad 0," << image.idaddr << ",.Lid,.Lentries,.Lranges\n";
  for (auto byte : fromHex(image.guestHash + image.mapHash + LIFT_BUILD))
    out << ".byte " << unsigned(static_cast<uint8_t>(byte)) << "\n";
  out << ".size lift_lib,.-lift_lib\n.text\n";
  m.appendModuleInlineAsm(text);
}
