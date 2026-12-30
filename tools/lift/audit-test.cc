// Exercise the final audit independently of decoding and the object cache.
#include "lift.h"
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/Verifier.h>
#include <llvm/Support/raw_ostream.h>
#include <stdexcept>

using namespace llvm;

[[noreturn]] void fail(const Twine &message) {
  throw std::runtime_error(message.str());
}

static void check(StringRef mutation, StringRef expected) {
  LLVMContext ctx;
  Module m("test", ctx);
  IRBuilder<> ir(ctx);
  auto ptr = ir.getPtrTy();
  auto type = FunctionType::get(ptr, {ptr, ir.getInt64Ty(), ptr}, false);
  auto fn = Function::Create(type, Function::ExternalLinkage, "test", m);
  auto entry = BasicBlock::Create(ctx, "entry", fn);
  auto run = BasicBlock::Create(ctx, "run", fn);
  auto stop = BasicBlock::Create(ctx, "stop", fn);
  ir.SetInsertPoint(entry);
  auto machine = fn->getArg(0);
  Value *early = nullptr;
  if (mutation == "early") {
    auto slot = new GlobalVariable(m, ir.getInt32Ty(), true, GlobalValue::ExternalLinkage,
                                   nullptr, "value_0000000000");
    early = ir.CreateLoad(ir.getInt32Ty(), slot);
  }
  auto flag = ir.CreateConstGEP1_64(ir.getInt8Ty(), machine, LIFT_OFF_ATTENTION);
  auto poll = ir.CreateLoad(ir.getInt8Ty(), flag);
  poll->setAtomic(AtomicOrdering::Acquire);
  auto proceed = ir.CreateICmpEQ(poll, ir.getInt8(0));
  if (mutation == "ne") ir.CreateCondBr(ir.CreateICmpNE(poll, ir.getInt8(0)), stop, run);
  else ir.CreateCondBr(proceed, mutation == "inverted" ? stop : run,
                       mutation == "inverted" ? run : stop);
  ir.SetInsertPoint(stop);
  ir.CreateRet(ir.CreateIntToPtr(fn->getArg(1), ptr));
  ir.SetInsertPoint(run);
  auto src = ir.CreateConstGEP1_64(ir.getInt8Ty(), machine, LIFT_OFF_REGS);
  auto dst = ir.CreateConstGEP1_64(ir.getInt8Ty(), machine, LIFT_OFF_REGS + 8);
  if (mutation == "pointer") src = ir.CreateIntToPtr(fn->getArg(1), ptr);
  if (mutation == "helper")
    ir.CreateCall(m.getOrInsertFunction("helper", FunctionType::get(ir.getVoidTy(), false)));
  if (mutation == "offset") dst = ir.CreateGEP(ir.getInt8Ty(), machine, fn->getArg(1));
  Value *value;
  if (early) value = ir.CreateZExt(early, ir.getInt64Ty());
  else if (mutation == "constant") value = ir.getInt64(0);
  else value = ir.CreateLoad(ir.getInt64Ty(), src);
  if (mutation == "dead") value = ir.getInt64(0);
  ir.CreateStore(value, early ? src : dst);
  ir.CreateRet(ir.CreateIntToPtr(ir.CreateAdd(fn->getArg(1), ir.getInt64(3)), ptr));
  if (verifyModule(m, &errs())) fail("malformed test IR");
  try {
    auditRegisters(*fn, early ? Binding{Form::MovImm32, 0}
                              : Binding{Form::Mov64, 0, 1, 0});
  } catch (const std::runtime_error &e) {
    if (expected.empty() || expected != e.what()) throw;
    outs() << mutation << " refused: " << e.what() << "\n";
    return;
  }
  if (!expected.empty()) fail("accepted " + mutation);
  outs() << "valid register block accepted\n";
}

int main() {
  try {
    check("", "");
    check("ne", "");
    check("helper", "unexpected register block operation");
    check("pointer", "unexpected register address");
    check("offset", "variable register offset");
    check("constant", "incomplete register block");
    check("inverted", "unexpected attention branch");
    check("dead", "unused register operand");
    check("early", "unguarded register slot");
  } catch (const std::runtime_error &e) {
    errs() << e.what() << "\n";
    return 1;
  }
}
