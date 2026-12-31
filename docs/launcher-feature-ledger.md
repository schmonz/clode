# What each JS-era patch becomes at 2.1.339

Up to Claude Code 2.1.337, clode carved upstream's JavaScript and patched it
(`libexec/extract-claude-js.cjs`). From 2.1.339 upstream is machine code and cannot be patched,
so clode is its external launcher instead. This ledger gives every JS-era patch site one row:
**launcher** (something the launcher does now, named) or **dropped** (native upstream does it
itself, or the reason for the patch is gone). `test/launcher/launcher-feature-ledger.test.cjs` keeps it
complete: a patch site in the code with no row here fails the test, and so does a row for a site
that no longer exists.

The tjs/quaude path (`UPSTREAM_PIN`, 2.1.337) still applies all of these patches. This ledger is
about the machine-code path only.

## What the launcher does, in one place

- `CLAUDE_CODE_PROCESS_WRAPPER` is set to clode on every non-Windows platform (`launchEnv` in
  `libexec/clode-launch.cjs`), so upstream's self-spawns come back through clode.
- On the baude route (not on Windows), `CLAUDE_CODE_SHELL_PREFIX` is set to
  `${clodeDataDir}/baude-shell/baude-shell-prefix` (`baudeShellPrefix`, `BAUDE_SHELL_PREFIX`), which unaliases and
  unsets the shell snapshot's grep, rg and find (they run the x86-64 claude, which the host's shell cannot exec), so
  the Bash tool's grep, rg and find are the host's own. Hooks and stdio MCP servers go through the prefix too, and
  are run unchanged under `sh -c`, as 2.1.353 ran a hook's outer shell (`/bin/sh -c`, measured with SHELL unset
  and with SHELL=/bin/bash); a Bash-tool command without the snapshot source goes to bash or zsh. With it go
  `CLODE_BAUDE_SHELL_SCRIPT` (the script's path, so a nested clode knows the prefix is clode's and keeps the
  user's) and `CLODE_BAUDE_USER_PREFIX` (the
  user's own prefix, run by the script, split at its last " -" as upstream splits it). Measured on 2.1.353
  natively on linux-x64 with a mock API (2026-12-23):
  - `type grep find` answered `/usr/bin/grep` and `/usr/bin/find`, grep and find exited 0, rg (absent) 127;
  - a PostToolUse hook ran (as `/bin/sh -c '<prefix> <hook>'`) and two stdio MCP spawns (the prefix itself, with the
    quoted command line as its one argument) went through it, with nothing on stderr;
  - a user prefix `<logger> -v` received `-v` and then the command, for the Bash tool, the hook and the MCP spawns;
  - upstream splits a prefix at its last " -" (`/p/log.sh -x -y` failed as `/p/log.sh -x`; `/p/a -b/log.sh` as `/p/a`),
    so a script path with " -" is refused;
  - the Bash tool's commands see `CLAUDE_CODE_SHELL_PREFIX` in their environment.
  Under baude on a non-x86 host: UNVERIFIED.
- Update mode, by route (`updateModeFor`). Mode B (the native routes): upstream's own updater
  writes into `versions/`; clode selects, prepares and prunes. Mode A (the baude route): clode
  sets `DISABLE_UPDATES=1`, `clode update` fetches into clode's own `baude-inputs/` (never
  upstream's `versions/`), and a typed `claude update` runs `clode update`.
- `clode install` writes `~/.local/bin/claude` and replaces only upstream's own link or an earlier
  clode link. Upstream's CHANGELOG
  (<https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md>) documents that it honors an
  external launcher: under 2.1.207, "Fixed the auto-updater overwriting a custom launcher script or
  symlink at `~/.local/bin/claude` on every release; `/doctor` now reports an externally managed
  launcher"; under 2.1.208, "Added `CLAUDE_CODE_PROCESS_WRAPPER`". That is
  documentation, not a runtime measurement; the runtime behavior is UNVERIFIED here, except where a
  row cites a commit that measured it.
- Machine-code upstream has its own `/doctor`, autoupdater and bundled tools. Each dropped row below
  says what upstream does instead; unless the row cites a measurement, that is UNVERIFIED.

## Ledger

One row per patch site. The id is the key of a hook in `GRAPH_HOOKS` (`libexec/extract-claude-js.cjs`).
Decision is `launcher`, `launcher (TODO: ...)` (a replacement that is still new launcher work), or `dropped`.

| id | decision | what replaces it, or why dropped |
| --- | --- | --- |
| `doctor` | dropped | Contributed bun-shim's host-applet flag skew (ugrep, bfs) to `/doctor`'s Installation warnings. Machine-code upstream carries its own bundled tools, so there is no host-applet skew to report, and it has its own `/doctor`. UNVERIFIED: not measured on a machine-code upstream. |
| `snapshot_bridge` | dropped | Forced the shell snapshot early so the skew findings existed before `/doctor` read them. Its only consumer, `doctor`, is dropped. |
| `autoupdater` | launcher | The in-TUI pkg-manager updater was turned into notify-only. Now `updateModeFor` picks who updates: mode A, `launchEnv` sets `DISABLE_UPDATES=1` (updates by `clode update`); mode B, upstream's updater writes `versions/` and clode selects and prunes. |
| `native_autoupdater` | launcher | Same replacement as `autoupdater`: mode A turns upstream's updater off with `DISABLE_UPDATES=1`; mode B lets it write `versions/`, which `selectVersion` and `pruneVersions` then manage. |
| `legacy_autoupdater` | dropped | Guarded the npm-local and npm-global install-type dispatch of the JS build. The launcher runs a binary from `versions/`, not an npm install, and in mode A `DISABLE_UPDATES=1` turns upstream's updater off whatever its install type. UNVERIFIED that machine-code upstream never reaches an npm dispatch when launched through clode. |
| `manual_update` | launcher | `claude update` was routed to clode's notice. Now `clode update` (`updateVersions`) fetches the newest upstream into `baude-inputs/` and prepares it in mode A, and `launch` sends a typed `claude update` there (`runUpdate`): upstream's own, under `DISABLE_UPDATES=1`, only prints "Updates are disabled by your administrator" and exits 0 (measured 2026-12-19 natively on 2.1.353 with a temp HOME; the measurement is cited beside `UPDATE_REDIRECT` in `libexec/clode-launcher.cjs`); in mode B `claude update` is upstream's own and writes `versions/` (measured natively, no Blink and no clode: Task 8, commit 57060ae7's body, "Native control ... So B holds natively"). |
| `update_notice` | launcher (TODO: tell a mode A user a newer upstream exists) | The JS build put a "newer upstream" notice in `/doctor` warnings. In mode B upstream's own notice and updater do this. In mode A `DISABLE_UPDATES=1` silences upstream's notice and `launch` does not check for a newer version, so nothing tells the user; a pre-launch check through `libexec/clode-update.cjs` would. |
| `remote_control` | dropped | Switched Remote Control off because quaude's engine had no WebSocket transport. Machine-code upstream has its own transport, so there is nothing to switch off. UNVERIFIED: not measured on a machine-code upstream. |
| `update_hint` | dropped | Rewrote upstream's npm remediation hints (`npm i -g ...`) into clode's wording. Native upstream words its own hints, and the launcher is the "externally managed launcher" that `/doctor` names. UNVERIFIED: both are upstream's documented behavior (CHANGELOG 2.1.207), not measured. |
| `embedded_asset_reader` | dropped | Made the carved JS read Bun-embedded assets from the carve instead of the filesystem. Machine-code upstream reads its own embedded assets. UNVERIFIED: not measured. |
| `builtin_plugin_bundled` | dropped | Made the carved JS take the bundled branch for built-in plugin hooks modules (it was not a Bun standalone). Machine-code upstream is its own standalone and takes that branch itself. UNVERIFIED: not measured. |
| `keychain_capability` | dropped | Chose upstream's plaintext store when an old macOS `security(1)` (Mavericks) could not do what the keychain store asks. Machine-code upstream picks its own credential store; the baude route has no macOS host yet. UNVERIFIED: not measured. |
