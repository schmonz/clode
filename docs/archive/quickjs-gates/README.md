# ARCHIVE — the measurements that chose this engine (universal-binaries phase 1)

**Archive since 2026-12-14.** The engine's live build inputs are in `engine/` (pins, patches,
atomic shim, CA provenance, bytecode oracle) and the scripts CI runs in its VM guests are in
`ci/guest/`. What is left here is evidence and the tools that produced it; nothing in a build
reads it.


Evidence-gathering scripts for the gates defined in
`docs/superpowers/specs/2026-07-05-universal-binaries-phase1-design.md`.
Nothing here ships, nothing is wired into clode, nothing runs in the test
suite. Scripts are deterministic and re-runnable so a future quickjs-ng /
txiki release (or newly acquired hardware) can be re-scored by re-running
them; results live in `results/` and are committed as evidence.

Layout:
- `PINS.md`          — moved to `engine/PINS.md`
- `vendor/`          — quickjs-ng + txiki checkouts/builds + dist tarballs (gitignored)
- `syntax/`          — Gate 1 micro-tests + bundle parse gate (with esbuild fallback)
- `inventory.cjs`    — Gate 2 Node-API surface scanner (runs under node)
- `probe.js`         — capability probe incl. endianness/KAT (runs under qjs/tjs/node)
- `measure-mem.sh`   — Gate 3 memory axis (peak RSS; macOS + NetBSD)
- `qemu/`            — Gate 3 anita driver, guest build script, RUNBOOK.md
- `boot/`            — Gate 4 CJS loader (written to graduate into node-shim) + runner
- `results/`         — committed evidence, one file per gate/target
