# clode: Claude Code, everywhere

When your OS isn't popular or your computer isn't recent, how do you run Claude Code?

[Download clode](https://github.com/schmonz/clode/releases/latest/) to your fastest machine, then build `quaude`s for your whole collection:

```sh
mv clode-* clode && chmod +x clode
./clode build --list-targets
for i in macos-arm64 windows-amd64 macos-ppc netbsd-sparc linux-s390x; do
  ./clode --verbose build --target $i --out quaude-$i
done
```

`quaude-macos-arm64` and `quaude-windows-amd64` might not be that interesting. Claude Code already ships for those platforms. But `quaude-macos-ppc`, `quaude-netbsd-sparc`, `quaude-linux-s390x`?

Have fun.

## What? How?!?

This repo contains no Anthropic code, only a tool that, by request:

1. Fetches upstream `claude` (nearest match for your target OS and arch)
2. Extracts its embedded JavaScript
3. Rebases Bun-specific calls onto Node equivalents
4. Backs Node API with (mostly) [txiki.js](https://txikijs.org)
5. Compiles to [QuickJS-NG](https://quickjs-ng.github.io/quickjs/) bytecode
6. Writes `quaude`

(If your host is Node-compatible and you want that runtime instead,
`clode build naude` writes `naude`, replacing steps 4 and 5 with an embedded Node interpreter.)

## Running newer upstream releases (`baude`)

`clode install` links `~/.local/bin/claude` to `clode` (or invoke `clode run`).
On hosts without a native Claude Code binary, it fetches upstream
`linux-x64-musl` `claude`, wraps it with a patched
[Blink](https://github.com/jart/blink) emulator as a single `baude` executable,
and runs it. Ordinary releases do not yet ship pre-translated speed-up libraries.

## Runtime dependencies

For day-to-day `quaude` tool use:

- `bash`
- `bfs` >= 3.x (built with Oniguruma)
- `ugrep` >= 7.5.0

For `clode build` to extract embedded assets that are compressed in `claude` 2.1.251 and up:

- `zstd` (or `unzstd` or `zstdcat`)

## Updating `quaude`

Run `clode fetch claude` and `clode build` again.

## Updating `clode`

Manually [download latest clode](https://github.com/schmonz/clode/releases/latest/).

The released OpenBSD clode is built on OpenBSD 7.9 and does not run on 8.0 (ld.so cannot load `libc.so.103.0`); on 8.0, build clode from source until the release moves to 8.0 (docs/baude-reliability.md, "The shipped clode on OpenBSD 8.0 amd64").

## Beware

Some features are at least temporarily missing: computer-use,
image/sharp, audio capture, runtime TypeScript, MSAL, and perhaps
other `Bun.*` stubs.

`clode` is a hilarious hack that will inevitably stop working. It
attempts to be reasonably robust against many failure modes, but
can't possibly defend against all of them. Run `quaude` on your
weird computer while you still can.
