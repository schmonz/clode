# Three-Engine Daily-Drive Fidelity Recipe

A prescriptive, human-run checklist that surfaces where **naude** (clode's Node
SEA build) and **quaude** (clode's tjs build) diverge from upstream **Claude**
Code in daily-drive behavior, grounded in our real failure history plus the
failures we suspect are next — structured so every row converts into an
automated regression test. It is not a precision record-and-replay
differential engine; it is "here is what bit us, here is what we suspect bites
next," runnable in one sitting, that also audits which past fixes actually
have a guarding test. See
`docs/superpowers/specs/2026-07-18-three-engine-fidelity-recipe-design.md`
for the full design. Category **J** (Remote Control / WebSocket) was added
from the 2026-07-23 remote-control fidelity work, after the original spec.

## Legend

- **→** guards a real fix (regression) — must eventually cite a live test.
- **?** probes a suspected or OPEN gap — not yet confirmed to diverge.
- `[axes]` — the cross-cutting axes this row varies on: `platform`,
  `applets` (rg/bfs/ugrep), both (comma-separated), or `-` (none / runs once).

## Localization rule

For any diverging row, run it on all three engines (Claude / naude / quaude)
and localize by where the divergence appears:

- diverges at **quaude but not naude** ⇒ the tjs **engine / node-shim**.
- diverges at **naude too** ⇒ our **SEA / build / shim-shared-with-naude**.
- **all three agree** ⇒ fidelity holds for that row.

## Row shape

Each row: `| id | action | expected | axes | test |`

- `id` — stable, category letter + number (e.g. `A1`, `C2`).
- `action` — the exact thing to do, marked `→` or `?` per the legend above.
- `expected` — the unambiguous upstream (Claude) behavior.
- `axes` — comma-set from `{platform, applets}`, or `-`.
- `test` — the guarding automated test path, or `NEW` (a conversion task for
  a later pass to fill in).

---

## Intentional divergences

Deliberate departures from upstream Claude behavior. The scoping doctrine:
prefer a fix that *reduces* diffs; if a divergence is genuinely wanted, gate it
on a condition that is **false on the reference platform** so the harness sees
nothing; and if it must fire everywhere, make it a **knob** whose set value
reproduces upstream exactly, put it at a layer symmetric across naude+quaude,
and **pin it here** so it is subtracted, not discovered. An unconditional
divergence is allowed only with strong, documented justification recorded in
this table. Every row must cite a test that (a) bounds the divergence and (b)
proves the parity path.

| id | divergence | scope / when it fires | justification | knob → parity | pinned by |
|---|---|---|---|---|---|
| X1 | TTY mouse (1000/1001/1002/1003) + focus (1004) tracking defaulted OFF: enable escapes stripped from stdout, stray events dropped from stdin | quaude only (node-shim tty layer); fires on every platform | upstream's per-event redraw flood freezes the UI on constrained hardware (proven on Tiger: SGR motion flood starves keystrokes, login prompt unsubmittable) | `CLODE_TTY_MOUSE=1` / `CLODE_TTY_FOCUS=1` → byte-exact upstream passthrough | test/fidelity/tty-tracking-divergence.test.cjs |

The keychain fallback (darwin-AND-keychain-available → plaintext creds) is
**not** listed here: it is gated false-on-reference (a fidelity-test mac has
keychain available, so the gate never fires and behavior is identical to
Claude), so it needs no pin. See row A2.

---

## A. Config & credential persistence

| id | action | expected | axes | test |
|---|---|---|---|---|
| A1 | → theme + config survive relaunch (0-byte `~/.claude.json` from the fd-form `fs.writeFileSync` bug) | config persists across relaunch | platform | test/shim/node-shim-fs.test.cjs |
| A2 | ? credentials survive relaunch — the config-write fix likely repairs the file-based credential store (same atomic writer), UNVERIFIED; the macOS-keychain path is separate | credentials persist across relaunch | platform | NEW |
| A3 | ? per-project trust state persists (the `projects["<cwd>"]` map) | trust state persists | - | NEW |
| A4 | ? settings written mid-session (e.g. model switch) persist | mid-session setting change persists | - | NEW |

## B. Tool calls end-to-end

| id | action | expected | axes | test |
|---|---|---|---|---|
| B1 | → Bash tool runs a command and returns output (persistent-shell write-ack; tool rss baseline; numeric-fd inherit) | command output returned correctly | platform | test/shim/node-shim-child-process.test.cjs |
| B2 | ? each tool exercised once and compared: Read, Write, Edit, Grep, Glob, Bash, WebFetch (and TodoWrite / Task where relevant) | each tool's output matches upstream | applets on Grep/Glob | NEW |
| B4 | → agentic tool round-trips (Bash, Edit, Write, and a search: `grep` through the Bash tool, as scripts/probe/floor-probe.mjs B4 drives it, since 2.1.283 answers a Grep tool_use with "No such tool available: Grep") produce the correct client-observable under quaude | tool dispatched, side effect / tool_result correct | applets on the grep shadow | test/fidelity/agentic-tools.test.cjs |
| B3 | ? a tool that writes then a tool that reads back (round-trip integrity) | write-then-read round-trips correctly | - | NEW |
| B5 | → the Grep and Glob tools (kept by `--allowedTools Grep,Glob`) in every output mode, and `rg` typed into the Bash tool, one canned-mock turn in a BUILT quaude, on a PATH with no rg and with a tripwire rg first: every tool_result equals native's (they were broken in every mode since 2.1.185) | each tool_result byte-equal to native's recorded answer; no host rg run by Grep or Glob | platform, applets | test/fidelity/agentic-grep-glob.test.cjs |

## C. File I/O across sizes

| id | action | expected | axes | test |
|---|---|---|---|---|
| C1 | → write a small file (the 0-byte config class) | small file written correctly, non-zero | platform | test/shim/node-shim-fs.test.cjs |
| C2 | → produce a large (>64 KB) tool output / write a large file (Haiku pipe deadlock class) | large output/write completes, no deadlock | platform | test/shim/node-shim-large-output.test.cjs |
| C3 | ? read a large file (large Read output through the shim) | large file read correctly | platform | NEW |
| C4 | ? binary / non-UTF-8 content (Buffer vs Uint8Array read class) | binary content round-trips correctly | platform | NEW |
| C5 | → fs truncate (truncateSync / promises.truncate / FileHandle.truncate) matches node | truncate shrinks/extends like node (bundle uses it for output files + file edits) | - | test/shim/node-shim-truncate.test.cjs |
| C6 | → fs streaming layer (createReadStream / createWriteStream) + cpSync + realpathSync.native match node | readline-over-createReadStream (NDJSON scans) works; stream write round-trips; recursive copy | - | test/shim/node-shim-fs-streams.test.cjs |
| C7 | ? OPEN: `fs.watch` change events never fire — the shim returns a never-firing EventEmitter, while the pinned 2.1.218 bundle has FOUR `fs.watch(` call sites (3 first-party: `jobStateNameSync`, `useBgSessionPr`, an unref'd private-field watcher with an empty `catch {}`; 1 vendored chokidar). All swallow errors, so a dead watcher is indistinguishable from a quiet one — the exact silent-degradation shape that made the `fs.watchFile` stub cost a day on darwin-ppc. NOT found by a failure; found by auditing the wall tripwire's own rationale, which wrongly assumed all four were vendored dead code. What keeps it a wall is REACHABILITY on -p / interactive routes, which is UNVERIFIED | a change to a watched file fires the listener (reference: Node/Claude fire it) | platform | NEW (needs a reachability probe: run the 3 first-party paths under a shim whose `fs.watch` logs, and see whether any arms) |

## D. Process control (quit / signals / TTY)

| id | action | expected | axes | test |
|---|---|---|---|---|
| D1 | → `/quit` exits cleanly (O_NONBLOCK sync-open wedge) | clean exit, no wedge | platform | test/shim/node-shim-fs-nonblock.test.cjs |
| D2 | → Ctrl-Z self-suspends and resume repaints (raw-mode SIGTSTP handler; the crash-on-suspend regression) | suspend/resume works, TUI stays alive | platform | test/e2e/e2e-ctrlz-tui.test.cjs |
| D3 | → a killed child is reported as killed, not exit 0 | killed child reported as killed | platform | test/shim/node-shim-child-process.test.cjs |
| D4 | → `process.env` mutations reach child processes | env mutations visible to children | platform | test/shim/node-shim-env.test.cjs |
| D5 | ? Ctrl-C interrupts a running turn/tool without corrupting the TUI. Now reachable via the G2 live-turn harness (real credentials), but the observable is not stable in a FINAL-frame capture: Claude Code restores your prompt into the input box on interrupt, which is indistinguishable from "never submitted", and no "Interrupted" text survives to the last frame. Needs frame-SEQUENCE capture (assert the spinner appears then stops mid-stream) rather than a final-frame diff. Interrupt-of-a-tool is covered non-interactively by the killed-child path (D3) | interrupt works, TUI stays coherent | platform | NEW (needs frame-sequence capture) |
| D6 | → SIGWINCH resize reflows the TUI (PTY differential: resize 100→60 cols mid-run; quaude reflows to the same width as native, no stale wide frame — proves the shim delivers SIGWINCH + updated `process.stdout.columns`) | TUI reflows on resize | platform | test/fidelity/interactive-resize-diff.test.cjs |

## E. Subprocess / spawn

| id | action | expected | axes | test |
|---|---|---|---|---|
| E1 | → spawn a child that fails to launch (no UAF/SIGSEGV) | clean failure, no crash | platform | test/shim/node-shim-child-process.test.cjs |
| E2 | → no fd leak into sync children (CLOEXEC) | no fd leak | platform | test/shim/node-shim-cloexec.test.cjs |
| E3 | ? a long-running / backgrounded Bash command; pipes between commands | backgrounding and pipes work | platform | NEW |
| E4 | ? `detached` semantics (dropped `opts.detached` — latent; the login opener) | detached semantics honored | - | NEW |

## F. TUI / render fidelity

| id | action | expected | axes | test |
|---|---|---|---|---|
| F1 | → the welcome box + prompt paint (the `v`-flag `\p{}` regexp bug) | welcome box + prompt paint correctly | - | test/shim/node-shim-vflag-regex.test.cjs |
| F2 | → a full human turn stays coherent (Intl polyfill; setEncoding; child.stdin) | turn renders coherently | - | test/shim/node-shim-agentic.test.cjs |
| F3 | ? Type `/he` to filter the slash menu, press Esc, clear the prompt, then open `/` and press Esc again | each menu opens and its rows clear on Esc, with the typed text still in the prompt | - | test/fidelity/stale-frames.pty.test.cjs |
| F4 | ? OPEN: trust-prompt freeze under iTerm2 — keystrokes reach the read pump but the input handler does not advance the prompt | trust prompt advances on keystroke | platform: iTerm2 | NEW |
| F5 | ? wide / emoji / combining chars; bracketed paste; scrollback | renders correctly | - | NEW |
| F6 | → initial TUI render (welcome box + prompt + wide/unicode banner glyphs) matches native Claude Code, no corruption (PTY differential) | quaude paint == native | platform | test/fidelity/interactive-render-diff.test.cjs |

F3 probes the repaint under a mock profile. The historical report of a
lingering `/login` screen remains unverified. The pinned `/doctor` runs a
model turn and no longer opens the full-screen report.

## G. Network / fetch / auth

| id | action | expected | axes | test |
|---|---|---|---|---|
| G1 | → `clode fetch claude` shows real progress (0-byte streaming bug) | real progress shown | - | test/launcher/clode-net.test.cjs |
| G2 | → a real streaming model response renders in the live TUI (PTY, REAL credentials + real API: this row is about the real streaming API. CORRECTED 2026-11-20: an interactive first turn does NOT validate credentials with claude.ai; with the profile past onboarding, the directory trusted and the key approved it reaches a mock at `ANTHROPIC_BASE_URL` (HEAD /api/hello, then POST /v1/messages), as test/lib/tool-driver.cjs's interactive turn does for every tools-local call. The old "spins forever" was a synchronous capture freezing the in-process mock). Prompt's answer is absent from the prompt text so the echoed input can't be mistaken for the response; native doubles as the logged-in/online probe and skips both when it can't complete | incremental render | - | test/fidelity/interactive-live-turn.test.cjs |
| G3 | ? login opens a browser / prints the URL, and auth then persists (the disproven-lead login item — re-test now that config persists) | login flow completes and persists | platform | NEW |
| G4 | ? Vertex/Bedrock auth path (the once-missing `node-fetch`) | auth path works | - | NEW |
| G5 | ? OPEN: OAuth manual-code entry — on a slow box the paste field's submit races its own input state, so Enter hands an empty string to `split("#")` and the UI reports "Invalid code" while the screen still shows the pasted text. Observed on Tiger PPC 2026-07-31; a settle-then-Enter attempt did reach the server (real 400), but that measurement was taken during a window contaminated by orphaned processes and has NOT been re-proven on an idle box | submit uses the visible field value, not a stale/empty one | platform: slow boxes | NEW (re-prove on an idle box first) |
| G6 | ? OPEN: credentialed startup stalls on darwin-ppc — with `~/.credentials.json` present, startup diverges at `Remote settings: Loading promise timed out` → git-remote detection → silence, before ANY API request. Repeatable n=2 each direction, idle-box verified, isolated to the mere presence of the credentials file; main thread parked in poll with all 4 threadpool workers idle and zero external sockets. Seven hypotheses eliminated. Same CLASS as the kqueue deadlock fixed 2026-07-31, at a later phase | startup proceeds to the first API request | platform | NEW |
| G7 | ? one agentic `-p` turn completes end to end and returns a non-empty answer — mock-anthropic is acceptable evidence for this floor claim (unlike G2's interactive live-TUI row, a `-p` turn does not require validating creds with claude.ai first, so a mock key reaches it); a real-credentials turn is the stronger claim and should be noted alongside when the box can reach one | `-p` turn exits 0 with a non-empty response | - | NEW |

## H. Session / multi-turn / commands / hooks / MCP

| id | action | expected | axes | test |
|---|---|---|---|---|
| H1 | → a multi-turn conversation stays coherent (context, tool results across turns) | conversation stays coherent | - | test/fidelity/agentic-tools.test.cjs |
| H2 | → slash-command dispatch is identical under naude and quaude (`/status` in -p, two-engine differential) | slash commands parse/dispatch correctly | - | test/fidelity/slash-command-diff.test.cjs |
| H3 | → `--continue` restores a prior session's context (token replayed to the model on the next turn) | session restores | - | test/fidelity/agentic-tools.test.cjs |
| H4 | → a PreToolUse hook fires (dogfood: the `claude update` guard denies) | hook fires and denies | - | test/fidelity/agentic-tools.test.cjs |
| H5 | → an MCP server connects over WebSocket and a tool from it is callable (npm ws over node-shim's http and net, end-to-end) | MCP tool callable over ws | - | test/fidelity/agentic-mcp-ws.test.cjs |
| H6 | → subagent / Task dispatch is identical under naude and quaude (two-engine differential) | quaude Task result == naude | - | test/fidelity/agentic-subagent-diff.test.cjs |
| H7 | → a Workflow runs to COMPLETION under quaude (real vm context isolation — the Date.now/Math.random determinism guard stays in the child context) | wf_<id>.json status:completed, result ok, marker logged | - | test/fidelity/agentic-workflow-complete.test.cjs |

## I. Update flows

| id | action | expected | axes | test |
|---|---|---|---|---|
| I1 | → auto-update is notify-only on all three: a built target checks upstream and notifies (names the newer version), never rebuilds/installs | update check + notice, no rebuild | - | test/launcher/target-update-check.test.cjs |
| I2 | → the `claude update` guard denies a model-issued update on all three | update denied | - | test/build/quaude-naude-updateguard.test.cjs |

## J. Remote Control / WebSocket

| id | action | expected | axes | test |
|---|---|---|---|---|
| J1 | → /remote-control connects the bridge over the engine's native WebSocket (headers + echo) | bridge connects | - | test/shim/websocket-oracle.test.cjs |
| J2 | → readline.createInterface line-reads the bridge command channel ('line' events + async-iter) | lines delivered | - | test/shim/node-shim-readline.test.cjs |
| J3 | → Buffer base64url decodes Remote Control work secrets | base64url round-trips | - | test/shim/buffer-base64url.test.cjs |
| J4 | → update-guard injects --settings only for the default/model command, so subcommands (remote-control) run | subcommand parses, not "Unknown argument: --settings" | - | test/ci/guard-gating.test.cjs |
| J5 | → SUBCOMMANDS stays honest against the bundle's registered commands | gate matches bundle | - | test/ci/guard-subcommands-gate.test.cjs |
| J6 | ? interactive /remote-control connects and shows "is active" in the TUI | bridge active with session URL | platform | NEW |
| J7 | ? CLI remote-control spawns a session (Capacity 0/32 -> 1/32) | session spawns | - | NEW |
