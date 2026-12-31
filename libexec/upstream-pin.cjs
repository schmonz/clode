'use strict';
// THE UPSTREAM VERSION THIS TREE IS PINNED TO: UPSTREAM_PIN's one `claude-code <version>` line. One reader for every
// consumer (the every-carve check, the evidence scripts, the drift check, the version baked into a built clode), so
// the grammar is parsed in one place. null when the file or the line is absent. UPSTREAM_PIN_BAUDE, the baude route's
// separate pin (libexec/machine-code-policy.cjs baudePin), has the same grammar and is read through pinIn.
//
// CRLF: a pin file saved with Windows line endings reads the same. In a /m regexp `$` matches before any line
// terminator, \r included, and `\S+` stops at the \r (test/build/upstream-pin.test.cjs pins it).
const fs = require('node:fs');
const path = require('node:path');

function pinIn(file, read = (p) => fs.readFileSync(p, 'utf8')) {
  let text;
  try { text = read(file); } catch { return null; }
  const m = /^claude-code (\S+)$/m.exec(text);
  return m ? m[1] : null;
}

function upstreamPin(repo = path.resolve(__dirname, '..'), read) {
  return pinIn(path.join(repo, 'UPSTREAM_PIN'), read);
}

module.exports = { upstreamPin, pinIn };
