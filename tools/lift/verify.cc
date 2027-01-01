#include "lift.h"
#include <llvm/ADT/StringExtras.h>
#include <llvm/Object/ELF.h>
#include <llvm/Support/Endian.h>
#include <algorithm>
#include <map>

using namespace llvm;
using namespace llvm::support::endian;

template <typename T> static T checked(Expected<T> result) {
  if (!result) fail(toString(result.takeError()));
  return std::move(*result);
}

// Check our own linker output before publication. Blink independently
// validates every library at load time.
static void verifyImpl(StringRef bytes, bool arm, const Image &image,
                       bool requireSymtab, bool allowExtraResumes = false) {
  constexpr uint64_t limit = 512ull << 20;
  const uint64_t fileLimit = (requireSymtab && image.memory == MemoryMode::Tlb)
                                 ? (768ull << 20)
                                 : limit;
  if (bytes.size() > fileLimit || !bytes.starts_with("\177ELF\2\1")) fail("expected ELF64");
  auto elf = checked(object::ELF64LEFile::create(bytes));
  auto &header = elf.getHeader();
  if (header.e_type != ELF::ET_DYN ||
      header.e_machine != (arm ? ELF::EM_AARCH64 : ELF::EM_X86_64))
    fail("wrong library target");
  auto ph = checked(elf.program_headers());
  uint64_t minLo = UINT64_MAX, maxHi = 0;
  for (auto &p : ph) {
    if (p.p_type != ELF::PT_LOAD) continue;
    if (p.p_vaddr > limit || p.p_memsz > limit - p.p_vaddr ||
        p.p_filesz > p.p_memsz || p.p_offset > bytes.size() ||
        p.p_filesz > bytes.size() - p.p_offset)
      fail("invalid mapped library size");
    uint64_t lo = p.p_vaddr & ~65535ull;
    uint64_t hi = (p.p_vaddr + p.p_memsz + 65535ull) & ~65535ull;
    if (hi > limit) fail("invalid mapped library size");
    minLo = std::min(minLo, lo);
    maxHi = std::max(maxHi, hi);
  }
  if (minLo == UINT64_MAX || maxHi <= minLo || maxHi - minLo > limit)
    fail("invalid mapped library size");
  auto view = [&](uint64_t va, uint64_t size, unsigned flags) -> StringRef {
    for (auto &p : ph) {
      if (p.p_type != ELF::PT_LOAD || va < p.p_vaddr || p.p_flags != flags) continue;
      uint64_t off = va - p.p_vaddr;
      if (off <= p.p_filesz && size <= p.p_filesz - off)
        return bytes.substr(p.p_offset + off, size);
    }
    fail("missing library segment");
  };

  std::map<uint64_t, uint64_t> dynamic;
  bool terminated = false;
  for (auto &p : ph) {
    if (p.p_type != ELF::PT_DYNAMIC) continue;
    auto entries = view(p.p_vaddr, p.p_filesz, ELF::PF_R | ELF::PF_W);
    if (terminated || p.p_filesz % 16 || uint64_t(entries.data() - bytes.data()) != p.p_offset)
      fail("invalid dynamic segment");
    while (!entries.empty()) {
      auto tag = read64le(entries.data());
      auto value = read64le(entries.data() + 8);
      if (tag == ELF::DT_NULL) {
        terminated = true;
        break;
      }
      switch (tag) {
        case ELF::DT_RELA: case ELF::DT_RELASZ: case ELF::DT_RELAENT:
        case ELF::DT_RELACOUNT: case ELF::DT_FLAGS: case ELF::DT_SYMTAB:
        case ELF::DT_SYMENT: case ELF::DT_STRTAB: case ELF::DT_STRSZ:
        case ELF::DT_GNU_HASH: case ELF::DT_HASH:
          if (!dynamic.emplace(tag, value).second) fail("duplicate dynamic tag");
          break;
        default: fail("unexpected dynamic tag");
      }
      entries = entries.drop_front(16);
    }
  }
  if (!terminated || !dynamic.count(ELF::DT_RELA) || dynamic[ELF::DT_RELASZ] != 72 ||
      dynamic[ELF::DT_RELAENT] != 24 ||
      (dynamic.count(ELF::DT_RELACOUNT) && dynamic[ELF::DT_RELACOUNT] != 3))
    fail("unexpected dynamic relocations");

  uint64_t base = 0;
  std::map<uint64_t, uint64_t> relocs;
  std::map<std::string, uint64_t> functions;
  struct Slot { uint64_t address, size; };
  std::map<std::string, Slot> values;
  for (auto &s : checked(elf.sections())) {
    if (s.sh_type == ELF::SHT_REL || s.sh_type == ELF::SHT_RELR)
      fail("unexpected relocation format");
    if (s.sh_type == ELF::SHT_RELA) {
      if (!(s.sh_flags & ELF::SHF_ALLOC) || s.sh_addr != dynamic[ELF::DT_RELA] ||
          s.sh_size != dynamic[ELF::DT_RELASZ] || s.sh_entsize != dynamic[ELF::DT_RELAENT] ||
          uint64_t(view(s.sh_addr, s.sh_size, ELF::PF_R).data() - bytes.data()) != s.sh_offset)
        fail("inconsistent relocation section");
      for (auto &r : checked(elf.relas(s))) {
        if (r.getSymbol(false) ||
            r.getType(false) != unsigned(arm ? ELF::R_AARCH64_RELATIVE : ELF::R_X86_64_RELATIVE) ||
            !relocs.emplace(r.r_offset, r.r_addend).second)
          fail("unexpected relocation");
      }
    }
    if (s.sh_type != ELF::SHT_SYMTAB && s.sh_type != ELF::SHT_DYNSYM) continue;
    auto names = checked(elf.getStringTableForSymtab(s));
    for (auto &sym : checked(elf.symbols(&s))) {
      if (!sym.st_name) continue;
      if (sym.st_shndx == ELF::SHN_UNDEF) fail("unresolved reference");
      auto name = checked(sym.getName(names));
      if (s.sh_type == ELF::SHT_DYNSYM) {
        if (name != "lift_lib") fail("unexpected exported symbol");
        if (base || sym.st_size != sizeof(LiftLib2)) fail("bad descriptor symbol");
        base = sym.st_value;
      }
      if (s.sh_type == ELF::SHT_SYMTAB && name.starts_with("value_") &&
          (sym.getType() != ELF::STT_OBJECT || (sym.st_size != 4 && sym.st_size != 8) ||
           !values.emplace(name.str(), Slot{sym.st_value, sym.st_size}).second))
        fail("invalid value symbol");
      if (s.sh_type == ELF::SHT_SYMTAB && sym.getType() == ELF::STT_FUNC &&
          name.starts_with("block_") && !functions.emplace(name.str(), sym.st_value).second)
        fail("duplicate function");
    }
  }
  if (!base || base % 8 || relocs.size() != 3) fail("missing descriptor or relocations");
  auto descriptor = view(base, sizeof(LiftLib2), ELF::PF_R | ELF::PF_W);
  auto word = [&](unsigned off) { return read32le(descriptor.data() + off); };
  auto bits = word(12);
  const uint32_t expectedKind =
      image.memory == MemoryMode::Tlb ? LIFT_MEMORY_TLB : LIFT_MEMORY_REGISTERS;
  if (word(0) != LIFT_MAGIC || word(4) != LIFT_ABI_IDENTIFIED ||
      word(8) != expectedKind || !bits || bits > 24 ||
      !word(16) || word(16) > 65536 ||
      (image.memory == MemoryMode::Registers && word(16) > image.blocks.size()) ||
      word(20) != image.id.size() ||
      read64le(descriptor.data() + 24) || read64le(descriptor.data() + 32) != image.idaddr ||
      descriptor.drop_front(64) != fromHex(image.guestHash + image.mapHash + LIFT_BUILD))
    fail("wrong library identity or layout");
  auto pointer = [&](unsigned off) {
    auto it = relocs.find(base + off);
    if (it == relocs.end()) fail("missing descriptor relocation");
    return it->second;
  };
  if (view(pointer(40), image.id.size(), ELF::PF_R) != image.id) fail("wrong build ID");
  uint32_t count = 1u << bits;
  auto table = pointer(48);
  if (table % 4 || pointer(56) % 8) fail("misaligned table");
  auto slots = view(table, count * 8ull, ELF::PF_R);
  auto ranges = view(pointer(56), word(16) * 16ull, ELF::PF_R);
  size_t used = 0;
  for (unsigned i = 0; i < count; ++i) {
    uint32_t pc = read32le(slots.data() + i * 8);
    if (!pc) continue;
    ++used;
    if (allowExtraResumes) {
      auto it = std::upper_bound(
          image.units.begin(), image.units.end(), pc,
          [](uint32_t p, const Unit &u) { return p < u.region.end; });
      if (it == image.units.end() || pc < it->region.pc)
        fail("dispatch slot outside function ranges");
      auto delta = int32_t(read32le(slots.data() + i * 8 + 4));
      view(table + delta, 1, ELF::PF_R | ELF::PF_X);
    }
  }
  size_t expected = 0;
  std::map<uint32_t, bool> uniqueTargets;
  for (auto &b : image.blocks) {
    if (!b.entry) continue;
    ++expected;
    uniqueTargets[b.target ? b.target : b.pc] = true;
  }
  if ((allowExtraResumes ? used < expected : used != expected) || used >= count ||
      (requireSymtab && functions.size() != uniqueTargets.size()))
    fail("wrong entry count");
  // Independently verify linked ranges are strictly non-empty, disjoint, and
  // strictly ascending, and match image.units coverage.
  {
    auto rcheck = ranges;
    uint64_t prevHi = 0;
    while (!rcheck.empty()) {
      uint64_t lo = read64le(rcheck.data());
      uint64_t hi = read64le(rcheck.data() + 8);
      if (lo >= hi || (prevHi && prevHi > lo))
        fail("unordered or overlapping invalidation range");
      prevHi = hi;
      rcheck = rcheck.drop_front(16);
    }
  }
  size_t covered = 0;
  while (!ranges.empty()) {
    if (covered == image.units.size() ||
        read64le(ranges.data()) != image.units[covered].region.pc)
      fail("wrong invalidation start");
    uint64_t end;
    do {
      end = image.units[covered++].region.end;
    } while (covered < image.units.size() && end == image.units[covered].region.pc);
    if (read64le(ranges.data() + 8) != end) fail("wrong invalidation end");
    ranges = ranges.drop_front(16);
  }
  if (covered != image.units.size()) fail("incomplete invalidation coverage");
  for (auto &b : image.blocks) {
    if (image.memory == MemoryMode::Registers) {
      auto value = values.find("value_" + instance(b.pc));
      auto op = binding(b);
      if (op.hasSlot()) {
        if (value == values.end() || value->second.size != op.slotSize() ||
            value->second.address % op.slotSize()) fail("wrong instance binding");
        auto data = view(value->second.address, op.slotSize(), ELF::PF_R).data();
        if ((op.slotSize() == 8 ? read64le(data) : read32le(data)) != op.value)
          fail("wrong instance binding");
        values.erase(value);
      } else if (value != values.end()) {
        fail("unexpected instance binding");
      }
    }
    if (!b.entry) continue;
    unsigned i = b.pc * 0x9e3779b1u >> (32 - bits);
    while (read32le(slots.data() + i * 8) != b.pc) {
      if (!read32le(slots.data() + i * 8)) fail("unreachable block");
      i = (i + 1) & (count - 1);
    }
    auto delta = int32_t(read32le(slots.data() + i * 8 + 4));
    uint64_t destAddr = table + delta;
    if (requireSymtab) {
      uint32_t targetPc = b.target ? b.target : b.pc;
      auto fn = functions.find("block_" + instance(targetPc));
      if (fn == functions.end() || destAddr != fn->second) fail("wrong block target");
    }
    view(destAddr, 1, ELF::PF_R | ELF::PF_X);
  }
  if (image.memory == MemoryMode::Registers && !values.empty()) fail("unexpected instance binding");
}

void verifyLibrary(StringRef bytes, bool arm, const Image &image) {
  verifyImpl(bytes, arm, image, true);
}

void verifyStrippedLibrary(StringRef bytes, bool arm, const Image &image,
                           bool allowExtraResumes) {
  verifyImpl(bytes, arm, image, false, allowExtraResumes);
}
