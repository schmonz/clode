# Node.js for naude

- **Pins and patches.** naude embeds a prebuilt Node.js distribution with no patch series.
  Its [version and archive checksums](../deps/clode/node-pin.json) are independent of the build toolchain.
- **Licenses.** The distribution's [LICENSE](https://github.com/nodejs/node/blob/v24.24.0/LICENSE)
  includes third-party notices.
- **Build.** Run `./clode-native build naude` after building clode.
  The [assembler](../scripts/build-naude.mjs) packages the [entry point](../libexec/naude-entry.cjs)
  as a [single executable application](../libexec/naude-sea.cjs) with
  [platform signing](../scripts/sea-sign.cjs).
- **Checks.** See [pins](../test/runtimes/node/node-pins-agree.test.cjs), [assembly](../test/runtimes/node/naude-build.test.cjs),
  [startup](../test/runtimes/node/naude-entry.test.cjs) and [SEA](../test/runtimes/node/naude-sea.test.cjs).
