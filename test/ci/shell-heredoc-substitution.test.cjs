'use strict';
// In an UNQUOTED heredoc (`<<EOF`, not `<<'EOF'`) the shell expands every `...` and $(...) while it writes the text,
// comments included: a comment there is the heredoc's text, not the script's. scripts/probe/linux-oracle.sh wrote a script
// for its container with `<<EOF` and a comment naming "the job's `npm i -g`", so every run ran `npm i --global` on
// the HOST, from the checkout (it died of a broken npm, then of EACCES: noise that looked like someone else's,
// 2026-12-06/07). Every tracked shell script is read here: a backtick in an unquoted heredoc's text, or a $( on a
// comment line of one, is a finding (escape it as \` or \$(, or quote the delimiter if nothing in it must expand).
require('../lib/suite-home.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const REPO = path.resolve(__dirname, '../..');

// -> [{ line, text, why }] for one script's text
function heredocSubstitutions(src) {
  const out = [];
  const lines = src.split('\n');
  let end = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (end === null) {
      const m = l.match(/<<(-?)\s*(['"\\]?)([A-Za-z_][A-Za-z0-9_]*)/);
      if (m && !m[2] && !/^\s*#/.test(l)) end = { word: m[3], tabs: m[1] === '-' };
      continue;
    }
    if ((end.tabs ? l.replace(/^\t+/, '') : l) === end.word) { end = null; continue; }
    const bare = l.replace(/\\\\/g, '').replace(/\\[`$]/g, '');
    if (bare.includes('`')) out.push({ line: i + 1, text: l.trim(), why: 'a backtick runs a command as the heredoc is written' });
    else if (/^\s*#/.test(l) && bare.includes('$(')) out.push({ line: i + 1, text: l.trim(), why: 'a $( in a comment runs a command as the heredoc is written' });
  }
  return out;
}

function shellScripts() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' }).split('\0').filter(Boolean).filter((f) => {
    const p = path.join(REPO, f);
    let st;
    try { st = fs.lstatSync(p); } catch { return false; }
    if (!st.isFile()) return false;
    if (/\.(sh|bash)$/.test(f)) return true;
    const head = Buffer.alloc(80);
    const fd = fs.openSync(p, 'r');
    try { fs.readSync(fd, head, 0, 80, 0); } finally { fs.closeSync(fd); }
    return /^#!.*\b(sh|bash|zsh|ksh|dash)\b/.test(head.toString('latin1'));
  });
}

// read: every tracked shell script's text; scan: the findings across them (pure).
function readScripts() {
  return { scripts: shellScripts().map((f) => ({ file: f, text: fs.readFileSync(path.join(REPO, f), 'utf8') })) };
}
function scanScripts({ scripts }) {
  const findings = [];
  for (const { file, text } of scripts) {
    for (const h of heredocSubstitutions(text)) findings.push(`${file}:${h.line}: ${h.why}: ${h.text}`);
  }
  return { findings, examined: scripts.length, note: `${scripts.length} tracked shell scripts` };
}

guardTests(defineGuard({
  name: 'shell-heredoc-substitution',
  floor: 20,
  read: readScripts,
  scan: scanScripts,
  // scripts/probe/linux-oracle.sh's line as it was, among enough clean scripts to clear the floor
  control: () => ({ scripts: [
    { file: 'scripts/probe/linux-oracle.sh', text: 'cat > "$WORK/inside.sh" <<EOF\n# native oracle (the job\'s `npm i -g` puts it on PATH)\nEOF\n' },
    ...Array.from({ length: 20 }, (_, i) => ({ file: `clean-${i}.sh`, text: 'echo ok\n' })),
  ] }),
}));

test('CONTROL: the linux-oracle shape is a finding, and the escaped, quoted and expanding-on-purpose shapes are not', () => {
  const bad = 'cat > x <<EOF\n# the job\'s `npm i -g` puts it on PATH\necho $PIN\n# when $(date) ran\nEOF\n';
  assert.deepStrictEqual(heredocSubstitutions(bad).map((h) => h.line), [2, 4]);
  // and the shell agrees: the text written is not the text in the script
  const written = execFileSync('sh', ['-c', 'cat <<EOF\nA `echo ran` B\nEOF\n'], { encoding: 'utf8' });
  assert.strictEqual(written, 'A ran B\n');
  const ok = [
    'cat > x <<EOF\n# the job\'s \\`npm i -g\\` and \\$(date)\nnode -e "$(cat f)"\nEOF\n',
    "cat > x <<'EOF'\n# `npm i -g` $(date)\nEOF\n",
    'cat > x <<"EOF"\n`npm i -g`\nEOF\n',
    'f() {\n\tcat <<-EOF\n\tplain $HOME\n\tEOF\n}\necho `date`\n',
  ];
  for (const s of ok) assert.deepStrictEqual(heredocSubstitutions(s), [], s);
});
