# tjs for quaude and the clode builder

- **Pins and patches.** [PINS.md](PINS.md) identifies txiki.js and its QuickJS-ng submodule.
  [Patch order](patch-order.cjs) assigns the [patches](patches/) to their source trees.
- **Licenses.** See the pinned [txiki.js LICENSE](https://github.com/saghul/txiki.js/blob/5133e8a48d57d0634705915537247c8abcc4d6de/LICENSE)
  and [QuickJS-ng LICENSE](https://github.com/quickjs-ng/quickjs/blob/7b5f588e0f9b643e2996f291bfc861abeaceddc2/LICENSE).
- **Build.** Run `./build.sh` at the repository root. The [tjs builder](../scripts/build-tjs.cjs)
  prepares the sources and compiles the engine. Target-specific inputs include
  the [atomic shim](atomic-shim.c) and [Cosmopolitan overlay](cosmo/).
- **Checks.** Start with [patch bases](../test/runtimes/tjs/engine-patch-base.test.cjs) and
  [builder boot](../test/runtimes/tjs/build-tjs-boot.test.cjs). See also the
  [bytecode oracle](bc-le-oracle.mjs) and [CA bundle provenance](tls-cacert-provenance.json).
