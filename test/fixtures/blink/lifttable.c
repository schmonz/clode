// Guest memory, including the return address, stays in Blink.
#include "liftabi.h"
#include "liftguest-id.h"

static const uint8_t guest_id[] = LIFT_GUEST_ID_BYTES;
extern const struct LiftEnt entries[8];
static const struct LiftRange ranges[] = {
#ifdef LIFT_GUEST_PREFIX
  {LIFT_GUEST_ENTERED, LIFT_GUEST_ENTERED_RET},
  {LIFT_GUEST_WAIT_AGAIN, LIFT_GUEST_WAIT_RET},
  {LIFT_GUEST_PREFIX, LIFT_GUEST_RETURN},
#endif
  {LIFT_GUEST_PARTIAL, LIFT_GUEST_PARTIAL_SECOND},
};

// Do the first half of L_partial and return its next instruction to Blink.
__attribute__((used, visibility("hidden"))) void *L_partial(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  (void)pc;
  (void)depth;
  regs[0] = regs[7] + 1000;
  return (void *)(uintptr_t)LIFT_GUEST_PARTIAL_SECOND;
}

#ifdef LIFT_GUEST_PREFIX
// Private to this library. A guest store before entry cannot prove that
// the worker has started running the translation.
static int entered;
__attribute__((visibility("hidden"))) void *L_entered(void *machine, uint64_t pc, void *depth) {
  uint64_t *regs = (uint64_t *)((uint8_t *)machine + LIFT_OFF_REGS);
  regs[0] = __atomic_load_n(&entered, __ATOMIC_ACQUIRE);
  return (void *)(uintptr_t)LIFT_GUEST_ENTERED_RET;
}

// Blink has stored the start marker. Stay in native code until retirement
// asks us to leave. The marker in eax distinguishes this from ordinary L_wait.
__attribute__((visibility("hidden"))) void *L_wait_again(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  __atomic_store_n(&entered, 1, __ATOMIC_RELEASE);
  while (!__atomic_load_n(m + LIFT_OFF_ATTENTION, __ATOMIC_ACQUIRE)) {}
  regs[0] = 1042;
  return (void *)(uintptr_t)LIFT_GUEST_WAIT_RET;
}

// Two separate markers distinguish entry before the fault and after retry.
__attribute__((visibility("hidden"))) void *L_prefix(void *machine, uint64_t pc, void *depth) {
  uint64_t *regs = (uint64_t *)((uint8_t *)machine + LIFT_OFF_REGS);
  regs[0] = 1007;
  return (void *)(uintptr_t)LIFT_GUEST_ACCESS;
}

// Count entry without changing guest state. A retry after the signal must
// complete in Blink before it can attempt this translation again.
static int access_count;
__attribute__((visibility("hidden"))) void *L_access(void *machine, uint64_t pc, void *depth) {
  ++access_count;
  return (void *)(uintptr_t)pc;
}

__attribute__((visibility("hidden"))) void *L_resume(void *machine, uint64_t pc, void *depth) {
  uint64_t *regs = (uint64_t *)((uint8_t *)machine + LIFT_OFF_REGS);
  regs[0] = (uint32_t)(regs[0] + 35 + 2000 * access_count);
  return (void *)(uintptr_t)LIFT_GUEST_RETURN;
}
#endif

#ifdef FIXTURE_IDENTITIES
__attribute__((visibility("default"))) const struct LiftLib2 lift_lib = {
  .base = {
#else
__attribute__((visibility("default"))) const struct LiftLib lift_lib = {
#endif
  .magic = LIFT_MAGIC,
#ifdef FIXTURE_IDENTITIES
  .abi = LIFT_ABI_IDENTIFIED,
#else
  .abi = LIFT_ABI,
#endif
  .memory = LIFT_MEMORY_REGISTERS,
  .bits = 3,
  .nranges = sizeof(ranges) / sizeof(ranges[0]),
  .idsize = sizeof guest_id,
  .skew = 0,
  .idaddr = LIFT_GUEST_ID_ADDR,
  .id = guest_id,
  .table = entries,
  .ranges = ranges,
#ifdef FIXTURE_IDENTITIES
}, FIXTURE_IDENTITIES
#endif
};
