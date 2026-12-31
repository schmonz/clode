// Exercise auditTlb() independently of decoding and the object cache.
#include "lift.h"
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/Verifier.h>
#include <llvm/Support/raw_ostream.h>
#include <stdexcept>

using namespace llvm;

[[noreturn]] void fail(const Twine &message) {
  throw std::runtime_error(message.str());
}

static void check(StringRef mutation, StringRef expectedSubstr) {
  LLVMContext ctx;
  Module m("test", ctx);
  IRBuilder<> ir(ctx);
  auto *ptr = ir.getPtrTy();
  auto *i64 = ir.getInt64Ty();
  auto *fnTy = FunctionType::get(ptr, {ptr, i64, ptr}, false);
  auto *fn = Function::Create(fnTy, Function::ExternalLinkage, "block_0000001000", m);
  auto *entry = BasicBlock::Create(ctx, "entry", fn);
  ir.SetInsertPoint(entry);
  auto *state = fn->getArg(0);
  auto *va = fn->getArg(1);

  if (mutation != "no_fault_pc") {
    auto *fp = ir.CreateConstGEP1_64(ir.getInt8Ty(), state, LIFT_OFF_FAULT_PC);
    ir.CreateStore(va, fp);
  }

  auto *r8Ty = FunctionType::get(i64, {ptr, i64}, false);
  auto r8 = m.getOrInsertFunction("__lift_tlb_r8", r8Ty);
  auto *ptrTy = FunctionType::get(ptr, {ptr, i64, i64, i64}, false);
  auto tlbPtr = m.getOrInsertFunction("__lift_tlb_ptr", ptrTy);

  if (mutation == "mem_intrinsic") {
    auto *dst = ir.CreateAlloca(i64);
    auto *src = ir.CreateAlloca(i64);
    ir.CreateMemCpy(dst, Align(8), src, Align(8), ir.getInt64(8));
  } else if (mutation == "raw_load") {
    auto *bad = ir.CreateIntToPtr(va, ptr);
    (void)ir.CreateLoad(i64, bad);
  } else if (mutation == "raw_atomic") {
    auto *bad = ir.CreateIntToPtr(va, ptr);
    ir.CreateAtomicRMW(AtomicRMWInst::Add, bad, ir.getInt64(1), Align(8),
                       AtomicOrdering::SequentiallyConsistent);
  } else if (mutation == "valid_atomic") {
    auto *ok = ir.CreateCall(tlbPtr, {state, va, ir.getInt64(1), ir.getInt64(8)});
    ir.CreateAtomicRMW(AtomicRMWInst::Add, ok, ir.getInt64(1), Align(8),
                       AtomicOrdering::SequentiallyConsistent);
  } else {
    (void)ir.CreateCall(r8, {state, va});
  }
  ir.CreateRet(ir.CreateIntToPtr(va, ptr));

  if (verifyModule(m, &errs())) fail("malformed TLB audit test IR");
  try {
    auditTlb(m);
  } catch (const std::runtime_error &e) {
    if (expectedSubstr.empty() || !StringRef(e.what()).contains(expectedSubstr))
      throw;
    outs() << mutation << " refused: " << e.what() << "\n";
    return;
  }
  if (!expectedSubstr.empty())
    fail(Twine("expected refusal for ") + mutation);
  outs() << mutation << " accepted\n";
}

int main() {
  check("valid", "");
  check("valid_atomic", "");
  check("mem_intrinsic", "forbidden MemIntrinsic");
  check("raw_load", "raw guest memory access escaped TLB helpers");
  check("raw_atomic", "raw guest memory access escaped TLB helpers");
  check("no_fault_pc", "missing preceding lift_fault_pc store");
  return 0;
}
