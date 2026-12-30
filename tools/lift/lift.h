#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include <vector>
#include <llvm/ADT/StringRef.h>
#include <llvm/IR/Module.h>
#include "liftabi.h"

struct Block {
  uint32_t pc, end;
  llvm::StringRef bytes;
  uint32_t weight = 1;
};
struct Image {
  uint64_t idaddr = 0;
  llvm::StringRef id;
  std::string guestHash, mapHash;
  std::vector<Block> blocks;
};
[[noreturn]] void fail(const llvm::Twine &message);
using Emitter = std::function<void(llvm::Module &, const Block &)>;
Emitter registerEmitter(llvm::LLVMContext &);
void emitTable(llvm::Module &, const Image &);
void verifyLibrary(llvm::StringRef, bool, const Image &);

enum class Form { MovImm32, LeaDisp8, Mov32, Mov64, Pmulld, PackedMin, PackedMax };
struct Binding {
  Form form;
  uint32_t value;
  unsigned dst = 0, src = 0;
  unsigned laneBits = 0;
  bool signedLanes = false;
  bool vector() const { return form == Form::Pmulld || form == Form::PackedMin || form == Form::PackedMax; }
  bool hasSlot() const { return form == Form::MovImm32 || form == Form::LeaDisp8; }
};
void auditRegisters(llvm::Function &, const Binding &);
Binding binding(const Block &);
std::string instance(uint32_t);
void bindObject(std::string &, const Block &);
