#include "lift.h"
#include <llvm/Object/ELF.h>
#include <llvm/Support/Endian.h>

using namespace llvm;

// A cache hit skips decoding, so recognize the entire encoding before
// looking up a template. These forms are independent of PC.
Binding binding(const Block &b) {
  auto bytes = b.bytes;
  if (bytes.size() == 5 && bytes[0] == char(0xb8))
    return {Form::MovImm32, support::endian::read32le(bytes.data() + 1)};
  if (bytes.size() == 3 && bytes[0] == char(0x8d) && bytes[1] == 0x40)
    return {Form::LeaDisp8, uint32_t(int8_t(bytes[2]))};
  bool simd = bytes.consume_front("\x66");
  unsigned rex = 0;
  if (!bytes.empty() && (bytes.front() & 0xf0) == 0x40) {
    rex = uint8_t(bytes.front());
    bytes = bytes.drop_front();
  }
  if (bytes.size() >= 2 && (bytes.back() & 0xc0) == 0xc0) {
    unsigned modrm = uint8_t(bytes.back());
    unsigned reg = ((modrm >> 3) & 7) | ((rex & 4) << 1);
    unsigned rm = (modrm & 7) | ((rex & 1) << 3);
    auto opcode = bytes.drop_back();
    if (simd && opcode == "\x0f\x38\x40")
      return {Form::Pmulld, 0, reg, rm, 32};
    if (simd && opcode.size() == 3 && opcode.take_front(2) == "\x0f\x38" &&
        (opcode[2] & 0xf8) == 0x38) {
      // 38..3b are minima, 3c..3f maxima. Each group uses signed
      // bytes, signed dwords, unsigned words, unsigned dwords in order.
      constexpr unsigned widths[] = {8, 32, 16, 32};
      unsigned kind = opcode[2] & 3;
      Form form = opcode[2] & 4 ? Form::PackedMax : Form::PackedMin;
      return {form, 0, reg, rm, widths[kind], kind < 2};
    }
    Form mov = (rex & 8) ? Form::Mov64 : Form::Mov32;
    if (!simd && opcode == "\x89") return {mov, 0, rm, reg};
    if (!simd && opcode == "\x8b") return {mov, 0, reg, rm};
  }
  fail("unsupported register instruction");
}

std::string instance(uint32_t pc) {
  auto n = std::to_string(pc);
  return std::string(10 - n.size(), '0') + n;
}

template <typename T> static T checked(Expected<T> result) {
  if (!result) fail(toString(result.takeError()));
  return std::move(*result);
}

// The relocatable has one definition and at most one reference per template.
// Rename only the fixed-width symbol suffixes in a private copy.
// All symbol indices and section offsets remain valid for the linker.
void bindObject(std::string &object, const Block &block) {
  auto elf = checked(object::ELF64LEFile::create(object));
  if (elf.getHeader().e_type != ELF::ET_REL) fail("expected relocatable block");
  size_t fn = 0, slot = 0;
  for (auto &section : checked(elf.sections())) {
    if (section.sh_type != ELF::SHT_SYMTAB) continue;
    auto strings = checked(elf.getStringTableForSymtab(section));
    for (auto &sym : checked(elf.symbols(&section))) {
      auto name = checked(sym.getName(strings));
      if (name == "block_0000000000" && !fn && sym.getType() == ELF::STT_FUNC &&
          sym.st_shndx != ELF::SHN_UNDEF)
        fn = name.data() + 6 - object.data();
      else if (name == "value_0000000000" && !slot && sym.st_shndx == ELF::SHN_UNDEF)
        slot = name.data() + 6 - object.data();
    }
  }
  if (!fn || bool(slot) != binding(block).hasSlot() || fn == slot) fail("missing template symbols");
  auto suffix = instance(block.pc);
  suffix.copy(object.data() + fn, suffix.size());
  if (slot) suffix.copy(object.data() + slot, suffix.size());
}
