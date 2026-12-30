#pragma once
#include <cstdint>
#include <string>
#include <vector>
#include <llvm/ADT/StringRef.h>
#include <llvm/IR/Module.h>
#include "liftabi.h"

struct Block {
  uint32_t pc, end;
  llvm::StringRef bytes;
};
struct Image {
  uint64_t idaddr = 0;
  llvm::StringRef id;
  std::string guestHash, mapHash;
  std::vector<Block> blocks;
};
[[noreturn]] void fail(const llvm::Twine &message);
void emitRegisters(llvm::Module &, const Image &);
void emitTable(llvm::Module &, const Image &);
