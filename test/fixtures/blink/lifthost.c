// A hand-written translated library. The test writes liftguest-id.h from the
// guest ELF, so the build id and function address are never copied by hand.
#include "liftabi.h"
#include "liftguest-id.h"

static const uint8_t guest_id[] = LIFT_GUEST_ID_BYTES;
static const struct LiftEnt entries[2] = {{0, 0}, {0, 0}};
static const struct LiftRange ranges[] = {{LIFT_GUEST_ADD, LIFT_GUEST_ADD + 4}};

// Task 5 will place this function in the table. The guest's L_add returns 7;
// this version returns 1007 and advances the guest's stack past its return PC.
__attribute__((used)) void *L_add(void *machine, uint64_t pc, void *depth) {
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

__attribute__((visibility("default"))) const struct LiftLib lift_lib = {
  .magic = LIFT_MAGIC,
  .abi = LIFT_ABI,
  .memory = LIFT_MEMORY_DIRECT,
  .bits = 1,
  .nranges = 1,
  .idsize = sizeof guest_id,
  .skew = LIFT_SKEW,
  .idaddr = LIFT_GUEST_ID_ADDR,
  .id = guest_id,
  .table = entries,
  .ranges = ranges,
};
