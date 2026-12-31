# Blink for baude

- **Pins and patches.** [PIN](PIN) identifies Blink and the x86-64 musl loader.
  The build applies [Blink patches](patches/) in filename order.
- **Licenses.** The build installs the [Blink license](LICENSE.blink) beside the emulator
  and the [musl license](LICENSE.musl) under the loader's musl directory.
- **Build.** Run [`sh scripts/build-blink.sh OUTDIR`](../scripts/build-blink.sh) at the repository root.
  The [loader fetcher](../scripts/build/fetch-musl-loader.sh) verifies the archive and the extracted loader.
- **Checks.** See the [build script tests](../test/runtimes/blink/build-blink-script.test.cjs).
  Set `BLINK_BUILT` to the output directory for the [built emulator tests](../test/runtimes/blink/blink-build.test.cjs).
