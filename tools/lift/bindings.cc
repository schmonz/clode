#include "lift.h"
#include <map>
#include <llvm/Object/ELF.h>
#include <llvm/Support/Endian.h>

using namespace llvm;

// A cache hit skips decoding, so recognize the entire encoding before
// looking up a template. Only slot values may depend on PC.
std::optional<Binding> recognize(const Block &b) {
  auto bytes = b.bytes;
  bool simd = bytes.consume_front("\x66");
  unsigned rex = 0;
  if (!bytes.empty() && (bytes.front() & 0xf0) == 0x40) {
    rex = uint8_t(bytes.front());
    bytes = bytes.drop_front();
  }
  // REX.W selects imm64. REX.B extends the destination register.
  if (!simd && !bytes.empty() && (uint8_t(bytes.front()) & 0xf8) == 0xb8) {
    const unsigned dst = (bytes.front() & 7) | ((rex & 1) << 3);
    if ((rex & 8) && bytes.size() == 9)
      return Binding{Form::MovImm64, support::endian::read64le(bytes.data() + 1), dst};
    if (!(rex & 8) && bytes.size() == 5)
      return Binding{Form::MovImm32, support::endian::read32le(bytes.data() + 1), dst};
    return std::nullopt;
  }
  // Single base only. r/m=100 introduces a SIB even with REX.B.
  if (!simd && bytes.size() >= 3 && uint8_t(bytes[0]) == 0x8d && (bytes[1] & 7) != 4) {
    unsigned mod = uint8_t(bytes[1]) >> 6;
    unsigned dst = ((uint8_t(bytes[1]) >> 3) & 7) | ((rex & 4) << 1);
    unsigned src = (bytes[1] & 7) | ((rex & 1) << 3);
    if ((mod == 1 && bytes.size() == 3) || (mod == 2 && bytes.size() == 6)) {
      int32_t disp = mod == 1 ? int8_t(bytes[2]) : int32_t(support::endian::read32le(bytes.data() + 2));
      if (rex & 8)
        return Binding{mod == 1 ? Form::Lea64Disp8 : Form::Lea64Disp32, uint64_t(disp), dst, src};
      return Binding{mod == 1 ? Form::Lea32Disp8 : Form::Lea32Disp32, uint32_t(disp), dst, src};
    }
  }
  // mod=00 r/m=101 uses the following guest PC, including with REX.B.
  if (!simd && bytes.size() == 6 && uint8_t(bytes[0]) == 0x8d &&
      (bytes[1] & 0xc7) == 5) {
    unsigned dst = ((uint8_t(bytes[1]) >> 3) & 7) | ((rex & 4) << 1);
    auto disp = int32_t(support::endian::read32le(bytes.data() + 2));
    uint64_t address = int64_t(b.end) + disp;
    if (rex & 8) return Binding{Form::LeaRip64, address, dst};
    return Binding{Form::LeaRip32, uint32_t(address), dst};
  }
  if (bytes.size() >= 2 && (bytes.back() & 0xc0) == 0xc0) {
    unsigned modrm = uint8_t(bytes.back());
    unsigned reg = ((modrm >> 3) & 7) | ((rex & 4) << 1);
    unsigned rm = (modrm & 7) | ((rex & 1) << 3);
    auto opcode = bytes.drop_back();
    if (simd && opcode == "\x0f\x38\x40")
      return Binding{Form::Pmulld, 0, reg, rm, 32};
    if (simd && opcode.size() == 3 && opcode.take_front(2) == "\x0f\x38" &&
        (opcode[2] & 0xf8) == 0x38) {
      // 38..3b are minima, 3c..3f maxima. Each group uses signed
      // bytes, signed dwords, unsigned words, unsigned dwords in order.
      constexpr unsigned widths[] = {8, 32, 16, 32};
      unsigned kind = opcode[2] & 3;
      Form form = opcode[2] & 4 ? Form::PackedMax : Form::PackedMin;
      return Binding{form, 0, reg, rm, widths[kind], kind < 2};
    }
    Form mov = (rex & 8) ? Form::Mov64 : Form::Mov32;
    if (!simd && opcode == "\x89") return Binding{mov, 0, rm, reg};
    if (!simd && opcode == "\x8b") return Binding{mov, 0, reg, rm};
  }
  return std::nullopt;
}

Binding binding(const Block &b) {
  if (auto op = recognize(b)) return *op;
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

// The cached object uses one-based instruction indices, independent of
// guest placement. Gather suffix offsets before modifying the string table.
void bindObject(std::string &object, ArrayRef<Block> blocks) {
  auto elf = checked(object::ELF64LEFile::create(object));
  if (elf.getHeader().e_type != ELF::ET_REL) fail("expected relocatable function");
  std::map<size_t, uint32_t> replacements;
  size_t needed = 0;
  for (auto &b : blocks) needed += b.entry + binding(b).hasSlot();
  for (auto &section : checked(elf.sections())) {
    if (section.sh_type != ELF::SHT_SYMTAB) continue;
    auto strings = checked(elf.getStringTableForSymtab(section));
    for (auto &sym : checked(elf.symbols(&section))) {
      auto name = checked(sym.getName(strings));
      bool fn = name.consume_front("block_");
      if (!fn && !name.consume_front("value_")) continue;
      uint32_t index;
      if (name.size() != 10 || name.getAsInteger(10, index) ||
          !index || index > blocks.size() || name != instance(index))
        fail("invalid template index");
      auto &b = blocks[index - 1];
      if (fn ? !b.entry || sym.getType() != ELF::STT_FUNC || sym.st_shndx == ELF::SHN_UNDEF
             : !binding(b).hasSlot() || sym.st_shndx != ELF::SHN_UNDEF)
        fail("unexpected template symbol");
      if (!replacements.emplace(name.data() - object.data(), b.pc).second)
        fail("duplicate template symbol");
    }
  }
  if (replacements.size() != needed) fail("missing template symbols");
  for (auto [offset, pc] : replacements) instance(pc).copy(object.data() + offset, 10);
}
