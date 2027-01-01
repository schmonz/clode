// A hand-written translated library. The test writes liftguest-id.h from the
// guest ELF, so the build id and function address are never copied by hand.
#include "liftabi.h"
#include "liftguest-id.h"

static const uint8_t guest_id[] = LIFT_GUEST_ID_BYTES;
extern const struct LiftEnt entries[8];
// The loader tests expand the eight live ranges into a large ordered table.
static const struct LiftRange ranges[1024] = {
  {LIFT_GUEST_ADD, LIFT_GUEST_ADD + 4},
  {LIFT_GUEST_PARTIAL, LIFT_GUEST_PARTIAL_SECOND + 4},
  {LIFT_GUEST_SPIN, LIFT_GUEST_SPIN_END},
  {LIFT_GUEST_POLL, LIFT_GUEST_POLL_END},
  {LIFT_GUEST_CHANGE, LIFT_GUEST_CHANGE + 6},
  {LIFT_GUEST_WAIT, LIFT_GUEST_WAIT_END},
  {LIFT_GUEST_BAD, LIFT_GUEST_BAD_END},
  {LIFT_GUEST_RECURSIVE, LIFT_GUEST_RECURSIVE_END},
};

// Task 5 will place this function in the table. The guest's L_add returns 42;
// this version returns 1042 and advances the guest's stack past its return PC.
__attribute__((used, visibility("hidden"))) void *L_add(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  uint64_t *return_pc = (uint64_t *)(uintptr_t)(regs[4] + LIFT_SKEW);
  uint64_t next = *return_pc;
  (void)pc;
  (void)depth;
  regs[0] = regs[7] + regs[6] + 1000;
  regs[4] += 8;
  return (void *)(uintptr_t)next;
}

__attribute__((used, visibility("hidden"))) void *L_change(void *machine, uint64_t pc, void *depth) {
  return L_add(machine, pc, depth);
}

__attribute__((used, visibility("hidden"))) void *L_wait(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  volatile int *state = (volatile int *)(uintptr_t)(regs[7] + LIFT_SKEW);
  uint64_t *return_pc = (uint64_t *)(uintptr_t)(regs[4] + LIFT_SKEW);
  (void)depth;
  state[0] = 2;
  for (;;) {
    if (*(volatile uint8_t *)(m + LIFT_OFF_ATTENTION)) return (void *)(uintptr_t)pc;
    if (state[1]) {
      regs[0] = 1042;
      regs[4] += 8;
      return (void *)(uintptr_t)*return_pc;
    }
  }
}

__attribute__((used, visibility("hidden"))) void *L_bad(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  (void)pc;
  (void)depth;
  regs[0] = *(volatile uint8_t *)(uintptr_t)(regs[7] + LIFT_SKEW);
  return (void *)(uintptr_t)pc;
}

__attribute__((used, visibility("hidden"))) void *L_recursive(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  uint64_t count = regs[7], rsp = regs[4];
  uintptr_t left = (uintptr_t)depth;
  ++*(volatile unsigned long *)(uintptr_t)(LIFT_GUEST_RECURSIVE_SEEN + LIFT_SKEW);
  while (left && count && !*(volatile uint8_t *)(m + LIFT_OFF_ATTENTION)) {
    rsp -= 8;
    *(uint64_t *)(uintptr_t)(rsp + LIFT_SKEW) = count;
    rsp -= 8;
    *(uint64_t *)(uintptr_t)(rsp + LIFT_SKEW) = LIFT_GUEST_RECURSIVE_AFTER_CALL;
    --count;
    --left;
  }
  regs[7] = count;
  regs[4] = rsp;
  return (void *)(uintptr_t)pc;
}

// Do the first half of L_partial and return its next instruction to Blink.
__attribute__((used, visibility("hidden"))) void *L_partial(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  (void)pc;
  (void)depth;
  regs[0] = regs[7] + 1000;
  return (void *)(uintptr_t)LIFT_GUEST_PARTIAL_SECOND;
}

// At each backward jump, leave promptly when Blink needs to deliver a signal.
__attribute__((used, visibility("hidden"))) void *L_spin(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  volatile int *ticks = (volatile int *)(uintptr_t)(regs[7] + LIFT_SKEW);
  (void)pc;
  (void)depth;
  for (;;) {
    if (*ticks >= 200) {
      uint64_t *return_pc = (uint64_t *)(uintptr_t)(regs[4] + LIFT_SKEW);
      regs[0] = *ticks + 1000;
      regs[4] += 8;
      return (void *)(uintptr_t)*return_pc;
    }
    if (*(volatile uint8_t *)(m + LIFT_OFF_ATTENTION))
      return (void *)(uintptr_t)LIFT_GUEST_SPIN_JMP;
  }
}

__attribute__((used, visibility("hidden"))) void *L_poll(void *machine, uint64_t pc, void *depth) {
  uint8_t *m = machine;
  uint64_t *regs = (uint64_t *)(m + LIFT_OFF_REGS);
  uint64_t *return_pc = (uint64_t *)(uintptr_t)(regs[4] + LIFT_SKEW);
  (void)pc;
  (void)depth;
  if (__atomic_load_n(m + LIFT_OFF_ARM, __ATOMIC_ACQUIRE))
    return (void *)(uintptr_t)LIFT_GUEST_POLL_READ;
  regs[0] = *(uint8_t *)(uintptr_t)(regs[7] + LIFT_SKEW) + 1000;
  regs[4] += 8;
  return (void *)(uintptr_t)*return_pc;
}

__attribute__((visibility("default"))) const struct LiftLib lift_lib = {
  .magic = LIFT_MAGIC,
  .abi = LIFT_ABI,
  .memory = LIFT_MEMORY_DIRECT,
  .bits = 3,
  .nranges = 8,
  .idsize = sizeof guest_id,
  .skew = LIFT_SKEW,
  .idaddr = LIFT_GUEST_ID_ADDR,
  .id = guest_id,
  .table = entries,
  .ranges = ranges,
};
