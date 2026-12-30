// Candidate boundaries only. The translator checks each instruction anew.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <set>
#include <vector>
extern "C" {
#include <xed/xed-interface.h>
}

struct Segment {
  uint32_t pc;
  std::vector<uint8_t> bytes;
  std::vector<bool> padding;
};

static bool word(uint32_t &n) {
  uint8_t b[4];
  if (fread(b, 1, 4, stdin) != 4) return false;
  n = b[0] | b[1] << 8 | b[2] << 16 | uint32_t(b[3]) << 24;
  return true;
}

int main() {
  uint32_t count, last = 0, left = 256 << 20;
  if (!word(count) || !count || count > 1024) return 1;
  std::vector<Segment> code(count);
  for (auto &s : code) {
    uint32_t n;
    if (!word(s.pc) || !s.pc || s.pc < last || !word(n) || !n ||
        n > left || n > UINT32_MAX - s.pc) return 1;
    left -= n;
    last = s.pc + n;
    s.bytes.resize(n);
    if (fread(s.bytes.data(), 1, n, stdin) != n) return 1;
  }
  if (getchar() != EOF || ferror(stdin)) return 1;

  xed_tables_init();
  std::set<uint32_t> starts;
  for (auto &s : code) {
    s.padding.resize(s.bytes.size());
    bool padding = true;
    for (size_t i = 0; i < s.bytes.size();) {
      if (s.bytes[i] == 0xcc) {
        s.padding[i] = true;
        padding = true;
        ++i;
        continue;
      }
      if (padding) starts.insert(s.pc + i);
      padding = false;
      xed_decoded_inst_t x;
      xed_decoded_inst_zero(&x);
      xed_decoded_inst_set_mode(&x, XED_MACHINE_MODE_LONG_64, XED_ADDRESS_WIDTH_64b);
      const auto n = std::min<size_t>(15, s.bytes.size() - i);
      if (xed_decode(&x, s.bytes.data() + i, n) == XED_ERROR_NONE) {
        i += xed_decoded_inst_get_length(&x);
        if (xed_decoded_inst_get_iclass(&x) == XED_ICLASS_CALL_NEAR &&
            xed_decoded_inst_get_branch_displacement_width(&x)) {
          const int64_t target = int64_t(s.pc + i) + xed_decoded_inst_get_branch_displacement(&x);
          if (target > 0 && target < last) starts.insert(uint32_t(target));
        }
      } else {
        ++i;
      }
      if (starts.size() > 1000000) return 1;
    }
  }
  for (const auto &s : code) {
    const uint32_t end = s.pc + s.bytes.size();
    auto it = starts.lower_bound(s.pc);
    while (it != starts.end() && *it < end) {
      const auto pc = *it++;
      auto hi = it == starts.end() ? end : std::min(*it, end);
      while (hi > pc && s.padding[hi - 1 - s.pc]) --hi;
      if (hi > pc) printf("rt %x %u\n", pc, hi - pc);
    }
  }
  return fflush(stdout) || ferror(stdout);
}
