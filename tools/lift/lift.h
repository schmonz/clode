#pragma once
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <llvm/ADT/ArrayRef.h>
#include <vector>
#include <llvm/ADT/StringRef.h>
#include <llvm/IR/Module.h>
#include "liftabi.h"

struct Block {
  uint32_t pc, end;
  llvm::StringRef bytes;
  uint32_t weight = 1;
  bool entry = true;
  uint32_t target = 0;  // 0 means block_<pc>; otherwise block_<target>
};
struct Unit {
  Block region;
  size_t first, count;
};
enum class MemoryMode { Registers, Tlb };

struct Image {
  uint64_t idaddr = 0;
  llvm::StringRef id;
  std::string guestHash, mapHash;
  MemoryMode memory = MemoryMode::Registers;
  std::vector<Block> blocks;
  std::vector<Unit> units;
};
[[noreturn]] void fail(const llvm::Twine &message);
using Emitter = std::function<void(llvm::Module &, llvm::ArrayRef<Block>)>;
using TlbEmitter = std::function<std::vector<uint32_t>(llvm::Module &, const Unit &)>;
using CheckSpace = std::function<void(size_t, uint32_t)>;
void expandFunctions(Image &, llvm::ArrayRef<Block>, const CheckSpace &);
void expandTlbFunctions(Image &, llvm::StringRef, llvm::ArrayRef<Block>, const CheckSpace &);
Emitter registerEmitter(llvm::LLVMContext &);
TlbEmitter makeTlbEmitter(llvm::LLVMContext &, llvm::StringRef fileBytes,
                          const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &execSegs,
                          llvm::StringRef target, bool arm);
void auditTlb(llvm::Module &);
void emitTable(llvm::Module &, const Image &);
void verifyLibrary(llvm::StringRef, bool, const Image &);
void verifyStrippedLibrary(llvm::StringRef, bool, const Image &, bool allowExtraResumes = false);

enum class Form { MovImm32, MovImm64, Lea32Disp8, Lea32Disp32, Lea64Disp8, Lea64Disp32, LeaRip32, LeaRip64, Mov32, Mov64, Pmulld, PackedMin, PackedMax };
struct Binding {
  Form form;
  uint64_t value;
  unsigned dst = 0, src = 0;
  unsigned laneBits = 0;
  bool signedLanes = false;
  bool vector() const { return form == Form::Pmulld || form == Form::PackedMin || form == Form::PackedMax; }
  bool relative() const { return form == Form::LeaRip32 || form == Form::LeaRip64; }
  bool immediate() const { return form == Form::MovImm32 || form == Form::MovImm64; }
  bool wideBase() const { return form == Form::Lea64Disp8 || form == Form::Lea64Disp32; }
  bool base() const { return wideBase() || form == Form::Lea32Disp8 || form == Form::Lea32Disp32; }
  bool hasSlot() const { return immediate() || base() || relative(); }
  unsigned encodedSize() const {
    if (form == Form::Lea32Disp8 || form == Form::Lea64Disp8) return 1;
    return form == Form::MovImm64 ? 8 : 4;
  }
  unsigned slotSize() const { return wideBase() || form == Form::LeaRip64 || form == Form::MovImm64 ? 8 : 4; }
};
void auditRegisters(llvm::Function &, const Binding &);
std::optional<Binding> recognize(const Block &);
Binding binding(const Block &);
std::string instance(uint32_t);
void bindObject(std::string &, llvm::ArrayRef<Block>);
void bindObject(std::string &, const Block &) = delete;
