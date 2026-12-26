'use strict';
// THE RENDERER A TWO-SCREEN COMPARISON RUNS IN, stated once (fidelity-matrix Task 8c, 2026-12-25).
//
// Claude Code has two: fullscreen (the alternate screen) and classic (the main screen). In a fresh profile a live server
// flag (tengu_pewter_brook) picks one, if it arrives before the first paint: a boot waits at most 1500 ms for it, so
// load and network decide, for each side separately. A test that left it open compared native with quaude in one renderer
// or the other at random, and could compare two different ones. The two are not interchangeable: in the classic renderer
// native and quaude boot to frames that differ in the colour of four blanks (2.1.337, darwin-arm64, 3 runs in 3), because
// the bytes it writes depend on how many repaints the footer took, which is each side's own startup speed. That is a known
// difference, not an accepted one, and nothing compares the classic renderer: named.json's pending
// `env:CLAUDE_CODE_NO_FLICKER|quaude|darwin-arm64`.
//
// So every such test gives BOTH sides RENDERER.env and holds each frame to it (rendererFinding), and the matrix cell's
// detail says which it was. Fullscreen, because it is what the flag serves today.
//
// WHAT THE VARIABLE DOES, checked at the pin (2.1.337): it answers the renderer question before the flag, the `tui`
// setting, the tmux and Windows-over-SSH exceptions and the crash fallback. What else reads it is about that choice: the
// crash fallback's bookkeeping (not armed for an explicit choice), /tui, which switches it, the "try fullscreen" offer
// and two telemetry fields. Measured on native and on quaude: with =1 every frame of a boot, a typed prompt and an
// answered turn is identical, cell for cell, to the same with `"tui": "fullscreen"` in settings, and with =0 to
// `"tui": "default"`; the requests sent are the same length.
const RENDERER = Object.freeze({
  name: 'fullscreen',
  screen: 'alternate',
  env: Object.freeze({ CLAUDE_CODE_NO_FLICKER: '1' }),
});

// What a cell says about it, from the two sides' frames: that both painted it only where both screens were seen. On
// Windows ConPTY hides which screen a program is on (tui-screen.cjs screenOf), so there it says what was asked for.
function rendererConditions(ref, sub, subject = 'quaude') {
  const unseen = [['the reference', ref], [subject, sub]].filter(([, f]) => !f || !f.screen).map(([who]) => who);
  if (!unseen.length) return `renderer: ${RENDERER.name} on both sides (CLAUDE_CODE_NO_FLICKER=1)`;
  return `renderer: ${RENDERER.name} asked of both sides (CLAUDE_CODE_NO_FLICKER=1), not observed on ${unseen.join(' or ')}`;
}

// null when the frame is of the stated renderer's screen, or its screen could not be observed (tui-screen.cjs screenOf:
// Windows; a synthetic frame), else the finding.
function rendererFinding(frame, who) {
  if (!frame || !frame.screen || frame.screen === RENDERER.screen) return null;
  return `${who} painted the ${frame.screen} screen, not the ${RENDERER.screen} one of the stated renderer (${RENDERER.name}, CLAUDE_CODE_NO_FLICKER=1)`;
}

module.exports = { RENDERER, rendererFinding, rendererConditions };
