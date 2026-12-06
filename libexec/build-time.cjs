'use strict';
// The one place a build decides what time it is.
//
// Every built artifact (quaude, a clode builder, naude) records `builtAt` in its manifest. A
// wall-clock value there made two builds of the same inputs differ by those bytes and nothing
// else, so no artifact could ever be rebuilt bit for bit. SOURCE_DATE_EPOCH is the
// reproducible-builds.org convention for "pretend it is this moment": integer seconds since the
// epoch. When it is set, builtAt is that moment; when it is not, builtAt is now, as before.
//
// A SOURCE_DATE_EPOCH that is not a plain non-negative integer is refused rather than silently
// replaced by now: a build asked to be reproducible must not quietly stop being so.

function buildTimestamp(env = process.env, now = () => new Date()) {
  const raw = env.SOURCE_DATE_EPOCH;
  if (raw === undefined || raw === '') return now().toISOString();
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`SOURCE_DATE_EPOCH must be whole seconds since the epoch, got ${JSON.stringify(raw)}`);
  }
  const ms = Number(raw) * 1000;
  const d = new Date(ms);
  if (!Number.isSafeInteger(ms) || Number.isNaN(d.getTime())) {
    throw new Error(`SOURCE_DATE_EPOCH is outside the range a date can hold: ${raw}`);
  }
  return d.toISOString();
}

module.exports = { buildTimestamp };
