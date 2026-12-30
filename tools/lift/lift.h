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
