// Full Remill x86-64 -> LIFT_MEMORY_TLB (kind 4) lowering engine.
// Ported from the verified liftblink prototype with strict Revision 5 invariants:
// - Exact Blink offsets from liftabi.h (no external offsets file).
// - Strict Phase 1 bounce list (ymmh/zmm, x87/MMX/MXCSR, gs.base, DF/string ops,
//   pushf/popf, rflag/offset 2080, sysret/iret/syscall, segment/control/debug regs,
//   div/idiv, privileged/trapping ops, cmpxchg8b/16b, movaps/movdqa memory forms).
// - ALL guest memory accesses route through hidden __lift_tlb_* helpers (zero
//   never-written exemption, zero push/pop/call/ret exemption).
// - All __lift_tlb_* declarations are opaque may-longjmp barriers (no readonly,
//   argmemonly, writeonly, memory(...), nosync, nofree, speculatable, willreturn,
//   or nounwind).
// - m->lift_fault_pc and all dirty weg/xmm/lf are flushed to struct Machine
//   before every __lift_tlb_* call and at every return/call exit, keeping
//   architectural state exact on any siglongjmp or fault.
// - Baseline ARMv8.0-A aarch64-dmb ordering: ldaxr/stlxr + trailing dmb ish for
//   xchg/lock RMW; double-dmb ish around cmpxchg (including failed compare).
#include "lift.h"
#include <mutex>
#include <llvm/ADT/DenseMap.h>
#include <llvm/ADT/SmallPtrSet.h>
#include <llvm/ADT/StringExtras.h>
#include <llvm/Analysis/ValueTracking.h>
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/InstIterator.h>
#include <llvm/IR/Instructions.h>
#include <llvm/IR/IntrinsicInst.h>
#include <llvm/IR/IntrinsicsX86.h>
#include <llvm/IR/MDBuilder.h>
#include <llvm/IR/Verifier.h>
#include <llvm/Passes/PassBuilder.h>
#include <llvm/Support/raw_ostream.h>
#include <llvm/Transforms/Utils/Cloning.h>
#include <remill/Arch/Arch.h>
#include <remill/Arch/Instruction.h>
#include <remill/Arch/Name.h>
#include <remill/BC/ABI.h>
#include <remill/BC/InstructionLifter.h>
#include <remill/BC/IntrinsicTable.h>
#include <remill/BC/Util.h>
#include <algorithm>
#include <cstring>
#include <map>
#include <set>

using namespace llvm;

namespace {

static constexpr uint64_t kRaw = 1ull << 20;  // offsets >= kRaw are raw Machine offsets

// Map Remill 6.0.1 X86State offsets to Blink Machine offsets (from liftabi.h).
// Returns -1 for any field not exposed in Blink's LIFT_OFF_* ABI (e.g., rflag
// at 2080, gs.base at 2152, ymmh/zmm lanes, x87/MMX, segment/control/debug regs).
static int64_t machineOffset(uint64_t o) {
  static const int gpr[] = {0, 3, 1, 2, 6, 7, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15};
  if (o >= kRaw) return int64_t(o - kRaw);
  if (o >= 2216 && o < 2216 + 256 && (o - 2216) % 16 < 8)
    return int64_t(LIFT_OFF_REGS + 8 * gpr[(o - 2216) / 16] + (o - 2216) % 16);
  if (o >= 16 && o < 16 + 64 * 16 && (o - 16) % 64 < 16)
    return int64_t(LIFT_OFF_XMM + (o - 16) / 64 * 16 + (o - 16) % 64);
  if (o >= 2065 && o <= 2077 && (o % 2)) {
    static const int f[] = {0, 1, 2, 3, 4, 6, 5};  // cf pf af zf sf df of
    return int64_t(LIFT_OFF_FLAGS + f[(o - 2065) / 2]);
  }
  if (o == 2168) return int64_t(LIFT_OFF_FSBASE);
  return -1;
}

static bool isTlbHelperName(StringRef n) {
  return n.starts_with("__lift_tlb_");
}

// Create opaque may-longjmp declaration for a __lift_tlb_* helper.
// Forbid every attribute that lets LLVM hoist, sink, fold, or delete stores
// across the call or assume it returns normally.
static FunctionCallee getTlbHelper(Module &m, StringRef name, FunctionType *ty) {
  if (auto *existing = m.getFunction(name)) return {ty, existing};
  auto *fn = Function::Create(ty, Function::ExternalLinkage, name, m);
  fn->setVisibility(GlobalValue::HiddenVisibility);
  fn->setDSOLocal(true);
  // Explicitly clear any restrictive attributes (none set by default).
  fn->removeFnAttr(Attribute::ReadOnly);
  fn->removeFnAttr(Attribute::ReadNone);
  fn->removeFnAttr(Attribute::WriteOnly);
  fn->removeFnAttr(Attribute::NoSync);
  fn->removeFnAttr(Attribute::NoFree);
  fn->removeFnAttr(Attribute::Speculatable);
  fn->removeFnAttr(Attribute::WillReturn);
  fn->removeFnAttr(Attribute::NoUnwind);
  fn->removeFnAttr(Attribute::Memory);
  return {ty, fn};
}

static bool isGuestMemPtr(Value *p) {
  SmallVector<const Value *, 4> objs;
  getUnderlyingObjects(p, objs);
  for (auto *v : objs) {
    if (!isa<AllocaInst>(v) && !isa<Argument>(v) && !isa<GlobalValue>(v))
      return true;
  }
  return false;
}

static bool isBadRegName(StringRef n) {
  if (n.empty()) return false;
  if (n.starts_with("YMM") || n.starts_with("ZMM") || n.starts_with("MM") ||
      n.starts_with("ST") || n.starts_with("CR") || n.starts_with("DR") ||
      n.starts_with("TR") || n.starts_with("BND") || n.starts_with("K"))
    return true;
  if (n == "GS" || n == "GSBASE" || n == "CS" || n == "DS" ||
      n == "ES" || n == "SS" || n == "RFLAGS" || n == "EFLAGS" ||
      n == "FLAGS" || n == "MXCSR")
    return true;
  return false;
}

// Strict Phase 1 bounce list per Revision 5 spec.
static bool shouldBounce(const remill::Instruction &inst) {
  using I = remill::Instruction;
  using O = remill::Operand;
  if (inst.category == I::kCategoryAsyncHyperCall ||
      inst.category == I::kCategoryConditionalAsyncHyperCall ||
      inst.category == I::kCategoryError ||
      inst.category == I::kCategoryInvalid)
    return true;
  StringRef n = inst.function;
  if (n.empty()) return true;
  // x87, MMX, MXCSR, upper vector lanes, flags, segments, system/trapping ops.
  if (n.starts_with("F") || n.contains("MMX") || n.contains("MXCSR") ||
      n.contains("YMM") || n.contains("ZMM") || n.starts_with("V"))
    return true;
  for (const char *p : {
           "EMMS", "CPUID", "RDTSC", "RDTSCP", "XGETBV", "XSETBV",
           "RDMSR", "WRMSR", "STD", "CLD", "INT", "INTO", "UD",
           "SYSCALL", "SYSENTER", "SYSEXIT", "SYSRET", "IRET",
           "XSAVE", "XRSTOR", "FXSAVE", "FXRSTOR",
           "CMPXCHG16B", "CMPXCHG8B", "PUSHF", "POPF",
           "IN_", "OUT_", "INSB", "INSW", "INSD", "INSQ",
           "OUTSB", "OUTSW", "OUTSD", "OUTSQ",
           "MOVSB", "MOVSW", "MOVSQ",
           "CMPSB", "CMPSW", "CMPSQ",
           "SCASB", "SCASW", "SCASD", "SCASQ",
           "LODSB", "LODSW", "LODSD", "LODSQ",
           "STOSB", "STOSW", "STOSD", "STOSQ",
           "REP", "HLT", "CLI", "STI", "INVLPG",
           "LGDT", "SGDT", "LIDT", "SIDT", "LTR", "SLDT", "LLDT",
           "LMSW", "SMSW", "BOUND", "MONITOR", "MWAIT",
           "XBEGIN", "XEND", "XABORT", "RDRAND", "RDSEED",
           "DIV_", "IDIV_", "SWAPGS", "WRFSBASE", "RDFSBASE",
           "WRGSBASE", "RDGSBASE", "LAHF", "SAHF", "LDMXCSR", "STMXCSR"}) {
    if (n.starts_with(p)) return true;
  }
  // String MOVSD/CMPSD (not SSE2 MOVSD_XMM / CMPSD_XMM).
  if ((n.starts_with("MOVSD_") || n.starts_with("CMPSD_")) && !n.contains("XMM"))
    return true;
  if (n.starts_with("PALIGNR") && !inst.bytes.empty() &&
      uint8_t(inst.bytes.back()) > 15)
    return true;
  // Bounce aligned-trap SSE memory forms so misaligned #GP triggers in Blink.
  bool hasMem = false, hasMem128 = false;
  for (auto &o : inst.operands) {
    if (o.type == O::kTypeRegister && isBadRegName(o.reg.name)) return true;
    if (o.type == O::kTypeAddress) {
      if (isBadRegName(o.addr.segment_base_reg.name) ||
          isBadRegName(o.addr.base_reg.name) ||
          isBadRegName(o.addr.index_reg.name))
        return true;
      if (o.addr.segment_base_reg.name == "GS" ||
          o.addr.segment_base_reg.name == "GSBASE")
        return true;
      if (o.addr.IsMemoryAccess()) {
        hasMem = true;
        if (o.size == 128) hasMem128 = true;
        if (o.size > 128) return true;
      }
    }
    if (o.type == O::kTypeRegister && o.size > 128) return true;
  }
  // Bounce aligned-trap SSE/SSE2 128-bit memory ops (including MOVNT*) so
  // misaligned #GP triggers in Blink.
  if (hasMem && (n.starts_with("MOVAPS") || n.starts_with("MOVDQA") ||
                 n.starts_with("MOVAPD") || n.starts_with("MOVNT")))
    return true;
  if (hasMem128 && !(n.starts_with("MOVUPS") || n.starts_with("MOVUPD") ||
                     n.starts_with("MOVDQU") || n.starts_with("LDDQU")))
    return true;
  // Bounce locked ADC/SBB because retry loop re-executes semantics over
  // overwritten CF.
  if (inst.is_atomic_read_modify_write && (n.starts_with("ADC") || n.starts_with("SBB")))
    return true;
  // Bounce POP into memory (e.g., pop [rsp+disp]) so post-increment EA cannot
  // mutate rsp before the write probe.
  if (n.starts_with("POP") && hasMem) return true;
  return false;
}

static bool hasMemoryOperand(const remill::Instruction &inst) {
  StringRef n = inst.function;
  if (n.starts_with("NOP") || n.starts_with("PREFETCH") || n.starts_with("LEA_"))
    return false;
  for (auto &o : inst.operands) {
    if (o.type == remill::Operand::kTypeAddress && o.addr.IsMemoryAccess())
      return true;
  }
  if (n.starts_with("PUSH") || n.starts_with("POP") ||
      n.starts_with("CALL") || n.starts_with("RET") ||
      n.starts_with("LEAVE") || n.starts_with("ENTER"))
    return true;
  return false;
}

static std::string readBytesAt(StringRef fileBytes,
                               const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &segs,
                               uint64_t va, size_t maxLen) {
  for (auto &[lo, hi, off] : segs) {
    if (va >= lo && va < hi) {
      size_t avail = std::min<size_t>(maxLen, hi - va);
      return fileBytes.substr(off + (va - lo), avail).str();
    }
  }
  return {};
}

static Value *emitTlbRead(Module &m, IRBuilder<> &ir, Value *machine, Value *va,
                          Type *ty) {
  auto &dl = m.getDataLayout();
  uint64_t bytes = dl.getTypeStoreSize(ty).getFixedValue();
  auto *ptr = ir.getPtrTy();
  auto *i64 = ir.getInt64Ty();
  va = ir.CreateZExtOrTrunc(va, i64);
  if (bytes == 1 || bytes == 2 || bytes == 4 || bytes == 8) {
    std::string name = "__lift_tlb_r" + std::to_string(bytes);
    auto *ft = FunctionType::get(i64, {ptr, i64}, false);
    auto *call = ir.CreateCall(getTlbHelper(m, name, ft), {machine, va});
    auto *it = ir.getIntNTy(bytes * 8);
    Value *v = ir.CreateTrunc(call, it);
    return ty->isIntegerTy() ? v : ir.CreateBitCast(v, ty);
  }
  if (bytes == 16) {
    IRBuilder<> top(&ir.GetInsertBlock()->getParent()->front(),
                    ir.GetInsertBlock()->getParent()->front().begin());
    auto *buf = top.CreateAlloca(FixedVectorType::get(ir.getInt64Ty(), 2));
    buf->setAlignment(Align(8));
    auto *ft = FunctionType::get(ir.getVoidTy(), {ptr, i64, ptr}, false);
    ir.CreateCall(getTlbHelper(m, "__lift_tlb_r16", ft), {machine, va, buf});
    return ir.CreateAlignedLoad(ty, buf, Align(1));
  }
  fail("unsupported TLB read width " + std::to_string(bytes));
}

static void emitTlbWrite(Module &m, IRBuilder<> &ir, Value *machine, Value *va,
                         Value *val) {
  auto &dl = m.getDataLayout();
  Type *ty = val->getType();
  uint64_t bytes = dl.getTypeStoreSize(ty).getFixedValue();
  auto *ptr = ir.getPtrTy();
  auto *i64 = ir.getInt64Ty();
  va = ir.CreateZExtOrTrunc(va, i64);
  if (bytes == 1 || bytes == 2 || bytes == 4 || bytes == 8) {
    std::string name = "__lift_tlb_w" + std::to_string(bytes);
    auto *ft = FunctionType::get(ir.getVoidTy(), {ptr, i64, i64}, false);
    auto *it = ir.getIntNTy(bytes * 8);
    Value *bits = ty->isIntegerTy() ? val : ir.CreateBitCast(val, it);
    ir.CreateCall(getTlbHelper(m, name, ft), {machine, va, ir.CreateZExt(bits, i64)});
    return;
  }
  if (bytes == 16) {
    IRBuilder<> top(&ir.GetInsertBlock()->getParent()->front(),
                    ir.GetInsertBlock()->getParent()->front().begin());
    auto *buf = top.CreateAlloca(FixedVectorType::get(ir.getInt64Ty(), 2));
    buf->setAlignment(Align(8));
    ir.CreateAlignedStore(val, buf, Align(1));
    auto *ft = FunctionType::get(ir.getVoidTy(), {ptr, i64, ptr}, false);
    ir.CreateCall(getTlbHelper(m, "__lift_tlb_w16", ft), {machine, va, buf});
    return;
  }
  fail("unsupported TLB write width " + std::to_string(bytes));
}

static Value *emitTlbPtr(Module &m, IRBuilder<> &ir, Value *machine, Value *va,
                         bool isWrite, uint64_t bytes) {
  auto *ptr = ir.getPtrTy();
  auto *i64 = ir.getInt64Ty();
  auto *ft = FunctionType::get(ptr, {ptr, i64, i64, i64}, false);
  return ir.CreateCall(
      getTlbHelper(m, "__lift_tlb_ptr", ft),
      {machine, ir.CreateZExtOrTrunc(va, i64), ir.getInt64(isWrite ? 1 : 0),
       ir.getInt64(bytes)});
}

// Replace Remill semantics calls with LLVM IR routing ALL guest memory through
// __lift_tlb_* helpers. Returns false if an instruction needs a fallback bounce.
static bool inlineSemanticsTlb(Function *fn, bool arm) {
  Module &mod = *fn->getParent();
  auto *state = remill::NthArgument(fn, remill::kStatePointerArgNum);
  std::vector<CallInst *> work;
  for (auto &i : instructions(fn))
    if (auto *c = dyn_cast<CallInst>(&i)) work.push_back(c);

  while (!work.empty()) {
    CallInst *c = work.back();
    work.pop_back();
    Function *t = c->getCalledFunction();
    if (!t || t->isIntrinsic()) continue;
    StringRef n = t->getName();
    if (isTlbHelperName(n)) continue;
    if (n.starts_with("__remill_")) {
      n = n.drop_front(9);
      IRBuilder<> ir(c);
      auto done = [&](Value *v) {
        if (!c->getType()->isVoidTy()) c->replaceAllUsesWith(v);
        c->eraseFromParent();
      };
      auto copyAlloca = [&](unsigned a) -> Value * {
        auto *p = dyn_cast<PtrToIntOperator>(c->getArgOperand(a));
        return p && isa<AllocaInst>(p->getOperand(0)) ? p->getOperand(0) : nullptr;
      };
      if (n == "function_return") {
        done(c->getArgOperand(remill::kMemoryPointerArgNum));
        continue;
      }
      if (n == "error" || n.contains("io_port") || n.contains("hyper_call")) {
        auto *v = c->getArgOperand(1);
        auto *b = c->getParent();
        b->splitBasicBlock(c->getIterator());
        b->getTerminator()->eraseFromParent();
        IRBuilder<> e(b);
        e.CreateRet(e.CreateIntToPtr(v, e.getPtrTy()));
        done(PoisonValue::get(c->getType()));
        continue;
      }
      if (n.starts_with("flag_computation_") ||
          (n.starts_with("compare_") && !n.starts_with("compare_exchange"))) {
        done(c->getArgOperand(0));
      } else if (n.starts_with("undefined_")) {
        done(Constant::getNullValue(c->getType()));
      } else if (n == "atomic_begin" || n == "atomic_end" ||
                 n.starts_with("delay_slot")) {
        done(c->getArgOperand(0));
      } else if (n.starts_with("read_memory_") && c->arg_size() == 2 &&
                 c->getType()->isSized() && !c->getType()->isX86_FP80Ty()) {
        if (auto *al = copyAlloca(1)) {
          done(ir.CreateAlignedLoad(c->getType(), al, Align(1)));
        } else {
          auto bytes = mod.getDataLayout().getTypeStoreSize(c->getType()).getFixedValue();
          if (bytes != 1 && bytes != 2 && bytes != 4 && bytes != 8 && bytes != 16)
            return false;
          done(emitTlbRead(mod, ir, state, c->getArgOperand(1), c->getType()));
        }
      } else if (n.starts_with("write_memory_") && n != "write_memory_f80") {
        if (auto *al = copyAlloca(1)) {
          ir.CreateAlignedStore(c->getArgOperand(2), al, Align(1));
        } else {
          auto bytes = mod.getDataLayout()
                           .getTypeStoreSize(c->getArgOperand(2)->getType())
                           .getFixedValue();
          if (bytes != 1 && bytes != 2 && bytes != 4 && bytes != 8 && bytes != 16)
            return false;
          emitTlbWrite(mod, ir, state, c->getArgOperand(1), c->getArgOperand(2));
        }
        done(c->getArgOperand(0));
      } else if (n.starts_with("barrier_")) {
        ir.CreateFence(n == "barrier_store_load"
                           ? AtomicOrdering::SequentiallyConsistent
                           : AtomicOrdering::AcquireRelease);
        done(c->getArgOperand(0));
      } else if (n.starts_with("fetch_and_")) {
        auto [op, rest] = n.drop_front(10).split('_');
        AtomicRMWInst::BinOp k;
        if (op == "add") k = AtomicRMWInst::Add;
        else if (op == "sub") k = AtomicRMWInst::Sub;
        else if (op == "and") k = AtomicRMWInst::And;
        else if (op == "or") k = AtomicRMWInst::Or;
        else if (op == "xor") k = AtomicRMWInst::Xor;
        else if (op == "nand") k = AtomicRMWInst::Nand;
        else return false;
        auto *ref = c->getArgOperand(2);
        unsigned width = 0;
        if (rest.empty() || rest.getAsInteger(10, width) ||
            (width != 8 && width != 16 && width != 32 && width != 64))
          return false;
        auto *ty = ir.getIntNTy(width);
        Value *ptr = copyAlloca(1);
        if (!ptr) ptr = emitTlbPtr(mod, ir, state, c->getArgOperand(1), true, width / 8);
        auto *old = ir.CreateAtomicRMW(
            k, ptr, ir.CreateLoad(ty, ref), MaybeAlign(width / 8),
            AtomicOrdering::SequentiallyConsistent);
        ir.CreateStore(old, ref);
        done(c->getArgOperand(0));
      } else if (n.starts_with("compare_exchange_memory_") &&
                 !n.ends_with("128") &&
                 c->getArgOperand(3)->getType()->isIntegerTy()) {
        auto *ref = c->getArgOperand(2);
        auto *des = c->getArgOperand(3);
        auto *ty = des->getType();
        unsigned width = ty->getIntegerBitWidth();
        if (width != 8 && width != 16 && width != 32 && width != 64) return false;
        Value *ptr = copyAlloca(1);
        if (!ptr) ptr = emitTlbPtr(mod, ir, state, c->getArgOperand(1), true, width / 8);
        auto *x = ir.CreateAtomicCmpXchg(
            ptr, ir.CreateLoad(ty, ref), des, MaybeAlign(width / 8),
            AtomicOrdering::SequentiallyConsistent,
            AtomicOrdering::SequentiallyConsistent);
        ir.CreateStore(ir.CreateExtractValue(x, 0), ref);
        done(c->getArgOperand(0));
      } else {
        return false;
      }
      continue;
    }
    if (t->isDeclaration() || n.starts_with("sub_") || n.starts_with("block_"))
      continue;
    InlineFunctionInfo info;
    if (InlineFunction(*c, info, false, nullptr, false).isSuccess()) {
      for (auto *cb : info.InlinedCallSites)
        if (auto *k = dyn_cast<CallInst>(cb)) work.push_back(k);
    }
  }
  (void)arm;
  return true;
}

// Localise Remill State registers & flags inside fn, flushing ALL dirty slots
// to struct Machine before every flush point (every __lift_tlb_* call marker,
// call, tail call, and return), and reloading at every `land` block.
// Crucially: flush at the `lift_fault_pc` store BEFORE each instruction's
// semantics execute so an intra-instruction fault (e.g. RMW write or push)
// never observes partially mutated flags or registers in struct Machine!
static void localiseStateTlb(Function *fn) {
  auto *state = remill::NthArgument(fn, remill::kStatePointerArgNum);
  auto &dl = fn->getParent()->getDataLayout();
  struct Slot {
    AllocaInst *a = nullptr;
    Type *t = nullptr;
    bool flag = false;
  };
  std::map<uint64_t, Slot> slot;
  std::set<uint64_t> keep;
  std::vector<std::pair<GetElementPtrInst *, uint64_t>> geps;
  auto base = [](uint64_t o) -> uint64_t {
    if (o == 2065 || o == 2067 || o == 2069 || o == 2071 || o == 2073 || o == 2077)
      return o;
    if (o >= 2216 && o < 2216 + 256 && (o - 2216) % 16 < 8)
      return o - (o - 2216) % 16;
    if (o >= 16 && o < 16 + 64 * 16 && (o - 16) % 64 < 16)
      return o - (o - 16) % 64;
    return 0;
  };
  for (auto &i : instructions(fn)) {
    auto *g = dyn_cast<GetElementPtrInst>(&i);
    if (!g) continue;
    APInt off(64, 0);
    if (g->stripAndAccumulateConstantOffsets(dl, off, true) != state) continue;
    uint64_t o = off.getZExtValue();
    geps.push_back({g, o});
    if (o >= 16 && o < 16 + 64 * 16) {
      for (auto *u : g->users()) {
        Type *t = isa<LoadInst>(u) ? u->getType()
                : isa<StoreInst>(u) && cast<StoreInst>(u)->getPointerOperand() == g
                      ? cast<StoreInst>(u)->getValueOperand()->getType()
                      : nullptr;
        if (isa<MemIntrinsic>(u) ||
            (t && (o - 16) % 64 + dl.getTypeStoreSize(t).getFixedValue() > 16))
          keep.insert(o - (o - 16) % 64);
      }
      if ((o - 16) % 64 >= 16) keep.insert(o - (o - 16) % 64);
    }
  }
  for (auto &[gep, o] : geps) {
    uint64_t b = base(o);
    if (!b || keep.count(b)) continue;
    auto &s = slot[b];
    if (!s.a) {
      IRBuilder<> ir(&fn->front(), fn->front().begin());
      s.flag = b >= 2065 && b < 2078;
      s.t = s.flag ? (Type *)ir.getInt8Ty()
          : b >= 2216 ? (Type *)ir.getInt64Ty()
                      : (Type *)FixedVectorType::get(ir.getInt64Ty(), 2);
      s.a = ir.CreateAlloca(s.t);
      s.a->setAlignment(Align(16));
    }
    Value *to = s.a;
    if (o != b) {
      IRBuilder<> ir(gep);
      to = ir.CreateConstInBoundsGEP1_64(ir.getInt8Ty(), s.a, o - b);
    }
    gep->replaceAllUsesWith(to);
  }
  // Flush points: every store to kRaw + LIFT_OFF_FAULT_PC (placed right before
  // every instruction that may touch guest memory), every non-TLB/non-intrinsic
  // call taking state, and every return.
  std::vector<Instruction *> at;
  std::set<Instruction *> points;
  for (auto &b : *fn) {
    for (auto &i : b) {
      if (auto *st = dyn_cast<StoreInst>(&i)) {
        APInt off(64, 0);
        if (st->getPointerOperand()->stripAndAccumulateConstantOffsets(dl, off, true) == state &&
            off.getZExtValue() == kRaw + LIFT_OFF_FAULT_PC) {
          at.push_back(st);
          points.insert(st);
        }
      } else if (auto *c = dyn_cast<CallInst>(&i)) {
        auto *f = c->getCalledFunction();
        if (!isa<IntrinsicInst>(c) && c->arg_size() && c->getArgOperand(0) == state &&
            (!f || !isTlbHelperName(f->getName()))) {
          at.push_back(c);
          points.insert(c);
        }
      } else if (isa<ReturnInst>(i) && !(i.getPrevNode() && points.count(i.getPrevNode()))) {
        at.push_back(&i);
        points.insert(&i);
      }
    }
  }
  std::vector<uint64_t> names;
  DenseMap<Instruction *, uint64_t> writes, need;
  for (auto &[o, s] : slot) {
    if (names.size() >= 64) fail("too many localised state slots");
    std::vector<Value *> w{s.a};
    std::set<Instruction *> been;
    uint64_t bit = 1ull << names.size();
    names.push_back(o);
    while (!w.empty()) {
      auto *x = w.back();
      w.pop_back();
      for (auto *u : x->users()) {
        auto *i = cast<Instruction>(u);
        if (isa<GetElementPtrInst>(i) || isa<PHINode>(i) || isa<SelectInst>(i)) {
          if (been.insert(i).second) w.push_back(i);
          if (!isa<GetElementPtrInst>(i)) writes[i] |= bit;
        } else if (!isa<LoadInst>(i)) {
          writes[i] |= bit;
        }
      }
    }
  }
  DenseMap<BasicBlock *, uint64_t> in, gen;
  DenseMap<BasicBlock *, bool> stops;
  for (auto &b : *fn) {
    uint64_t d = 0;
    bool k = false;
    for (auto &i : b) {
      if (points.count(&i)) { d = 0; k = true; }
      else if (auto w = writes.find(&i); w != writes.end()) d |= w->second;
    }
    gen[&b] = d;
    stops[&b] = k;
    in[&b] = 0;
  }
  std::vector<BasicBlock *> todo;
  for (auto &b : *fn) todo.push_back(&b);
  while (!todo.empty()) {
    auto *b = todo.back();
    todo.pop_back();
    uint64_t o = gen[b] | (stops[b] ? 0 : in[b]);
    for (auto *succ : successors(b)) {
      if (o & ~in[succ]) {
        in[succ] |= o;
        todo.push_back(succ);
      }
    }
  }
  for (auto &b : *fn) {
    uint64_t d = in[&b];
    for (auto &i : b) {
      if (points.count(&i)) { need[&i] = d; d = 0; }
      else if (auto w = writes.find(&i); w != writes.end()) d |= w->second;
    }
  }
  auto where = [&](IRBuilder<> &ir, uint64_t o) {
    return ir.CreateConstInBoundsGEP1_64(ir.getInt8Ty(), state, o);
  };
  for (auto *pt : at) {
    IRBuilder<> ir(pt);
    for (size_t n = 0; n < names.size(); ++n) {
      if (!((need[pt] >> n) & 1)) continue;
      uint64_t o = names[n];
      auto &k = slot[o];
      ir.CreateAlignedStore(ir.CreateAlignedLoad(k.t, k.a, Align(16)),
                            where(ir, o), Align(k.flag ? 1 : 8));
    }
  }
  for (auto &b : *fn) {
    if (!b.getName().starts_with("land")) continue;
    IRBuilder<> ir(&b, b.begin());
    for (auto &[o, k] : slot)
      ir.CreateAlignedStore(
          ir.CreateAlignedLoad(k.t, where(ir, o), Align(k.flag ? 1 : 8)),
          k.a, Align(16));
  }
}

static void useMachineTlb(Function *fn) {
  auto *state = remill::NthArgument(fn, remill::kStatePointerArgNum);
  auto &dl = fn->getParent()->getDataLayout();
  std::vector<std::pair<GetElementPtrInst *, uint64_t>> geps;
  AllocaInst *pcAlloca = nullptr;
  for (auto &i : instructions(fn)) {
    auto *g = dyn_cast<GetElementPtrInst>(&i);
    if (!g) continue;
    APInt off(64, 0);
    if (g->stripAndAccumulateConstantOffsets(dl, off, true) == state)
      geps.push_back({g, off.getZExtValue()});
  }
  for (auto &[g, off] : geps) {
    bool used = false;
    for (auto *u : g->users())
      if (!isa<GetElementPtrInst>(u)) used = true;
    IRBuilder<> ir(g);
    if (off == 2472) {
      if (!pcAlloca)
        pcAlloca = IRBuilder<>(&fn->front(), fn->front().begin())
                       .CreateAlloca(ir.getInt64Ty());
      g->replaceAllUsesWith(pcAlloca);
      continue;
    }
    int64_t mo = machineOffset(off);
    if (mo < 0) {
      if (used)
        fail(fn->getName() + ": state offset " + Twine(off) + " is not in Machine");
      continue;
    }
    if (off >= 16 && off < 16 + 1024) {
      for (auto *u : g->users()) {
        Type *t = isa<LoadInst>(u) ? u->getType()
                : isa<StoreInst>(u) ? cast<StoreInst>(u)->getValueOperand()->getType()
                                    : nullptr;
        if ((t && (off - 16) % 64 + dl.getTypeStoreSize(t).getFixedValue() > 16) ||
            isa<MemIntrinsic>(u))
          fail(fn->getName() + ": wide vector access not supported");
      }
    }
    g->replaceAllUsesWith(ir.CreateConstInBoundsGEP1_64(ir.getInt8Ty(), state, mo));
  }
}

// Baseline ARMv8.0-A (aarch64-dmb) atomic lowering:
// - RMW (add/sub/and/or/xor/xchg): ldaxr/stlxr loop + trailing dmb ish.
// - cmpxchg: dmb ish + ldaxr/stlxr loop + dmb ish (on both success AND fail!).
// Zero LSE (swpal/casal/ldaddal) and zero outline-atomic libcalls.
static void lowerAtomicsArm64Dmb(Module &m) {
  auto &c = m.getContext();
  auto *ptr = PointerType::get(c, 0);
  auto *voidTy = Type::getVoidTy(c);
  auto emitAsm = [&](IRBuilder<> &ir, FunctionType *ft, const std::string &txt,
                     const char *cons, ArrayRef<Value *> args) {
    auto *k = ir.CreateCall(ft, InlineAsm::get(ft, txt, cons, true), args);
    k->setMemoryEffects(MemoryEffects::unknown());
    k->setDoesNotThrow();
    return k;
  };
  std::vector<AtomicRMWInst *> rmws;
  std::vector<AtomicCmpXchgInst *> cases;
  for (auto &f : m) {
    for (auto &i : instructions(f)) {
      if (auto *r = dyn_cast<AtomicRMWInst>(&i); r && isGuestMemPtr(r->getPointerOperand()))
        rmws.push_back(r);
      if (auto *x = dyn_cast<AtomicCmpXchgInst>(&i); x && isGuestMemPtr(x->getPointerOperand()))
        cases.push_back(x);
    }
  }
  for (auto *r : rmws) {
    IRBuilder<> ir(r);
    auto *it = cast<IntegerType>(r->getType());
    unsigned bits = it->getBitWidth();
    auto *rt = bits == 64 ? it : ir.getInt32Ty();
    std::string w = bits == 64 ? "x" : "w";
    std::string z = bits == 8 ? "b" : bits == 16 ? "h" : "";
    std::string op;
    bool needTmp = true;
    switch (r->getOperation()) {
      case AtomicRMWInst::Xchg: op = "mov ${4:" + w + "}, ${2:" + w + "}"; break;
      case AtomicRMWInst::Add:  op = "add ${4:" + w + "}, ${0:" + w + "}, ${2:" + w + "}"; break;
      case AtomicRMWInst::Sub:  op = "sub ${4:" + w + "}, ${0:" + w + "}, ${2:" + w + "}"; break;
      case AtomicRMWInst::And:  op = "and ${4:" + w + "}, ${0:" + w + "}, ${2:" + w + "}"; break;
      case AtomicRMWInst::Or:   op = "orr ${4:" + w + "}, ${0:" + w + "}, ${2:" + w + "}"; break;
      case AtomicRMWInst::Xor:  op = "eor ${4:" + w + "}, ${0:" + w + "}, ${2:" + w + "}"; break;
      default: fail("unsupported arm64 atomic RMW op");
    }
    (void)needTmp;
    std::string txt =
        "1:\n\tldaxr" + z + " ${0:" + w + "}, [$3]\n\t" +
        op + "\n\t"
        "stlxr" + z + " ${1:w}, ${4:" + w + "}, [$3]\n\t"
        "cbnz ${1:w}, 1b\n\t"
        "dmb ish";
    auto *ft = FunctionType::get(rt, {rt, ptr}, false);
    // Use 3 scratch/out regs: $0=old, $1=status, $2=val, $3=ptr, $4=tmp
    // Actually pass via multi-output struct or dummy operands for clean LLVM constraints:
    auto *resTy = StructType::get(c, {rt, ir.getInt32Ty(), rt});
    auto *asmFt = FunctionType::get(resTy, {rt, ptr}, false);
    // Remap operand numbers: $0=old, $1=st, $2=tmp, $3=val, $4=ptr
    std::string op2;
    switch (r->getOperation()) {
      case AtomicRMWInst::Xchg: op2 = "mov ${2:" + w + "}, ${3:" + w + "}"; break;
      case AtomicRMWInst::Add:  op2 = "add ${2:" + w + "}, ${0:" + w + "}, ${3:" + w + "}"; break;
      case AtomicRMWInst::Sub:  op2 = "sub ${2:" + w + "}, ${0:" + w + "}, ${3:" + w + "}"; break;
      case AtomicRMWInst::And:  op2 = "and ${2:" + w + "}, ${0:" + w + "}, ${3:" + w + "}"; break;
      case AtomicRMWInst::Or:   op2 = "orr ${2:" + w + "}, ${0:" + w + "}, ${3:" + w + "}"; break;
      case AtomicRMWInst::Xor:  op2 = "eor ${2:" + w + "}, ${0:" + w + "}, ${3:" + w + "}"; break;
      default: break;
    }
    (void)ft;
    txt = "1:\n\tldaxr" + z + " ${0:" + w + "}, [$4]\n\t" +
          op2 + "\n\t"
          "stlxr" + z + " ${1:w}, ${2:" + w + "}, [$4]\n\t"
          "cbnz ${1:w}, 1b\n\t"
          "dmb ish";
    auto *k = emitAsm(ir, asmFt, txt, "=&r,=&r,=&r,r,r,~{memory}",
                      {ir.CreateZExt(r->getValOperand(), rt), r->getPointerOperand()});
    r->replaceAllUsesWith(ir.CreateTrunc(ir.CreateExtractValue(k, 0), it));
    r->eraseFromParent();
  }
  for (auto *x : cases) {
    IRBuilder<> ir(x);
    auto *it = cast<IntegerType>(x->getCompareOperand()->getType());
    unsigned bits = it->getBitWidth();
    auto *rt = bits == 64 ? it : ir.getInt32Ty();
    std::string w = bits == 64 ? "x" : "w";
    std::string z = bits == 8 ? "b" : bits == 16 ? "h" : "";
    std::string mask = bits == 8 ? ", #0xff" : bits == 16 ? ", #0xffff" : "";
    // $0=old, $1=status, $2=cmp, $3=new, $4=ptr
    auto *resTy = StructType::get(c, {rt, ir.getInt32Ty()});
    auto *asmFt = FunctionType::get(resTy, {rt, rt, ptr}, false);
    std::string txt =
        "dmb ish\n\t"
        "1:\n\tldaxr" + z + " ${0:" + w + "}, [$4]\n\t"
        "cmp ${0:" + w + "}, ${2:" + w + "}\n\t"
        "b.ne 2f\n\t"
        "stlxr" + z + " ${1:w}, ${3:" + w + "}, [$4]\n\t"
        "cbnz ${1:w}, 1b\n\t"
        "2:\n\tclrex\n\t"
        "dmb ish";
    (void)mask;
    (void)voidTy;
    auto *k = emitAsm(ir, asmFt, txt, "=&r,=&r,r,r,r,~{cc},~{memory}",
                      {ir.CreateZExt(x->getCompareOperand(), rt),
                       ir.CreateZExt(x->getNewValOperand(), rt),
                       x->getPointerOperand()});
    Value *old = ir.CreateTrunc(ir.CreateExtractValue(k, 0), it);
    Value *res = ir.CreateInsertValue(PoisonValue::get(x->getType()), old, 0);
    res = ir.CreateInsertValue(res, ir.CreateICmpEQ(old, x->getCompareOperand()), 1);
    x->replaceAllUsesWith(res);
    x->eraseFromParent();
  }
}

static bool runOptTlb(Module &m) {
  LoopAnalysisManager lam;
  FunctionAnalysisManager fam;
  CGSCCAnalysisManager cam;
  ModuleAnalysisManager mam;
  PassBuilder pb;
  pb.registerModuleAnalyses(mam);
  pb.registerCGSCCAnalyses(cam);
  pb.registerFunctionAnalyses(fam);
  pb.registerLoopAnalyses(lam);
  pb.crossRegisterProxies(lam, fam, cam, mam);
  ModulePassManager mpm;
  const char *pipe =
      "function(sroa,early-cse<memssa>,simplifycfg,"
      "instcombine<no-verify-fixpoint>,dse,adce,simplifycfg)";
  if (auto err = pb.parsePassPipeline(mpm, pipe))
    fail(toString(std::move(err)));
  mpm.run(m, mam);
  return true;
}

class TlbLifter {
 public:
  TlbLifter(const remill::Arch *a, Module *m, StringRef bytes,
            const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &s,
            bool isArm)
      : arch(a), mod(m), intr(a->GetInstrinsicTable()), fileBytes(bytes),
        segs(s), arm(isArm) {}

  Function *liftUnit(const Unit &unit, const std::string &fnName) {
    const uint64_t lo = unit.region.pc, hi = unit.region.end;
    auto *fn = mod->getFunction(fnName);
    if (!fn) fn = arch->DeclareLiftedFunction(fnName, mod);
    else fn->deleteBody();
    fn->setVisibility(GlobalValue::HiddenVisibility);
    arch->InitializeEmptyLiftedFunction(fn);
    LLVMContext &c = mod->getContext();
    auto *state = remill::NthArgument(fn, remill::kStatePointerArgNum);
    auto *depth = remill::NthArgument(fn, remill::kMemoryPointerArgNum);
    auto lifter = arch->DefaultLifter(*intr);
    lifter->ClearCache();
    auto *ptrTy = PointerType::get(c, 0);
    auto *pcTy = cast<IntegerType>(intr->pc_type);

    auto *goFn = mod->getFunction("__lift_go");
    if (!goFn) {
      goFn = Function::Create(fn->getFunctionType(), Function::ExternalLinkage,
                              "__lift_go", mod);
      goFn->setVisibility(GlobalValue::HiddenVisibility);
      goFn->setDSOLocal(true);
    }

    std::map<uint64_t, BasicBlock *> blocks, lands;
    std::set<uint64_t> work, heads;
    resume.clear();
    bool fnjumps = false;

    auto field = [&](IRBuilder<> &ir, uint64_t off) {
      return ir.CreateConstInBoundsGEP1_64(ir.getInt8Ty(), state, kRaw + off);
    };
    auto leave = [&](BasicBlock *b, Value *pc) {
      IRBuilder<> ir(b);
      ir.CreateRet(ir.CreateIntToPtr(pc, ptrTy));
    };
    auto leaveAt = [&](BasicBlock *b, uint64_t pc) {
      leave(b, ConstantInt::get(pcTy, pc));
    };
    auto tailGo = [&](BasicBlock *b, Value *pc) {
      IRBuilder<> ir(b);
      auto *k = ir.CreateCall(goFn, {state, pc, depth});
      k->setTailCallKind(CallInst::TCK_MustTail);
      ir.CreateRet(k);
    };
    auto block = [&](uint64_t pc) -> BasicBlock * {
      auto &b = blocks[pc];
      if (b) return b;
      b = BasicBlock::Create(c, "", fn);
      if (pc < lo || pc >= hi) tailGo(b, ConstantInt::get(pcTy, pc));
      else work.insert(pc);
      return b;
    };
    auto land = [&](uint64_t pc) -> BasicBlock * {
      auto &l = lands[pc];
      if (!l) {
        l = BasicBlock::Create(c, "land", fn);
        BranchInst::Create(block(pc), l);
      }
      return l;
    };
    auto cont = [&](uint64_t pc) -> BasicBlock * {
      if (pc <= lo || pc >= hi) return block(pc);
      resume.insert(pc);
      return land(pc);
    };
    auto afterCall = [&](BasicBlock *b, Value *targetPc, uint64_t retPc) {
      IRBuilder<> ir(b);
      auto *d = ir.CreateConstGEP1_64(ir.getInt8Ty(), depth, -1);
      auto *k = ir.CreateCall(goFn, {state, targetPc, d});
      if (retPc <= lo || retPc >= hi) {
        ir.CreateRet(k);
        return;
      }
      auto *out = BasicBlock::Create(c, "", fn);
      auto *okRet = ir.CreateAnd(
          ir.CreateICmpNE(d, ConstantPointerNull::get(ptrTy)),
          ir.CreateICmpEQ(k, ir.CreateIntToPtr(ConstantInt::get(pcTy, retPc), ptrTy)));
      ir.CreateCondBr(okRet, cont(retPc), out,
                      MDBuilder(c).createBranchWeights(2000, 1));
      IRBuilder<>(out).CreateRet(k);
    };
    auto jump = [&](uint64_t at, uint64_t pc) -> BasicBlock * {
      auto *t = block(pc);
      if (pc > at || pc < lo) return t;
      auto *chk = BasicBlock::Create(c, "", fn);
      auto *out = BasicBlock::Create(c, "", fn);
      IRBuilder<> ir(chk);
      auto *flag = ir.CreateAlignedLoad(ir.getInt8Ty(), field(ir, LIFT_OFF_ATTENTION), Align(1));
      flag->setAtomic(AtomicOrdering::Acquire);
      ir.CreateCondBr(ir.CreateICmpEQ(flag, ir.getInt8(0)), t, out,
                      MDBuilder(c).createBranchWeights(2000, 1));
      leaveAt(out, pc);
      return chk;
    };
    auto tableRefs = [&](const std::string &b, uint64_t pc, std::set<uint64_t> &tbl) {
      auto *u = reinterpret_cast<const uint8_t *>(b.data());
      size_t k = 0, n = b.size();
      int32_t d;
      if (n && (u[0] & 0xf0) == 0x40) k = 1;
      if (k + 6 <= n && u[k] == 0x8d && (u[k + 1] & 0xc7) == 5) {
        memcpy(&d, u + k + 2, 4);
        tbl.insert(pc + k + 6 + int64_t(d));
      }
      if (k + 7 <= n && u[k] == 0xff && u[k + 1] == 0x24 && (u[k + 2] & 0xc7) == 0xc5) {
        memcpy(&d, u + k + 3, 4);
        tbl.insert(uint64_t(int64_t(d)));
      }
    };

    BasicBlock *entry = &fn->front();
    BasicBlock *dispatch = BasicBlock::Create(c, "dispatch", fn);
    BasicBlock *first = land(lo);
    std::set<uint64_t> tables;
    remill::Instruction inst;
    using I = remill::Instruction;
    for (;;) {
      while (!work.empty()) {
        uint64_t pc = *work.begin();
        work.erase(work.begin());
        BasicBlock *b = blocks[pc];
        if (!b->empty()) continue;
        std::string bytes = readBytesAt(fileBytes, segs, pc, 15);
        tableRefs(bytes, pc, tables);
        inst.Reset();
        bool decoded = !bytes.empty() &&
                       arch->DecodeInstruction(pc, bytes, inst, arch->CreateInitialContext());
        if (decoded && inst.pc + inst.bytes.size() > hi) decoded = false;
        bool ok = decoded && inst.GetLifter() && !shouldBounce(inst);
        bool mine = false;
        if (ok) {
          IRBuilder<> ir(b);
          ir.CreateStore(ConstantInt::get(pcTy, pc),
                         lifter->LoadRegAddress(b, state, remill::kNextPCVariableName).first);
          if (hasMemoryOperand(inst)) {
            // Write m->lift_fault_pc before any memory call of this instruction.
            // LocaliseState flushes all dirty prior-instruction state right here.
            ir.CreateStore(ConstantInt::get(pcTy, pc), field(ir, LIFT_OFF_FAULT_PC));
          }
          mine = emitOwn(lifter.get(), state, inst, b);
          if (!mine) {
            // Check JSC poll displacement if needed — already bounces via PROT_NONE.
            ok = inst.GetLifter()->LiftIntoBlock(inst, b, state) ==
                 remill::kLiftedInstruction;
            if (ok && inst.is_atomic_read_modify_write)
              b = lowerAtomicInst(state, inst, b);
          }
        }
        if (!ok) {
          ++bouncedInsns;
          bouncedNames[inst.function.empty() ? "undecoded" : inst.function]++;
          while (!b->empty()) {
            auto &x = b->back();
            x.replaceAllUsesWith(PoisonValue::get(x.getType()));
            x.eraseFromParent();
          }
          leaveAt(b, pc);
          if (decoded && !inst.bytes.empty() &&
              inst.category != I::kCategoryError &&
              inst.category != I::kCategoryInvalid &&
              inst.next_pc > pc && inst.next_pc < hi)
            cont(inst.next_pc);
          continue;
        }
        ++liftedInsns;
        auto nextPc = [&](BasicBlock *q) {
          return remill::LoadNextProgramCounter(q, *intr);
        };
        switch (inst.category) {
          case I::kCategoryNormal:
          case I::kCategoryNoOp:
            BranchInst::Create(block(inst.next_pc), b);
            break;
          case I::kCategoryDirectJump:
            BranchInst::Create(jump(pc, inst.branch_taken_pc), b);
            break;
          case I::kCategoryConditionalBranch: {
            auto *t = jump(pc, inst.branch_taken_pc);
            auto *n = block(inst.branch_not_taken_pc);
            BranchInst::Create(t, n, remill::LoadBranchTaken(b), b);
            break;
          }
          case I::kCategoryIndirectJump:
            fnjumps = true;
            BranchInst::Create(dispatch, b);
            break;
          case I::kCategoryDirectFunctionCall:
            if (inst.branch_taken_pc == inst.branch_not_taken_pc)
              BranchInst::Create(block(inst.branch_not_taken_pc), b);
            else
              afterCall(b, ConstantInt::get(pcTy, inst.branch_taken_pc),
                        inst.branch_not_taken_pc);
            break;
          case I::kCategoryIndirectFunctionCall:
            afterCall(b, nextPc(b), inst.branch_not_taken_pc);
            break;
          case I::kCategoryFunctionReturn:
            leave(b, nextPc(b));
            break;
          default:
            leaveAt(b, pc);
        }
      }
      if (!fnjumps) break;
      size_t was = heads.size();
      for (auto t : tables) {
        for (int k = 0; k < 4096; ++k) {
          std::string raw = readBytesAt(fileBytes, segs, t + 4 * k, 4);
          if (raw.size() != 4) break;
          int32_t d;
          memcpy(&d, raw.data(), 4);
          uint64_t to = t + int64_t(d);
          if (to < lo || to >= hi || !d) break;
          heads.insert(to);
        }
        for (int k = 0; k < 4096; ++k) {
          std::string raw = readBytesAt(fileBytes, segs, t + 8 * k, 8);
          if (raw.size() != 8) break;
          uint64_t to;
          memcpy(&to, raw.data(), 8);
          if (to < lo || to >= hi) break;
          heads.insert(to);
        }
      }
      for (auto h : heads) block(h);
      if (heads.size() == was && work.empty()) break;
    }
    resume.erase(lo);
    // Entry block: poll m->attention (acquire), check depth != NULL, and
    // dispatch to lo or any resume PC.
    {
      IRBuilder<> ir(entry);
      auto *pcArg = remill::LoadProgramCounterArg(fn);
      auto *flag = ir.CreateAlignedLoad(ir.getInt8Ty(), field(ir, LIFT_OFF_ATTENTION), Align(1));
      flag->setAtomic(AtomicOrdering::Acquire);
      auto *go = BasicBlock::Create(c, "", fn);
      auto *out = BasicBlock::Create(c, "", fn);
      ir.CreateCondBr(
          ir.CreateOr(ir.CreateICmpNE(flag, ir.getInt8(0)), ir.CreateIsNull(depth)),
          out, go, MDBuilder(c).createBranchWeights(1, 2000));
      leave(out, pcArg);
      IRBuilder<> g(go);
      if (resume.empty()) {
        g.CreateBr(first);
      } else {
        auto *other = BasicBlock::Create(c, "", fn);
        g.CreateCondBr(g.CreateICmpEQ(pcArg, ConstantInt::get(pcTy, lo)),
                       first, other, MDBuilder(c).createBranchWeights(2000, 1));
        auto *bad = BasicBlock::Create(c, "", fn);
        leave(bad, pcArg);
        auto *sw = IRBuilder<>(other).CreateSwitch(pcArg, bad, resume.size());
        for (auto r : resume) sw->addCase(ConstantInt::get(pcTy, r), lands[r]);
      }
    }
    if (dispatch->use_empty()) {
      dispatch->eraseFromParent();
    } else {
      auto *out = BasicBlock::Create(c, "", fn);
      auto *pc = remill::LoadNextProgramCounter(dispatch, *intr);
      auto *sw = IRBuilder<>(dispatch).CreateSwitch(pc, out, heads.size());
      for (auto h : heads) sw->addCase(ConstantInt::get(pcTy, h), blocks[h]);
      tailGo(out, pc);
    }
    return fn;
  }

 private:
  template <class L>
  Value *calcAddr(L *lf, IRBuilder<> &ir, Value *state,
                  const remill::Operand::Address &a) {
    auto *b = ir.GetInsertBlock();
    Value *v = ir.getInt64(a.displacement);
    auto reg = [&](const std::string &r) {
      auto *x = lf->LoadRegValue(b, state, r);
      ir.SetInsertPoint(b);
      return ir.CreateZExtOrTrunc(x, ir.getInt64Ty());
    };
    if (!a.base_reg.name.empty()) v = ir.CreateAdd(v, reg(a.base_reg.name));
    if (!a.index_reg.name.empty())
      v = ir.CreateAdd(v, ir.CreateMul(reg(a.index_reg.name), ir.getInt64(a.scale)));
    if (!a.segment_base_reg.name.empty())
      v = ir.CreateAdd(v, reg(a.segment_base_reg.name));
    return v;
  }

  template <class L>
  bool emitOwn(L *lf, Value *state, const remill::Instruction &i, BasicBlock *b) {
    using O = remill::Operand;
    StringRef n = StringRef(i.function).split('_').first;
    IRBuilder<> ir(b);
    auto regp = [&](const std::string &r) {
      auto *p = lf->LoadRegAddress(b, state, r).first;
      ir.SetInsertPoint(b);
      return p;
    };
    auto addrOf = [&](const O::Address &a) -> Value * {
      auto aa = a;
      Value *base = ir.getInt64(0);
      if (aa.base_reg.name == "PC") { aa.base_reg.name = ""; base = ir.getInt64(i.pc); }
      else if (aa.base_reg.name == "NEXT_PC") { aa.base_reg.name = ""; base = ir.getInt64(i.next_pc); }
      auto *v = ir.CreateAdd(calcAddr(lf, ir, state, aa), base);
      ir.SetInsertPoint(b);
      return v;
    };
    auto normGpr = [](std::string f) {
      if (f.size() == 3 && f[0] == 'E') f[0] = 'R';
      else if (f.size() > 1 && (f.back() == 'D' || (f.back() == 'B' && f[0] == 'R')))
        f.pop_back();
      return f;
    };
    // SHRX (GPR32/GPR64): shift right logical without touching flags.
    if (n == "SHRX" && i.operands.size() == 3) {
      const O &dst = i.operands[0], &src = i.operands[1], &cnt = i.operands[2];
      if (dst.type != O::kTypeRegister || cnt.type != O::kTypeRegister) return false;
      bool w64 = dst.size == 64;
      auto *ty = w64 ? ir.getInt64Ty() : ir.getInt32Ty();
      Value *sv = nullptr;
      if (src.type == O::kTypeRegister) {
        sv = ir.CreateZExtOrTrunc(lf->LoadRegValue(b, state, src.reg.name), ty);
        ir.SetInsertPoint(b);
      } else {
        sv = emitTlbRead(*mod, ir, state, addrOf(src.addr), ty);
      }
      Value *cv = ir.CreateZExtOrTrunc(lf->LoadRegValue(b, state, cnt.reg.name), ty);
      ir.SetInsertPoint(b);
      cv = ir.CreateAnd(cv, ConstantInt::get(ty, w64 ? 63 : 31));
      Value *res = ir.CreateZExt(ir.CreateLShr(sv, cv), ir.getInt64Ty());
      ir.CreateStore(res, regp(normGpr(dst.reg.name)));
      return true;
    }
    // ADCX / ADOX (GPR64 + GPR64 or MEMq).
    if (n == "ADCX" || n == "ADOX") {
      const O *d = nullptr, *q = nullptr;
      for (auto &o : i.operands) {
        if (o.action == O::kActionWrite) d = &o;
        else q = &o;
      }
      if (!d || !q || d->type != O::kTypeRegister || q->size != 64) return false;
      auto *t = ir.getInt64Ty();
      auto *w = ir.getInt128Ty();
      Value *sv = nullptr;
      if (q->type == O::kTypeRegister) {
        sv = ir.CreateLoad(t, regp(q->reg.name));
      } else if (q->type == O::kTypeAddress) {
        sv = emitTlbRead(*mod, ir, state, addrOf(q->addr), t);
      } else {
        return false;
      }
      auto *rd = regp(d->reg.name);
      auto *cf = regp(n == "ADCX" ? "CF" : "OF");
      auto *sum = ir.CreateAdd(
          ir.CreateAdd(ir.CreateZExt(ir.CreateLoad(t, rd), w), ir.CreateZExt(sv, w)),
          ir.CreateZExt(ir.CreateLoad(ir.getInt8Ty(), cf), w));
      ir.CreateStore(ir.CreateTrunc(sum, t), rd);
      ir.CreateStore(ir.CreateTrunc(ir.CreateLShr(sum, 64), ir.getInt8Ty()), cf);
      return true;
    }
    // BT / BTS / BTR / BTC memory forms (signed bit index via __lift_tlb_ptr).
    if (n == "BT" || n == "BTS" || n == "BTR" || n == "BTC") {
      const O *mo = nullptr, *qo = nullptr;
      bool wr = n != "BT";
      for (auto &o : i.operands) {
        if (o.type == O::kTypeAddress) mo = &o;
        else qo = &o;
      }
      if (!mo) return false;
      if (!qo || (qo->type != O::kTypeRegister && qo->type != O::kTypeImmediate) ||
          (mo->size != 16 && mo->size != 32 && mo->size != 64))
        return false;
      auto *ty = ir.getIntNTy(mo->size);
      auto *i64 = ir.getInt64Ty();
      Value *v = addrOf(mo->addr);
      Value *k = nullptr;
      if (qo->type == O::kTypeImmediate) {
        k = ir.getInt64(qo->imm.val);
      } else {
        k = lf->LoadRegValue(b, state, qo->reg.name);
        ir.SetInsertPoint(b);
        k = ir.CreateSExt(ir.CreateZExtOrTrunc(k, ty), i64);
        v = ir.CreateAdd(v, ir.CreateMul(ir.CreateAShr(k, Log2_32(mo->size)),
                                         ir.getInt64(mo->size / 8)));
      }
      auto *sh = ir.CreateTrunc(ir.CreateAnd(k, mo->size - 1), ty);
      auto *bit = ir.CreateShl(ConstantInt::get(ty, 1), sh);
      Value *old = nullptr;
      if (wr && i.is_atomic_read_modify_write) {
        Value *ptr = emitTlbPtr(*mod, ir, state, v, true, mo->size / 8);
        old = ir.CreateAtomicRMW(
            n == "BTS" ? AtomicRMWInst::Or
          : n == "BTR" ? AtomicRMWInst::And
                       : AtomicRMWInst::Xor,
            ptr, n == "BTR" ? ir.CreateNot(bit) : bit, Align(mo->size / 8),
            AtomicOrdering::SequentiallyConsistent);
      } else {
        old = emitTlbRead(*mod, ir, state, v, ty);
        if (wr) {
          Value *nv = n == "BTS" ? ir.CreateOr(old, bit)
                    : n == "BTR" ? ir.CreateAnd(old, ir.CreateNot(bit))
                                 : ir.CreateXor(old, bit);
          emitTlbWrite(*mod, ir, state, v, nv);
        }
      }
      ir.CreateStore(
          ir.CreateZExt(ir.CreateTrunc(ir.CreateLShr(old, sh), ir.getInt1Ty()),
                        ir.getInt8Ty()),
          regp("CF"));
      return true;
    }
    // CVT*2SI / CVT*2DQ on arm64 (Remill's relies on x86 NaN/overflow behavior).
    if (arm && n.starts_with("CVT") && (n.ends_with("2SI") || n.ends_with("2DQ")) &&
        n != "CVTDQ2PD" && i.operands.size() == 2) {
      bool trunc = n[3] == 'T', scalar = n.ends_with("SI");
      bool dbl = n.contains("SD") || n.contains("PD");
      const auto &d = i.operands[0], &q = i.operands[1];
      if (d.type != O::kTypeRegister) return false;
      unsigned cnt = scalar ? 1 : dbl ? 2 : 4;
      auto *ft = dbl ? ir.getDoubleTy() : ir.getFloatTy();
      auto *vt = FixedVectorType::get(ft, cnt);
      auto *it = scalar && StringRef(i.function).contains("GPR64") ? ir.getInt64Ty()
                                                                   : ir.getInt32Ty();
      Value *x = q.type == O::kTypeRegister
                     ? ir.CreateAlignedLoad(vt, regp(q.reg.name), Align(1))
                     : emitTlbRead(*mod, ir, state, addrOf(q.addr), vt);
      if (!trunc) x = ir.CreateUnaryIntrinsic(Intrinsic::roundeven, x);
      auto *rt = FixedVectorType::get(it, cnt);
      double lim = it->getBitWidth() == 64 ? 9223372036854775808.0 : 2147483648.0;
      auto limV = [&](double z) { return ConstantFP::get(vt, z); };
      auto *inRange = ir.CreateAnd(ir.CreateFCmpOGE(x, limV(-lim)),
                                   ir.CreateFCmpOLT(x, limV(lim)));
      auto *indef = ConstantInt::get(rt, APInt::getSignedMinValue(it->getBitWidth()));
      Value *r = ir.CreateSelect(
          inRange, ir.CreateFPToSI(ir.CreateSelect(inRange, x, limV(0)), rt), indef);
      if (scalar) {
        ir.CreateStore(ir.CreateZExt(ir.CreateExtractElement(r, uint64_t(0)), ir.getInt64Ty()),
                       regp(normGpr(d.reg.name)));
        return true;
      }
      if (cnt == 2) r = ir.CreateShuffleVector(r, Constant::getNullValue(rt), {0, 1, 2, 3});
      ir.CreateAlignedStore(
          ir.CreateBitCast(r, FixedVectorType::get(ir.getInt64Ty(), 2)),
          regp(d.reg.name), Align(1));
      return true;
    }
    // Vector ops that Remill gets wrong or expands byte-by-byte.
    static const std::set<std::string> vecNames = {
        "MOVMSKPD", "MOVMSKPS", "PBLENDW", "PBLENDVB", "BLENDVPD", "BLENDVPS",
        "PMULLD", "PINSRB", "PINSRD", "PINSRQ",
        "PMAXUW", "PMAXUD", "PMAXSB", "PMAXSD",
        "PMINUD", "PMINSB", "PMINSD", "PMINUW",
        "PACKUSDW", "MINPD", "MINPS", "MAXPD", "MAXPS",
        "CMPSD", "CMPSS", "PSHUFB", "PMADDUBSW", "PMADDWD", "PAVGB", "PAVGW"};
    if (!vecNames.count(n.str()) || i.bytes.empty() ||
        (n == "CMPSD" && !StringRef(i.function).contains("XMM")) ||
        StringRef(i.function).contains("MMX"))
      return false;
    auto v128 = [&](unsigned bits) {
      return FixedVectorType::get(ir.getIntNTy(bits), 128 / bits);
    };
    const O *dst = nullptr;
    std::vector<const O *> src;
    for (auto &o : i.operands) {
      if (o.type == O::kTypeImmediate) continue;
      if (o.action == O::kActionWrite) { if (!dst) dst = &o; }
      else src.push_back(&o);
    }
    if (!dst || dst->type != O::kTypeRegister || src.empty()) return false;
    auto get = [&](const O *o, Type *t) -> Value * {
      if (o->type == O::kTypeRegister)
        return ir.CreateAlignedLoad(t, regp(o->reg.name), Align(1));
      return emitTlbRead(*mod, ir, state, addrOf(o->addr), t);
    };
    uint8_t imm = uint8_t(i.bytes.back());
    std::string d = dst->reg.name;
    auto retVec = [&](Value *v) {
      ir.CreateAlignedStore(ir.CreateBitCast(v, v128(64)), regp(d), Align(1));
      return true;
    };
    if (n == "MOVMSKPD" || n == "MOVMSKPS") {
      unsigned w = n == "MOVMSKPD" ? 64 : 32;
      auto *x = get(src.back(), v128(w));
      auto *msk = ir.CreateBitCast(ir.CreateICmpSLT(x, Constant::getNullValue(x->getType())),
                                   ir.getIntNTy(128 / w));
      ir.CreateStore(ir.CreateZExt(msk, ir.getInt64Ty()), regp(normGpr(d)));
      return true;
    }
    if (src[0]->type != O::kTypeRegister) return false;
    if (n.starts_with("PINSR")) {
      unsigned w = n == "PINSRB" ? 8 : n == "PINSRD" ? 32 : 64;
      if (src.size() < 2) return false;
      Value *e = nullptr;
      if (src.back()->type == O::kTypeRegister) {
        std::string f = normGpr(src.back()->reg.name);
        if (f.size() < 2 || f[0] != 'R') return false;
        e = ir.CreateTrunc(ir.CreateLoad(ir.getInt64Ty(), regp(f)), ir.getIntNTy(w));
      } else {
        e = get(src.back(), ir.getIntNTy(w));
      }
      return retVec(ir.CreateInsertElement(get(src[0], v128(w)), e,
                                           uint64_t(imm & (128 / w - 1))));
    }
    if (src.size() < 2) return false;
    Value *x = nullptr, *y = nullptr;
    auto two = [&](unsigned w) { x = get(src[0], v128(w)); y = get(src[1], v128(w)); };
    auto splat = [&](unsigned w, int64_t k) { return ConstantInt::getSigned(v128(w), k); };
    if (n == "PBLENDW") {
      two(16);
      int ms[8];
      for (int k = 0; k < 8; ++k) ms[k] = (imm >> k & 1) ? k + 8 : k;
      return retVec(ir.CreateShuffleVector(x, y, ms));
    }
    if (n == "PBLENDVB" || n == "BLENDVPD" || n == "BLENDVPS") {
      unsigned w = n == "PBLENDVB" ? 8 : n == "BLENDVPD" ? 64 : 32;
      two(w);
      auto *msk = ir.CreateAlignedLoad(v128(w), regp("XMM0"), Align(1));
      return retVec(ir.CreateSelect(ir.CreateICmpSLT(msk, splat(w, 0)), y, x));
    }
    if (n == "PMULLD") { two(32); return retVec(ir.CreateMul(x, y)); }
    if (n.starts_with("PMAX") || n.starts_with("PMIN")) {
      unsigned w = n.back() == 'B' ? 8 : n.back() == 'W' ? 16 : 32;
      two(w);
      bool mx = n.starts_with("PMAX"), u = n[4] == 'U';
      return retVec(ir.CreateBinaryIntrinsic(
          mx ? (u ? Intrinsic::umax : Intrinsic::smax)
             : (u ? Intrinsic::umin : Intrinsic::smin), x, y));
    }
    if (n == "PACKUSDW") {
      two(32);
      auto *nw = FixedVectorType::get(ir.getInt16Ty(), 4);
      auto clamp = [&](Value *v) {
        return ir.CreateTrunc(
            ir.CreateBinaryIntrinsic(Intrinsic::smin,
                                     ir.CreateBinaryIntrinsic(Intrinsic::smax, v, splat(32, 0)),
                                     splat(32, 65535)),
            nw);
      };
      return retVec(ir.CreateShuffleVector(clamp(x), clamp(y), {0, 1, 2, 3, 4, 5, 6, 7}));
    }
    if (n == "PAVGB" || n == "PAVGW") {
      unsigned w = n == "PAVGB" ? 8 : 16;
      two(w);
      auto *t = FixedVectorType::get(ir.getIntNTy(2 * w), 128 / w);
      return retVec(ir.CreateTrunc(
          ir.CreateLShr(ir.CreateAdd(ir.CreateAdd(ir.CreateZExt(x, t), ir.CreateZExt(y, t)),
                                     ConstantInt::get(t, 1)),
                        ConstantInt::get(t, 1)),
          v128(w)));
    }
    if (n == "PMADDWD") {
      two(16);
      auto *t = FixedVectorType::get(ir.getInt32Ty(), 8);
      auto *m = ir.CreateMul(ir.CreateSExt(x, t), ir.CreateSExt(y, t));
      return retVec(ir.CreateAdd(ir.CreateShuffleVector(m, {0, 2, 4, 6}),
                                 ir.CreateShuffleVector(m, {1, 3, 5, 7})));
    }
    if (n == "PSHUFB" || n == "PMADDUBSW") {
      // Generic x86-64 (SSE2) and arm64 do not guarantee SSSE3 intrinsics.
      return false;
    }
    bool dbl = n.back() == 'D';
    Type *ft = dbl ? ir.getDoubleTy() : ir.getFloatTy();
    auto *fv = FixedVectorType::get(ft, dbl ? 2 : 4);
    if (n.starts_with("MIN") || n.starts_with("MAX")) {
      two(dbl ? 64 : 32);
      auto *fx = ir.CreateBitCast(x, fv), *fy = ir.CreateBitCast(y, fv);
      return retVec(ir.CreateSelect(
          n[1] == 'I' ? ir.CreateFCmpOLT(fx, fy) : ir.CreateFCmpOGT(fx, fy), x, y));
    }
    if (n == "CMPSD" || n == "CMPSS") {
      static const CmpInst::Predicate pr[] = {
          CmpInst::FCMP_OEQ, CmpInst::FCMP_OLT, CmpInst::FCMP_OLE, CmpInst::FCMP_UNO,
          CmpInst::FCMP_UNE, CmpInst::FCMP_UGE, CmpInst::FCMP_UGT, CmpInst::FCMP_ORD};
      if (imm > 7) return false;
      unsigned w = dbl ? 64 : 32;
      x = get(src[0], v128(w));
      y = src[1]->type == O::kTypeRegister
              ? ir.CreateExtractElement(ir.CreateAlignedLoad(fv, regp(src[1]->reg.name), Align(1)),
                                        uint64_t(0))
              : get(src[1], ft);
      return retVec(ir.CreateInsertElement(
          x,
          ir.CreateSExt(
              ir.CreateFCmp(pr[imm],
                            ir.CreateExtractElement(ir.CreateBitCast(x, fv), uint64_t(0)),
                            y),
              ir.getIntNTy(w)),
          uint64_t(0)));
    }
    return false;
  }

  // Convert locked RMW / xchg semantics call to __lift_tlb_ptr + atomic loop.
  BasicBlock *lowerAtomicInst(Value *state, const remill::Instruction &i,
                              BasicBlock *b) {
    StringRef n = i.function;
    if (n.starts_with("CMPXCHG")) return b;
    CallInst *sem = nullptr;
    for (auto &x : *b) {
      if (auto *k = dyn_cast<CallInst>(&x)) {
        if (auto *t = k->getCalledFunction()) {
          if (!t->isIntrinsic() && !t->getName().starts_with("__remill") &&
              !isTlbHelperName(t->getName()))
            sem = k;
        }
      }
    }
    const remill::Operand *mo = nullptr, *ro = nullptr;
    std::vector<unsigned> at;
    for (unsigned k = 0; k < i.operands.size(); ++k) {
      if (i.operands[k].type == remill::Operand::kTypeAddress) {
        mo = &i.operands[k];
        at.push_back(k + 2);
      } else if (i.operands[k].type == remill::Operand::kTypeRegister &&
                 i.operands[k].action == remill::Operand::kActionRead) {
        ro = &i.operands[k];
      }
    }
    if (!sem || !mo || (mo->size != 8 && mo->size != 16 && mo->size != 32 && mo->size != 64))
      fail("unsupported atomic instruction: " + i.function);
    auto &c = mod->getContext();
    auto *ty = IntegerType::get(c, mo->size);
    Align al(mo->size / 8);
    IRBuilder<> top(&b->getParent()->front(), b->getParent()->front().begin());
    auto *tmp = top.CreateAlloca(ty);
    auto *addr = sem->getArgOperand(at[0]);
    IRBuilder<> pre(sem);
    auto *ptr = emitTlbPtr(*mod, pre, state, addr, true, mo->size / 8);
    auto *fake = pre.CreatePtrToInt(tmp, addr->getType());
    for (auto k : at) sem->setArgOperand(k, fake);
    if (n.starts_with("XCHG")) {
      if (!ro) fail("unsupported XCHG operand form: " + i.function);
      IRBuilder<> ir(sem);
      auto *v = ir.CreateTruncOrBitCast(
          sem->getArgOperand(unsigned(ro - &i.operands[0]) + 2), ty);
      ir.CreateStore(ir.CreateAtomicRMW(AtomicRMWInst::Xchg, ptr, v, al,
                                        AtomicOrdering::SequentiallyConsistent),
                     tmp);
      return b;
    }
    IRBuilder<> ir(sem);
    auto *initLoad = ir.CreateAlignedLoad(ty, ptr, al);
    initLoad->setVolatile(true);
    Value *reg = nullptr, *was = nullptr;
    if (n.starts_with("XADD")) {
      for (unsigned k = 0; k < i.operands.size(); ++k) {
        if (i.operands[k].type == remill::Operand::kTypeRegister &&
            i.operands[k].action == remill::Operand::kActionWrite) {
          reg = sem->getArgOperand(k + 2);
          was = ir.CreateLoad(ty, reg);
        }
      }
    }
    auto *loop = b->splitBasicBlock(sem->getIterator());
    auto *done = loop->splitBasicBlock(std::next(sem->getIterator()));
    ir.SetInsertPoint(loop, loop->begin());
    auto *old = ir.CreatePHI(ty, 2);
    ir.CreateStore(old, tmp);
    old->addIncoming(initLoad, b);
    if (reg) ir.CreateStore(was, reg);
    loop->getTerminator()->eraseFromParent();
    ir.SetInsertPoint(loop);
    auto *x = ir.CreateAtomicCmpXchg(
        ptr, old, ir.CreateLoad(ty, tmp), al,
        AtomicOrdering::SequentiallyConsistent,
        AtomicOrdering::SequentiallyConsistent);
    x->setWeak(true);
    old->addIncoming(ir.CreateExtractValue(x, 0), loop);
    ir.CreateCondBr(ir.CreateExtractValue(x, 1), done, loop);
    return done;
  }

  const remill::Arch *arch;
  Module *mod;
  const remill::IntrinsicTable *intr;
  StringRef fileBytes;
  const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &segs;
  bool arm;
 public:
  size_t liftedInsns = 0, bouncedInsns = 0;
  std::map<std::string, size_t> bouncedNames;
  std::set<uint64_t> resume;
};

}  // namespace

// Post-optimization IR audit for LIFT_MEMORY_TLB (kind 4) modules.
void auditTlb(Module &m) {
  auto &dl = m.getDataLayout();
  for (auto &fn : m) {
    if (fn.isDeclaration()) {
      if (isTlbHelperName(fn.getName())) {
        // Must remain completely opaque may-longjmp barriers.
        for (Attribute::AttrKind k : {
                 Attribute::ReadOnly, Attribute::ReadNone, Attribute::WriteOnly,
                 Attribute::NoSync, Attribute::NoFree, Attribute::Speculatable,
                 Attribute::WillReturn, Attribute::NoUnwind, Attribute::Memory}) {
          if (fn.hasFnAttribute(k))
            fail("forbidden attribute on TLB helper " + fn.getName());
        }
      }
      continue;
    }
    auto *state = remill::NthArgument(&fn, remill::kStatePointerArgNum);
    for (auto &i : instructions(fn)) {
      if (isa<MemIntrinsic>(i))
        fail(fn.getName() + ": forbidden MemIntrinsic in TLB IR");
      Value *memPtr = nullptr;
      if (auto *li = dyn_cast<LoadInst>(&i)) memPtr = li->getPointerOperand();
      else if (auto *si = dyn_cast<StoreInst>(&i)) memPtr = si->getPointerOperand();
      else if (auto *rmw = dyn_cast<AtomicRMWInst>(&i)) memPtr = rmw->getPointerOperand();
      else if (auto *cx = dyn_cast<AtomicCmpXchgInst>(&i)) memPtr = cx->getPointerOperand();
      if (memPtr) {
        SmallVector<const Value *, 4> objs;
        getUnderlyingObjects(memPtr, objs);
        for (auto *v : objs) {
          if (isa<AllocaInst>(v) || isa<Argument>(v) || isa<GlobalValue>(v)) continue;
          if (auto *cb = dyn_cast<CallBase>(v)) {
            if (auto *cal = cb->getCalledFunction();
                cal && cal->getName() == "__lift_tlb_ptr")
              continue;
          }
          fail(fn.getName() + ": raw guest memory access escaped TLB helpers");
        }
      }
      if (auto *c = dyn_cast<CallInst>(&i)) {
        auto *cal = c->getCalledFunction();
        if (!cal || !isTlbHelperName(cal->getName())) continue;
        // Prove every CFG path into c executes a store to m->lift_fault_pc
        // (or an earlier __lift_tlb_* call).
        auto blockHasFaultPc = [&](BasicBlock *bb, Instruction *stopAt) -> int {
          // 1 = found store/helper, 0 = continue to preds, -1 = reached entry without store
          Instruction *cur = stopAt ? stopAt->getPrevNode() : bb->getTerminator();
          for (; cur; cur = cur->getPrevNode()) {
            if (auto *st = dyn_cast<StoreInst>(cur)) {
              APInt off(64, 0);
              if (st->getPointerOperand()->stripAndAccumulateConstantOffsets(dl, off, true) == state &&
                  off.getZExtValue() == LIFT_OFF_FAULT_PC)
                return 1;
            }
            if (auto *prevC = dyn_cast<CallInst>(cur)) {
              if (auto *pc = prevC->getCalledFunction();
                  pc && isTlbHelperName(pc->getName()))
                return 1;
            }
          }
          return bb == &fn.getEntryBlock() ? -1 : 0;
        };
        bool ok = true;
        int local = blockHasFaultPc(c->getParent(), c);
        if (local == -1) ok = false;
        else if (local == 0) {
          SmallPtrSet<BasicBlock *, 16> visited;
          SmallVector<BasicBlock *, 16> work;
          for (BasicBlock *pred : predecessors(c->getParent())) work.push_back(pred);
          if (work.empty()) ok = false;
          while (!work.empty() && ok) {
            BasicBlock *bb = work.pop_back_val();
            if (!visited.insert(bb).second) continue;
            int r = blockHasFaultPc(bb, nullptr);
            if (r == -1) ok = false;
            else if (r == 0) {
              if (pred_empty(bb)) ok = false;
              else for (BasicBlock *pred : predecessors(bb)) work.push_back(pred);
            }
          }
        }
        if (!ok) {
          errs() << "MISSING fault_pc before: " << *c << "\nIN FN:\n" << fn << "\n";
          fail(fn.getName() + ": TLB helper call missing preceding lift_fault_pc store");
        }
      }
    }
  }
}

void expandTlbFunctions(Image &image, StringRef fileBytes, ArrayRef<Block> regions,
                        const CheckSpace &check) {
  check(regions.size() * sizeof(Unit), 0);
  image.units.reserve(regions.size());
  for (auto &region : regions) {
    if (region.end <= region.pc) continue;
    Block entry{region.pc, region.pc + 1, region.bytes.take_front(1), region.weight, true};
    size_t idx = image.blocks.size();
    image.blocks.push_back(entry);
    image.units.push_back({region, idx, 1});
  }
  errs() << "tlb functions=" << image.units.size() << "\n";
  if (image.units.empty()) fail("no eligible TLB functions");
  (void)fileBytes;
}

TlbEmitter makeTlbEmitter(LLVMContext &ctx, StringRef fileBytes,
                          const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &execSegs,
                          StringRef target, bool arm) {
#ifndef LIFT_PRIVATE_INSTALL
  remill::SetShareDirectory(REMILL_SHARE_DIR);
#endif
  auto arch = remill::Arch::Get(ctx, "linux", "amd64");
  if (!arch) fail("missing amd64 decoder");
  auto sem = remill::LoadArchSemantics(arch.get());
  if (!sem) fail("missing amd64 semantics");
  // Strip noalias metadata so InlineFunction stays fast and clean.
  for (auto &f : *sem) {
    for (auto &a : f.args()) a.removeAttr(Attribute::NoAlias);
    std::vector<Instruction *> dead;
    for (auto &i : instructions(f)) {
      i.setMetadata(LLVMContext::MD_noalias, nullptr);
      i.setMetadata(LLVMContext::MD_alias_scope, nullptr);
      if (auto *cb = dyn_cast<CallBase>(&i))
        for (unsigned k = 0; k < cb->arg_size(); ++k)
          cb->removeParamAttr(k, Attribute::NoAlias);
      if (isa<NoAliasScopeDeclInst>(i)) dead.push_back(&i);
    }
    for (auto *i : dead) i->eraseFromParent();
  }
  std::shared_ptr<Module> keepSem = std::move(sem);
  std::shared_ptr<const remill::Arch> keepArch = std::move(arch);
  auto segsCopy = execSegs;
  (void)target;
  // fileBytes points into the caller-owned guest buffer for the full translate() call.
  return [keepArch, keepSem, fileBytes,
          segsCopy = std::move(segsCopy), arm](
             Module &dest, const Unit &unit) -> std::vector<uint32_t> {
    TlbLifter lifter(keepArch.get(), keepSem.get(), fileBytes, segsCopy, arm);
    std::string fnName = "block_" + instance(unit.region.pc);
    Function *fn = lifter.liftUnit(unit, fnName);
    bool ok = inlineSemanticsTlb(fn, arm);
    if (!ok) fail("unsupported Remill intrinsic in TLB function " + fnName);
    remill::MoveFunctionIntoModule(fn, &dest);
    fn = dest.getFunction(fnName);
    localiseStateTlb(fn);
    useMachineTlb(fn);
    fn->removeFnAttr(Attribute::OptimizeNone);
    fn->removeFnAttr(Attribute::NoInline);
    fn->removeFnAttr("frame-pointer");
    if (verifyModule(dest, &errs())) fail("invalid pre-opt TLB IR");
    runOptTlb(dest);
    if (arm) lowerAtomicsArm64Dmb(dest);
    // Collect resume PCs; table.cc maps each directly to block_<lo> with no thunks.
    std::vector<uint32_t> resumePcs;
    for (uint64_t r : lifter.resume) {
      if (r <= unit.region.pc || r >= unit.region.end || r > UINT32_MAX) continue;
      resumePcs.push_back(uint32_t(r));
    }
    auditTlb(dest);
    if (verifyModule(dest, &errs())) fail("invalid post-opt TLB IR");
    if (getenv("LIFT_TLB_STATS")) {
      static std::mutex statsMu;
      std::lock_guard<std::mutex> lock(statsMu);
      errs() << fnName << " lifted=" << lifter.liftedInsns
             << " bounced=" << lifter.bouncedInsns
             << " resumes=" << resumePcs.size();
      for (auto &[k, v] : lifter.bouncedNames) errs() << " " << k << ":" << v;
      errs() << "\n";
    }
    return resumePcs;
  };
}
