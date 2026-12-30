#include "lift.h"
#include <llvm/IR/IRBuilder.h>
#include <llvm/Support/Endian.h>
#include <remill/Arch/Arch.h>
#include <remill/BC/Util.h>
#include <remill/Arch/Instruction.h>

using namespace llvm;

// The first two forms have no flags, implicit memory effects or exceptional
// exits. Admit one whole decoded instruction per entry, without prefixes.
// Build IR here so the only pointers are constant offsets into Machine.
Emitter registerEmitter(LLVMContext &ctx) {
  remill::SetShareDirectory(REMILL_SHARE_DIR);
  auto arch = remill::Arch::Get(ctx, "linux", "amd64");
  if (!arch) fail("missing amd64 decoder");
  auto semantics = remill::LoadArchSemantics(arch.get());
  if (!semantics) fail("missing amd64 semantics");
  std::shared_ptr<Module> keep = std::move(semantics);
  std::shared_ptr<const remill::Arch> owner = std::move(arch);
  return [decoder = std::move(owner), keep](
             Module &m, const Block &block) {
    auto &ctx = m.getContext();
    IRBuilder<> b(ctx);
    auto ptr = b.getPtrTy();
    auto type = FunctionType::get(ptr, {ptr, b.getInt64Ty(), ptr}, false);
    auto bytes = block.bytes;
    remill::Instruction inst;
    if (!decoder->DecodeInstruction(block.pc, bytes.str(), inst, decoder->CreateInitialContext()) ||
        inst.bytes.size() != bytes.size())
      fail("expected exactly one complete instruction");
    bool mov = bytes.size() == 5 && bytes[0] == char(0xb8);
    bool lea = bytes.size() == 3 && bytes[0] == char(0x8d) && bytes[1] == 0x40;
    if (!mov && !lea) fail("unsupported register instruction");

    auto fn = Function::Create(type, Function::ExternalLinkage,
                               "block_" + std::to_string(block.pc), m);
    fn->setVisibility(GlobalValue::HiddenVisibility);
    auto start = BasicBlock::Create(ctx, "entry", fn);
    auto stop = BasicBlock::Create(ctx, "stop", fn);
    auto run = BasicBlock::Create(ctx, "run", fn);
    b.SetInsertPoint(start);
    auto machine = fn->getArg(0);
    auto attention = b.CreateConstGEP1_64(b.getInt8Ty(), machine, LIFT_OFF_ATTENTION);
    auto flag = b.CreateAlignedLoad(b.getInt8Ty(), attention, Align(1));
    flag->setAtomic(AtomicOrdering::Acquire);
    b.CreateCondBr(b.CreateICmpNE(flag, b.getInt8(0)), stop, run);
    b.SetInsertPoint(stop);
    b.CreateRet(b.CreateIntToPtr(fn->getArg(1), ptr));
    b.SetInsertPoint(run);
    auto rax = b.CreateConstGEP1_64(b.getInt8Ty(), machine, LIFT_OFF_REGS);
    Value *value;
    if (mov) {
      value = b.getInt32(support::endian::read32le(bytes.data() + 1));
    } else {
      auto old = b.CreateLoad(b.getInt32Ty(), rax);
      value = b.CreateAdd(old, b.getInt32(static_cast<int8_t>(bytes[2])));
    }
    b.CreateStore(b.CreateZExt(value, b.getInt64Ty()), rax);
    b.CreateRet(b.CreateIntToPtr(b.getInt64(block.end), ptr));
  };
}
