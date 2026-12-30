#include "lift.h"
#include <llvm/Object/ELF.h>
#include <llvm/Support/Endian.h>

using namespace llvm;

// A cache hit skips decoding, so recognize the entire encoding before
// looking up a template. Neither instruction uses its original PC.
Binding binding(const Block &b) {
  auto bytes = b.bytes;
  if (bytes.size() == 5 && bytes[0] == char(0xb8))
    return {Form::MovImm32, support::endian::read32le(bytes.data() + 1)};
  if (bytes.size() == 3 && bytes[0] == char(0x8d) && bytes[1] == 0x40)
    return {Form::LeaDisp8, uint32_t(int8_t(bytes[2]))};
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

// The relocatable has one definition and one reference per template.
// Rename just the two fixed-width symbol suffixes in a private copy.
// All symbol indices and section offsets remain valid for the linker.
void bindObject(std::string &object, uint32_t pc) {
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
  if (!fn || !slot || fn == slot) fail("missing template symbols");
  auto suffix = instance(pc);
  suffix.copy(object.data() + fn, suffix.size());
  suffix.copy(object.data() + slot, suffix.size());
}
