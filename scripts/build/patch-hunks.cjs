'use strict';
// patch-hunks — refuse a patch hunk that `git apply` could put in the wrong place.
//
// WHY. `git apply` looks for a hunk's context first at the line the hunk names and then outward, taking the NEAREST
// match. After an upstream bump moves the file, a hunk whose context also appears elsewhere can land at that other place
// and apply "cleanly". It happened (2026-12-14, quickjs-ng v0.15.1 -> v0.17.0-33): quickjs-ng-canonical-le-bytecode
// inserts an operand swap into JS_ReadFunctionBytecode's loop, whose 3 lines of context either side are the same text as
// JS_WriteFunctionBytecode's loop; the writer had come 877 lines nearer, so the reader's swap went into the writer.
// Little-endian hosts never run that code, so every leg was green but the big-endian one, which could read no builtin
// (netbsd-sparc, ci run 49448496119: "invalid atom index" behind a bare assertion), 35 minutes into a VM.
//
// THE RULE. A hunk is placed by construction when its preimage (context and removed lines) matches at the line it
// names, or matches exactly once in the file; otherwise -- it would be placed by a nearest-match search among several
// candidates -- it is refused, naming the patch, file, hunk and the lines it matches at. The cure is to regenerate the
// patch against the current tree (scripts/build/engine-patch-base.cjs), so its line numbers are exact.
//
// CommonJS, no node-only API beyond fs: scripts/build-tjs.cjs runs under tjs too.
const fs = require('node:fs');
const path = require('node:path');

// [{ file, hunks: [{ header, oldStart, pre: [lines] }] }] from a unified diff (git's a/ b/ prefixes).
function parsePatch(text) {
  const files = [];
  let cur = null;
  let hunk = null;
  for (const line of text.split('\n')) {
    let m;
    if ((m = /^--- (?:a\/)?(.*)$/.exec(line)) && (!hunk || hunk.remaining <= 0)) {
      cur = { file: m[1] === '/dev/null' ? null : m[1].replace(/\t.*$/, ''), hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (/^\+\+\+ /.test(line) && cur && !hunk) continue;
    if ((m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line)) && cur) {
      hunk = { header: line, oldStart: Number(m[1]), remaining: m[2] === undefined ? 1 : Number(m[2]), pre: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk || hunk.remaining <= 0) continue;
    if (line.startsWith(' ') || line.startsWith('-') || line === '') {
      hunk.pre.push(line.slice(1));
      hunk.remaining--;
    }
  }
  return files;
}

const matchesAt = (lines, pre, i) => pre.every((l, k) => lines[i + k] === l);

// Findings (strings) for `patchText` against the tree at `dir`, as it stands before the patch applies.
function ambiguousHunks(patchText, dir, label = 'patch') {
  const findings = [];
  for (const f of parsePatch(patchText)) {
    if (!f.file) continue;
    const target = path.join(dir, f.file);
    if (!fs.existsSync(target)) continue;
    const lines = fs.readFileSync(target, 'utf8').split('\n');
    f.hunks.forEach((h, n) => {
      if (!h.pre.length) return;
      if (matchesAt(lines, h.pre, h.oldStart - 1)) return;
      const at = [];
      for (let i = 0; i + h.pre.length <= lines.length; i++) if (matchesAt(lines, h.pre, i)) at.push(i + 1);
      if (at.length > 1) {
        findings.push(`${label}: ${f.file} hunk #${n + 1} (${h.header}) no longer matches at line ${h.oldStart} and its `
          + `context matches at ${at.length} places (lines ${at.slice(0, 6).join(', ')}): git apply would take the nearest, `
          + 'which may be the wrong function. Regenerate the patch against this tree (scripts/build/engine-patch-base.cjs).');
      }
    });
  }
  return findings;
}

function assertHunksUnambiguous(patchFile, dir, label = path.basename(patchFile)) {
  const findings = ambiguousHunks(fs.readFileSync(patchFile, 'utf8'), dir, label);
  if (findings.length) throw new Error(`ambiguous patch hunk(s):\n  ${findings.join('\n  ')}`);
}

module.exports = { parsePatch, ambiguousHunks, assertHunksUnambiguous };
