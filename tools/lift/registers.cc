#include "lift.h"
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/Operator.h>
#include <remill/Arch/Arch.h>
#include <remill/BC/Util.h>
#include <remill/Arch/Instruction.h>

using namespace llvm;

static FixedVectorType *laneType(LLVMContext &ctx, const Binding &op) {
  return FixedVectorType::get(IntegerType::get(ctx, op.laneBits), 128 / op.laneBits);
}

// Audit the final IR before target code generation. Register-only blocks
// may touch Machine at fixed ABI offsets and read their own constant slot.
// Never treat a pointer calculated from a guest register as host storage.
static void auditRegisters(Function &fn, const Binding &op) {
  unsigned polls = 0, stores = 0, slots = 0;
  for (auto &bb : fn) {
    for (auto &ins : bb) {
      auto load = dyn_cast<LoadInst>(&ins);
      auto store = dyn_cast<StoreInst>(&ins);
      if (!load && !store) {
        if (isa<CallBase>(ins) || ins.mayReadOrWriteMemory())
          fail("unexpected register block operation");
        continue;
      }
      auto addr = load ? load->getPointerOperand() : store->getPointerOperand();
      auto type = load ? load->getType() : store->getValueOperand()->getType();
      if (auto global = dyn_cast<GlobalVariable>(addr)) {
        if (!load || !global->isConstant() || global->getName() != "value_0000000000" ||
            !type->isIntegerTy(32)) fail("unexpected register slot");
        ++slots;
        continue;
      }
      auto gep = dyn_cast<GEPOperator>(addr);
      if (!gep || gep->getPointerOperand() != fn.getArg(0) ||
          !gep->getSourceElementType()->isIntegerTy(8) || gep->getNumIndices() != 1)
        fail("unexpected register address");
      auto index = dyn_cast<ConstantInt>(gep->getOperand(1));
      if (!index || !index->getType()->isIntegerTy(64)) fail("variable register offset");
      auto offset = index->getZExtValue();
      if (load && offset == LIFT_OFF_ATTENTION && type->isIntegerTy(8) &&
          load->getOrdering() == AtomicOrdering::Acquire) {
        ++polls;
        continue;
      }
      bool simd = op.vector();
      auto base = simd ? LIFT_OFF_XMM : LIFT_OFF_REGS;
      unsigned stride = simd ? 16 : 8;
      auto dst = base + stride * op.dst;
      auto src = base + stride * op.src;
      if (simd ? type != laneType(fn.getContext(), op)
               : !type->isIntegerTy(load && op.form != Form::Mov64 ? 32 : 64))
        fail("unexpected register width");
      if (store) {
        if (offset != dst) fail("unexpected register destination");
        ++stores;
      } else if (offset != src && !(simd && offset == dst)) {
        fail("unexpected register source");
      }
    }
  }
  if (polls != 1 || stores != 1 || slots != unsigned(op.hasSlot()))
    fail("incomplete register block");
}

// These register forms have no flags, implicit memory effects or exceptional
// exits. Admit one whole decoded instruction per entry.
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
    auto fn = Function::Create(type, Function::ExternalLinkage, "block_0000000000", m);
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
    auto op = binding(block);
    auto reg = [&](unsigned i) {
      return b.CreateConstGEP1_64(b.getInt8Ty(), machine, LIFT_OFF_REGS + 8 * i);
    };
    if (op.vector()) {
      auto xmm = [&](unsigned i) {
        return b.CreateConstGEP1_64(b.getInt8Ty(), machine, LIFT_OFF_XMM + 16 * i);
      };
      auto lanes = laneType(ctx, op);
      auto lhs = b.CreateAlignedLoad(lanes, xmm(op.dst), Align(1));
      auto rhs = b.CreateAlignedLoad(lanes, xmm(op.src), Align(1));
      Value *result;
      if (op.form == Form::Pmulld) {
        result = b.CreateMul(lhs, rhs);
      } else {
        auto less = op.signedLanes ? b.CreateICmpSLT(lhs, rhs) : b.CreateICmpULT(lhs, rhs);
        result = op.form == Form::PackedMin ? b.CreateSelect(less, lhs, rhs)
                                            : b.CreateSelect(less, rhs, lhs);
      }
      b.CreateAlignedStore(result, xmm(op.dst), Align(1));
    } else if (op.form == Form::Mov32 || op.form == Form::Mov64) {
      auto width = op.form == Form::Mov32 ? b.getInt32Ty() : b.getInt64Ty();
      auto value = b.CreateLoad(width, reg(op.src));
      b.CreateStore(b.CreateZExtOrTrunc(value, b.getInt64Ty()), reg(op.dst));
    } else if (op.hasSlot()) {
      auto rax = b.CreateConstGEP1_64(b.getInt8Ty(), machine, LIFT_OFF_REGS);
      auto slot = new GlobalVariable(m, b.getInt32Ty(), true, GlobalValue::ExternalLinkage,
                                     nullptr, "value_0000000000");
      slot->setVisibility(GlobalValue::HiddenVisibility);
      slot->setDSOLocal(true);
      Value *value = b.CreateLoad(b.getInt32Ty(), slot);
      if (op.form == Form::LeaDisp8)
        value = b.CreateAdd(b.CreateLoad(b.getInt32Ty(), rax), value);
      b.CreateStore(b.CreateZExt(value, b.getInt64Ty()), rax);
    } else {
      fail("missing register emitter");
    }
    b.CreateRet(b.CreateIntToPtr(b.CreateAdd(fn->getArg(1), b.getInt64(bytes.size())), ptr));
    auditRegisters(*fn, op);
  };
}
