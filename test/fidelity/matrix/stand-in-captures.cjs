'use strict';
// stand-in-captures.cjs — a --require preload for providers.test.cjs: interactive-frame-diff and interactive-session-diff
// run whole, their own before(), gates and cells, over captures made here, so what a FAULT in one subject's capture does
// to the other's tests is seen without a pty, a native or a build. native and quaude always paint the same thing;
// STAND_IN_NAUDE says what naude does: `paints` that too, `none` (it produced no session), or `fault` (the harness
// itself failed: the capture rejects). It replaces exports before the test file reads them, and nothing else.
const { pinnedVersion } = require(`../../lib/provider-resolve.cjs`);
const { syntheticSession } = require(`../../lib/frame-diff.cjs`);
const { SESSIONS } = require('../sessions.cjs');
const said = `${pinnedVersion()} (Claude Code)`;
const put = (file, o) => Object.assign(require(file), o);

put(`../../lib/live-frame-gate.cjs`, { liveFrameGate: () => ({ native: '/stand-in/native' }),
  quaudeBesideNative: () => ({ quaude: '/stand-in/quaude', version: said }) });
put(`../../lib/built-binary.cjs`, { naudeBeside: () => ({ path: '/stand-in/naude' }) });
put('../../../scripts/lib/native-oracle.cjs', { nativeVersion: () => said });

// `text` on row y, one cell a character, `link` its target
const write = (frame, y, text, link = null) => [...text].forEach((c, x) => { frame.cells[y][x] = { ...frame.cells[y][x], c, l: link }; });
// what every scene and session must show, on rows the synthetic frame leaves blank
const SHOWN = [String.fromCodePoint(0x4e2d, 0x6587), 'See the docs and https://example.com/bare now.', 'and more italic done',
  ...Object.values(SESSIONS).map((s) => s.mustShow).filter(Boolean)];
function session() {
  const s = syntheticSession(4);
  for (const { frame } of s.frames) {
    SHOWN.forEach((text, i) => write(frame, 10 + i, text));
    write(frame, 30, 'docs', 'https://example.com/docs');
    write(frame, 31, 'bare', 'https://example.com/bare');
  }
  return s;
}
const oneFrame = () => session().frames[0].frame;
function sub(o, make) {
  if (o.subject !== 'naude' || process.env.STAND_IN_NAUDE === 'paints') return make();
  if (process.env.STAND_IN_NAUDE === 'fault') throw new Error('the stand-in mock failed to start');
  return null;
}
put(`../../lib/frame-oracle.cjs`, {
  captureFrames: async (o) => { const f = sub(o, oneFrame); return { ref: o.ref ? oneFrame() : null, sub: f, settled: { ref: !!o.ref, sub: !!f } }; },
  captureSessions: async (o) => ({ ref: o.ref ? session() : null, sub: sub(o, session) }),
});
