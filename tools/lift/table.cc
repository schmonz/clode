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
  std::vector<uint32_t> slots(1u << bits);
  for (auto &b : image.blocks) {
    if (!b.entry) continue;
    unsigned i = b.pc * 0x9e3779b1u >> (32 - bits);
    while (slots[i]) i = (i + 1) & (slots.size() - 1);
    slots[i] = b.pc;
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
  for (auto pc : slots) {
    if (pc) out << ".long " << pc << ",block_" << instance(pc) << "-.Lentries\n";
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
  m.appendModuleInlineAsm(text);
}
