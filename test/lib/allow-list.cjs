'use strict';
// allow-list — turns an allow-list ENTRY (a record naming what it exempts, why it is
// exempt, and how to PROVE the exemption is real) into the plain string patterns
// tree.walk/hermetic-guard.snapshot already consume via their `ignore` arrays. Both of
// those keep their existing string interface unchanged — this module is the ONLY place
// that understands the record shape.
//
// This exists because of a real defect (phase 5, Task 5's brief): run.mjs's GUARD_WATCH
// gained an ignore for REAL_STORE/build-trace.jsonl in phase 2's Task 3 — BEFORE the
// writer it exempts existed. From the moment that writer landed, every leak into that
// file was pre-authorised, because a plain string list can only ever be REPORTED on,
// never independently checked. A record can be checked: does it say why it exists
// (`because`), and can it prove the thing it exempts is actually real right now
// (`provenBy`)? An entry that fails either check is a FINDING — and, critically, is
// DROPPED from `patterns`, not merely listed alongside a pattern that still applies.
// Reporting-but-still-applying is exactly the silent-guard shape this module exists to
// make impossible: an exemption nobody can see failing is an exemption that always
// wins.
//
// Pure node stdlib; no fs of its own — `fsm` is threaded through to each entry's
// `provenBy(fsm)` so a caller can inject a fake for its own tests without this module
// needing to know what any given proof actually inspects.
const realFs = require('node:fs');

// I4 (coordinator, whole-branch review, 2026-09-04): a `provenBy` that is a LITERAL
// "always true" stub proves nothing — it is the exact `docs` entry's shape, deleted
// as CRITICAL earlier in this phase for the same reason ("an exemption for a writer
// that doesn't exist, with a proof that can't fail, is an exemption that's already
// lying before the first suite run" — run.mjs's own comment on that deletion). Two
// entries (`node_modules`, `test/.harness`) still carried `provenBy: () => true`
// verbatim and this module accepted them silently. This is a HEURISTIC on the
// function's own source text (`.toString()`), not a semantic proof of "always
// returns true" in general (a function could compute its way to an unconditional
// `true` through indirection this cannot see) — deliberately limited the same way
// `sourceContainsWrite` above is: it exists to make the OBVIOUS, naive stub
// impossible to write by accident, not to prove termination/constant-folding for
// every function ever passed here.
function isTriviallyAlwaysTrue(fn) {
  const src = fn.toString().replace(/\s+/g, '');
  // Arrow, expression body: `()=>true`, `(fsm)=>true`, `x=>true`, `async()=>true`.
  if (/^(?:async)?\(?[A-Za-z0-9_$,]*\)?=>true;?$/.test(src)) return true;
  // Arrow or function, block body whose ENTIRE body is a bare `return true;` — `src`
  // has already had ALL whitespace stripped, so the words run together: `returntrue`.
  if (/^(?:async)?\(?[A-Za-z0-9_$,]*\)?=>\{returntrue;?\}$/.test(src)) return true;
  if (/^(?:async)?function[A-Za-z0-9_$]*\([A-Za-z0-9_$,]*\)\{returntrue;?\}$/.test(src)) return true;
  return false;
}

function resolveAllowList(entries, { fsm = realFs } = {}) {
  const patterns = [];
  const findings = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      throw new TypeError(
        `allow-list entries must be records ({ pattern, because, provenBy }), not a plain `
        + `string — a bare string can be reported on but never proven, which is the exact `
        + `defect this module exists to close. Got: ${JSON.stringify(entry)}`,
      );
    }
    const { pattern, because, provenBy } = entry || {};
    if (!because || typeof because !== 'string' || !because.trim()) {
      findings.push(`${pattern}: no \`because\` — every allow-list entry must say why it exists`);
      continue;
    }
    if (typeof provenBy !== 'function') {
      findings.push(`${pattern}: no \`provenBy\` — every allow-list entry must PROVE its `
        + `exemption is real right now, not just assert it`);
      continue;
    }
    if (isTriviallyAlwaysTrue(provenBy)) {
      findings.push(`${pattern}: \`provenBy\` is a literal "always true" stub — this proves `
        + `nothing (the exact shape the \`docs\` TREE_ALLOW entry was deleted for, as `
        + `CRITICAL, earlier in this phase). Give it a real, falsifiable check, or delete `
        + `the entry and let the guard watch the path instead`);
      continue;
    }
    let proven;
    try {
      proven = provenBy(fsm);
    } catch (e) {
      findings.push(`${pattern}: provenBy threw — ${e && e.message}`);
      continue;
    }
    if (!proven) {
      findings.push(`${pattern}: exemption not reachable — the thing it exempts does not exist `
        + `(provenBy returned false)`);
      continue;
    }
    patterns.push(pattern);
  }
  return { patterns, findings };
}

// sourceContainsWrite — a small, reusable, DELIBERATELY LIMITED heuristic a `provenBy`
// can build on when its claim is "this repo's own source contains no write targeting a
// specific path shape" (e.g. run.mjs's `claude` GUARD_WATCH entry: "clode never writes
// ~/.local/bin/claude"). It greps SOURCE TEXT — no AST, no dataflow — for a file that
// contains BOTH a known write-syscall name (from `writeFns`) AND every literal in
// `pathLiterals` as an EXACT, BYTE-FOR-BYTE substring — quote characters included, e.g.
// callers pass `"'.local'"` (single quotes AS PART OF the literal), so the check is
// text.includes("'.local'"), not text.includes(".local"). That means it WILL miss: the
// identical path spelled with double quotes (`".local"`) or built from a template
// literal (`` `${home}/.local` ``) — proven by execution, not merely asserted: neither
// form matches a `pathLiterals` entry written in single quotes — a leaf/segment built
// from a variable or constant instead of an inline string literal, a write reached only
// via a spawned external command (`cp`, `ln -s`) rather than an `fs.*` call, a literal
// split across a template expression, or a match whose write call and path literals
// live in different files. It exists to make an exemption FALSIFIABLE for the obvious,
// naive case — add a writer that spells the path out in a `fs.*` call USING THE SAME
// QUOTE STYLE the `pathLiterals` were written in, and this flips — not to prove the
// absence of every possible writer. A caller using this MUST say so in its own
// `because`/comment, not rely on this module's confidence.
function sourceContainsWrite(files, { writeFns, pathLiterals, fsm = realFs }) {
  const writeRe = new RegExp(`\\b(${writeFns.join('|')})\\s*\\(`);
  for (const file of files) {
    let text;
    try { text = fsm.readFileSync(file, 'utf8'); } catch { continue; }
    if (!writeRe.test(text)) continue;
    if (pathLiterals.every((lit) => text.includes(lit))) return { found: true, file };
  }
  return { found: false };
}

// homeDerivedWriters — sourceContainsWrite's writers, each of which must also build the path FROM THE HOME. For an
// exemption whose claim is "clode may write this home-relative path, but only in whatever home it runs under" (run.mjs's
// ~/.local/bin/claude entry since the launcher, f97265ce, made clode a writer of it): a writer that resolves the path
// from os.homedir()/HOME follows the suite's redirected home (test/lib/suite-home.cjs), one built from a constant or from
// the saved real home writes the operator's. Writers are found exactly as sourceContainsWrite finds them (same
// quote-exact literals, same limits); then EVERY occurrence of the first path literal (`'.local'`) in a writer must be
// the second argument of a `path.join(<base>, '.local', ...)` whose <base> is one of HOME_BASES, or a name declared
// once in the file (`const home = <one of HOME_BASES>`). Anything the scan cannot read — a base with nested calls, a
// name declared elsewhere or twice, the literal used outside such a join — is an offender: it fails closed, so the
// exemption drops and the guard watches the path. Same text heuristic as above, no dataflow: it proves the obvious
// shapes, it does not prove every possible writer honest. Returns { writers, offenders: [{ file, why }] }.
// os.homedir() (alone, or as the `env.HOME || os.homedir()` fallback) counts as "the suite home" only while HOME
// is set in the WRITER'S process: the suite sets it for itself and every child that inherits its env, but a child
// spawned with an env lacking HOME gets the real home from os.homedir() (getpwuid on POSIX). That hole is
// test/ci/suite-home-hermetic.test.cjs's rule 4 (no spawn env built without HOME), not something this text scan sees.
const HOME_BASES = [
  /^os\.homedir\(\)$/,
  /^(?:process\.)?env\.HOME$/,
  /^(?:process\.)?env\.HOME\|\|os\.homedir\(\)$/,
];
// libexec/clode-paths.cjs's homeDir(env) is `env.HOME || os.homedir()`: allowed only when this file takes it from there
const CLODE_PATHS_HOME = /^homeDir\((?:(?:process\.)?env)?\)$/;
function homeDerivedWriters(files, { writeFns, pathLiterals, fsm = realFs }) {
  const writers = [];
  const offenders = [];
  const seg = pathLiterals[0];
  const segRe = seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const joinRe = new RegExp(String.raw`path\.join\(\s*([^,()]*(?:\([^()]*\))?[^,()]*?)\s*,\s*${segRe}`, 'g');
  for (const file of files) {
    if (!sourceContainsWrite([file], { writeFns, pathLiterals, fsm }).found) continue;
    writers.push(file);
    const text = fsm.readFileSync(file, 'utf8');
    const fromClodePaths = /require\(\s*['"][^'"]*clode-paths(?:\.cjs)?['"]\s*\)/.test(text);
    const isHome = (expr) => {
      const e = expr.replace(/\s+/g, '').replace(/;$/, '');
      return HOME_BASES.some((re) => re.test(e)) || (fromClodePaths && CLODE_PATHS_HOME.test(e));
    };
    const uses = text.split(seg).length - 1;
    const joins = [...text.matchAll(joinRe)];
    if (joins.length !== uses) {
      offenders.push({ file, why: `${uses} use(s) of ${seg}, only ${joins.length} readable as path.join(<home>, ${seg}, ...)` });
      continue;
    }
    for (const [, rawBase] of joins) {
      const base = rawBase.trim();
      if (isHome(base)) continue;
      if (/^[A-Za-z_$][\w$]*$/.test(base)) {
        const decls = [...text.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+${base.replace(/\$/g, '\\$')}\s*=\s*([^;\n]+)`, 'g'))];
        if (decls.length === 1 && isHome(decls[0][1])) continue;
      }
      offenders.push({ file, why: `builds ${seg} on ${base}, not on the home (os.homedir(), HOME, clode-paths homeDir)` });
    }
  }
  return { writers, offenders };
}

// localBinClaudeProven — test/run.mjs's LOCAL_BIN_ALLOW 'claude' proof, here so its tests run the real thing. All
// three must hold, or the exemption drops and the guard watches ~/.local/bin/claude:
//   1. the REAL link exists now (lstat through `fsm`, so a dangling one counts). The exemption excuses CHANGES to an
//      operator's install by its own updater; where none exists (CI) there is no updater to excuse, so the exemption
//      drops as vacuous and a test whose `clode install` reached the real home and CREATED the link is caught;
//   2. every writer of the path in `files` builds it on the home (homeDerivedWriters, no offenders);
//   3. `redirected`: the suite runs under a home of its own (test/lib/suite-home.cjs suiteHomeIsRedirected).
const CLAUDE_BIN_LITERALS = ["'.local'", "'bin'", "'claude'"];
function localBinClaudeProven(fsm, { files, writeFns, link, redirected }) {
  try { fsm.lstatSync(link); } catch { return false; }
  if (homeDerivedWriters(files, { writeFns, pathLiterals: CLAUDE_BIN_LITERALS, fsm }).offenders.length) return false;
  return redirected === true;
}

module.exports = { resolveAllowList, sourceContainsWrite, homeDerivedWriters, localBinClaudeProven, isTriviallyAlwaysTrue };
