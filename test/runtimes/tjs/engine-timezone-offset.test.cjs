'use strict';
// The engine's local time is the zone's AT EACH INSTANT, from TZ when it is set: Date#getTimezoneOffset, a local
// Date's fields and new Date(y, m, d, h, min) all answer as the zone's rules say for that date, as native Bun's do.
// On Windows QuickJS asked GetTimeZoneInformation for TODAY's bias and gave it to every date (a July time read in
// January was an hour off), and never read TZ (Windows CI 48207851039: 15 toLocale*String rows four or five hours off
// native's under TZ=America/New_York). engine/patches/quickjs-ng-win32-timezone-offset.patch. The oracle is host
// node's ICU, asked each zone's offset at each instant by name (Intl's timeZone option), so it holds on every
// platform whatever host node itself does with TZ.
require('../../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { engineSpawn, skipUnlessTjs } = require('../../lib/node-shim-helper.cjs');

// a zone each side of the Atlantic with DST, one without at a half hour, one with a 30-minute DST, and UTC
const ZONES = ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe', 'UTC'];
// winter and summer in both hemispheres, and a year whose rules were not today's (US DST began in April in 1999)
const INSTANTS = [Date.UTC(2026, 0, 15, 12), Date.UTC(2026, 6, 15, 12), Date.UTC(1999, 2, 20, 12), Date.UTC(1999, 3, 20, 12)];

// minutes west of UTC, as getTimezoneOffset counts, from ICU's 'GMT+05:30' for that zone at that instant
function icuOffset(zone, t) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(t)).find((p) => p.type === 'timeZoneName').value;
  const m = /^GMT(?:([+-])(\d\d):(\d\d))?$/.exec(name);
  assert.ok(m, `ICU named ${zone}'s offset ${name}`);
  return m[1] ? (m[1] === '-' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3])) + 0 : 0;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-tz-'));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const FX = path.join(root, 'tz.js');
fs.writeFileSync(FX, `
const out = [];
for (const t of ${JSON.stringify(INSTANTS)}) {
  const d = new Date(t);
  const back = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()).getTime();
  out.push({ offset: d.getTimezoneOffset(), hours: d.getHours(), minutes: d.getMinutes(), back });
}
console.log(JSON.stringify(out));
`);

for (const zone of ZONES) {
  test(`under TZ=${zone} the engine's local time is the zone's at each instant`, (t) => {
    if (skipUnlessTjs(t)) return;
    const [cmd, argv] = engineSpawn(['run', FX]);
    const r = spawnSync(cmd, argv, { encoding: 'utf8', timeout: 60000, env: { ...process.env, TZ: zone } });
    assert.strictEqual(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    const want = INSTANTS.map((i) => {
      const offset = icuOffset(zone, i);
      const wall = new Date(i - offset * 60000);
      return { offset, hours: wall.getUTCHours(), minutes: wall.getUTCMinutes(), back: i };
    });
    assert.deepStrictEqual(got, want);
  });
}

test('the oracle: ICU names New York\'s winter and summer offsets, and 1999\'s rules', () => {
  assert.deepStrictEqual(INSTANTS.map((i) => icuOffset('America/New_York', i)), [300, 240, 300, 240]);
  assert.deepStrictEqual(INSTANTS.map((i) => icuOffset('Australia/Lord_Howe', i)), [-660, -630, -660, -630]);
});
