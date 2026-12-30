#include "lift.h"
#include <llvm/ADT/SmallPtrSet.h>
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
void auditRegisters(Function &fn, const Binding &op) {
  unsigned stores = 0, slots = 0, sources = 0, destinations = 0;
  LoadInst *poll = nullptr;
  SmallPtrSet<Value *, 4> operands;
  Value *result = nullptr;
  auto &entry = fn.getEntryBlock();
  auto branch = dyn_cast<BranchInst>(entry.getTerminator());
  if (fn.size() != 3 || !branch || !branch->isConditional())
    fail("unexpected register control flow");
  auto test = dyn_cast<ICmpInst>(branch->getCondition());
  if (!test || !isa<ConstantInt>(test->getOperand(1)) ||
      !cast<ConstantInt>(test->getOperand(1))->isZero() ||
      (test->getPredicate() != ICmpInst::ICMP_EQ && test->getPredicate() != ICmpInst::ICMP_NE))
    fail("unexpected attention comparison");
  unsigned zero = test->getPredicate() == ICmpInst::ICMP_EQ ? 0 : 1;
  auto run = branch->getSuccessor(zero);
  auto stop = branch->getSuccessor(1 - zero);
  auto resume = dyn_cast<ReturnInst>(stop->getTerminator());
  if (run == stop || !isa<ReturnInst>(run->getTerminator()) || !resume)
    fail("unexpected register control flow");
  auto pc = dyn_cast<IntToPtrInst>(resume->getReturnValue());
  if (!pc || pc->getOperand(0) != fn.getArg(1)) fail("unexpected attention branch");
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
            !type->isIntegerTy(8 * op.slotSize())) fail("unexpected register slot");
        if (&bb != run || stores) fail("unguarded register slot");
        operands.insert(load);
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
        if (poll || &bb != &entry || test->getOperand(0) != load)
          fail("unexpected attention comparison");
        poll = load;
        continue;
      }
      if (&bb != run) fail("unexpected attention branch");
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
        result = store->getValueOperand();
        ++stores;
      } else {
        if (stores) fail("late register read");
        operands.insert(load);
        if (offset == src) ++sources;
        else if (simd && offset == dst) ++destinations;
        else fail("unexpected register source");
      }
    }
  }
  // The emitter reads both vector operands even if they alias.
  bool alias = op.vector() && op.src == op.dst;
  unsigned expected = (op.immediate() || op.relative()) ? 0 : alias ? 2 : 1;
  if (!poll || stores != 1 || slots != unsigned(op.hasSlot()) ||
      sources != expected || destinations != unsigned(op.vector() && !alias))
    fail("incomplete register block");

  // Require each operand in the stored value's data flow. This checks
  // connectivity only. Native comparisons test the arithmetic itself.
  SmallVector<Value *, 8> pending{result};
  SmallPtrSet<Value *, 16> visited;
  while (!pending.empty()) {
    auto value = pending.pop_back_val();
    if (!visited.insert(value).second) continue;
    if (operands.erase(value)) continue;
    if (auto ins = dyn_cast<Instruction>(value))
      for (auto &input : ins->operands()) pending.push_back(input.get());
  }
  if (!operands.empty()) fail("unused register operand");
}

// Decode only within each declared function. Stop at an unknown boundary
// instead of searching for a familiar opcode in the rest of the bytes.
void expandFunctions(Image &image, ArrayRef<Block> regions, const CheckSpace &check) {
  LLVMContext ctx;
#ifndef LIFT_PRIVATE_INSTALL
  remill::SetShareDirectory(REMILL_SHARE_DIR);
#endif
  auto arch = remill::Arch::Get(ctx, "linux", "amd64");
  if (!arch) fail("missing amd64 decoder");
  auto semantics = remill::LoadArchSemantics(arch.get());
  if (!semantics) fail("missing amd64 semantics");
  check(regions.size() * sizeof(Unit), 0);
  image.units.reserve(regions.size());
  size_t entries = 0, unsupported = 0, undecoded = 0, partial = 0, oversized = 0;
  for (auto &region : regions) {
    auto first = image.blocks.size();
    unsigned run = 0, localEntries = 0, eligible = 0;
    bool gap = false;
    for (auto pc = region.pc; pc < region.end;) {
      auto bytes = region.bytes.drop_front(pc - region.pc).take_front(15);
      remill::Instruction inst;
      if (!arch->DecodeInstruction(pc, bytes.str(), inst, arch->CreateInitialContext()) ||
          inst.bytes.empty() || inst.bytes.size() > bytes.size()) {
        ++undecoded;
        gap = true;
        break;
      }
      uint32_t next = pc + inst.bytes.size();
      Block b{pc, next, bytes.take_front(next - pc), region.weight};
      if (recognize(b)) {
        if (++eligible > 4096) {
          // Keep scheduling and cache boundaries at whole functions.
          image.blocks.resize(first);
          eligible = 0;
          ++oversized;
          break;
        }
        // Once full, count without allocating until we know whether
        // this function will be omitted or the image is too large.
        if (image.blocks.size() >= (1u << 23)) {
          pc = next;
          continue;
        }
        b.entry = run == 0;
        localEntries += b.entry;
        if (image.blocks.size() == image.blocks.capacity()) {
          size_t capacity = std::max<size_t>(256, image.blocks.capacity() * 2);
          check(capacity * sizeof(Block), region.pc);
          image.blocks.reserve(capacity);
        }
        image.blocks.push_back(b);
        run = (run + 1) % 32;
      } else {
        ++unsupported;
        gap = true;
        run = 0;
      }
      pc = next;
    }
    if (image.blocks.size() - first != eligible)
      fail(Twine("instruction budget exceeded at function ") + Twine(region.pc));
    if (first != image.blocks.size()) {
      image.units.push_back({region, first, image.blocks.size() - first});
      entries += localEntries;
      partial += gap;
    }
  }
  errs() << "functions=" << regions.size() << " eligible=" << image.units.size()
         << " skipped=" << regions.size() - image.units.size()
         << " partial=" << partial << " entries=" << entries
         << " instructions=" << image.blocks.size() << " unsupported=" << unsupported
         << " undecoded_tails=" << undecoded << " oversized=" << oversized << "\n";
  if (image.units.empty()) fail("no eligible register operations");
}

// Each audited body uses only Machine, its own slot and local values.
// Append consecutive bodies before a single handoff. A branch into the
// middle of such a run continues in Blink until another entry is reached.
struct Piece {
  Function *fn;
  BasicBlock *run;
  BinaryOperator *next;
};

static void appendBody(Piece head, Piece step, uint32_t length) {
  if (!step.fn->getArg(2)->use_empty()) fail("unexpected depth reference");
  step.fn->getArg(0)->replaceAllUsesWith(head.fn->getArg(0));
  head.next->setOperand(1, ConstantInt::get(head.next->getType(), length));
  head.run->splice(head.next->getIterator(), step.run,
                   step.run->begin(), step.next->getIterator());
  step.fn->eraseFromParent();
}

// These register forms have no flags, implicit memory effects or exceptional
// exits. Audit each decoded instruction before combining bodies.
// Build IR here so the only pointers are constant offsets into Machine.
Emitter registerEmitter(LLVMContext &ctx) {
#ifndef LIFT_PRIVATE_INSTALL
  remill::SetShareDirectory(REMILL_SHARE_DIR);
#endif
  auto arch = remill::Arch::Get(ctx, "linux", "amd64");
  if (!arch) fail("missing amd64 decoder");
  auto semantics = remill::LoadArchSemantics(arch.get());
  if (!semantics) fail("missing amd64 semantics");
  std::shared_ptr<Module> keep = std::move(semantics);
  std::shared_ptr<const remill::Arch> owner = std::move(arch);
  return [decoder = std::move(owner), keep](
             Module &m, ArrayRef<Block> blocks) {
    auto emitOne = [&](const Block &block) {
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
        auto slotType = b.getIntNTy(op.slotSize() * 8);
        auto slot = new GlobalVariable(m, slotType, true, GlobalValue::ExternalLinkage,
                                       nullptr, "value_0000000000");
        slot->setVisibility(GlobalValue::HiddenVisibility);
        slot->setDSOLocal(true);
        Value *value = b.CreateLoad(slotType, slot);
        if (op.form == Form::LeaDisp8)
          value = b.CreateAdd(b.CreateLoad(b.getInt32Ty(), reg(op.src)), value);
        b.CreateStore(b.CreateZExtOrTrunc(value, b.getInt64Ty()), reg(op.dst));
      } else {
        fail("missing register emitter");
      }
      auto next = BinaryOperator::CreateAdd(fn->getArg(1), b.getInt64(bytes.size()), "", run);
      b.CreateRet(b.CreateIntToPtr(next, ptr));
      auditRegisters(*fn, op);
      return Piece{fn, run, next};
    };
    Piece head{};
    uint32_t start = 0;
    for (size_t i = 0; i < blocks.size(); ++i) {
      auto &b = blocks[i];
      auto step = emitOne(b);
      auto suffix = instance(i + 1);
      if (auto slot = m.getGlobalVariable("value_0000000000"))
        slot->setName("value_" + suffix);
      if (b.entry) {
        step.fn->setName("block_" + suffix);
        start = b.pc;
        head = step;
      } else {
        if (!head.fn || blocks[i - 1].end != b.pc) fail("invalid run boundary");
        appendBody(head, step, b.end - start);
      }
    }
  };
}
