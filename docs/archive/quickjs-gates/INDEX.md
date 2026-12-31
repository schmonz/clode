# QuickJS Gate Archive

Historical evaluation scripts, probes, and result logs moved from `spike/quickjs/` on 2026-12-31.
Active VM/Docker rig helpers live under `ci/rigs/`; cited engine findings live under `docs/findings/engine/`.
Live engine inputs live under `engine/`.

| Path | Purpose | Status / replacement |
|---|---|---|
| `README.md` | Original QuickJS spike overview | Archived; see `engine/PINS.md` |
| `boot/cjs-loader.js`, `boot/run-boot.sh` | Gate 4 CommonJS boot probe | Replaced by `libexec/node-shim/loader.cjs` |
| `inventory.cjs` | Gate 2 API surface inventory probe | Replaced by `scripts/ci/every-carve.mjs` and `scripts/probe/apicheck.mjs` |
| `measure-mem.sh` | Gate 3 memory measurement helper | Archived measurement helper |
| `probe.js` | Early engine capability probe | Archived; see `test/shim/` and `test/runtimes/tjs/` |
| `results/gate1-bundle.md` | Gate 1 bundle lowering check | Archived historical result |
| `results/gate1-syntax.md` | Gate 1 QuickJS syntax check | Archived historical result |
| `results/gate2-gap-matrix.md` | Gate 2 gap matrix | Superseded by `test/shim-surface/` and `test/fidelity/` |
| `results/gate2-inventory.json`, `results/gate2-inventory.md` | Gate 2 API inventory snapshot | Archived snapshot |
| `results/gate2-probe-darwin-arm64.md` | Gate 2 darwin-arm64 probe log | Archived historical result |
| `results/gate3-mem-darwin-arm64.md` | Gate 3 memory measurement log | Archived historical result |
| `results/gate4-walls.md` | Gate 4 initial boot walls | Archived; tracked walls live in `BACKLOG.md` |
| `results/phase2-m1-toolchain.md` | Phase 2 M1 toolchain note | Archived historical result |
| `results/phase2-m2-version.md` | Phase 2 M2 `--version` note | Archived historical result |
| `results/phase2-m3b-subscription-auth.md` | Phase 2 M3b subscription auth note | Archived historical result |
| `results/phase2-m4-netbsd-aarch64.md` | Phase 2 M4 NetBSD arm64 note | Superseded by `docs/findings/engine/phase3-netbsd-aarch64-scorecard.md` |
| `results/phase3-sparc-s2-tjs.md` | Phase 3 SPARC stage 2 tjs note | Archived historical result |
| `syntax/*.js`, `syntax/*.mjs`, `syntax/*.sh` | Gate 1 syntax and bundle probes | Archived historical probes |

Note: `.gitignore` retains `spike/quickjs/vendor/` for local scratch caches until operators move them.
Historical comments inside `engine/`, `scripts/build-tjs.cjs`, `scripts/tjs-legs.mjs`, `libexec/node-shim/loader.cjs`, and frozen `test/fidelity/RESULTS.md` intentionally remain unchanged to preserve engine/driver identities.
