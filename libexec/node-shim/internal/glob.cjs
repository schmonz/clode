'use strict';
// fs.promises.glob. The packaged shim has no npm module resolver or minimatch.
// Keep matching per component so a literal prefix never requires a tree scan.
const path = require('node:path');
const { invalidArgType } = require('./node-errors.cjs');
const win = process.platform === 'win32';
const fold = win || process.platform === 'darwin';

function expand(pattern) {
  if (pattern.length > 65536) throw new TypeError('pattern is too long');
  const work = [pattern], result = [];
  while (work.length) {
    const s = work.pop();
    const m = /(?<!\\)\{([^{}]*)\}/.exec(s);
    if (!m) { result.push(s); continue; }
    const range = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/.exec(m[1]);
    let choices = m[1].split(',');
    if (range && isNaN(range[1]) === isNaN(range[2])) {
      const alpha = isNaN(range[1]);
      const value = x => alpha ? x.charCodeAt(0) : Number(x);
      const start = value(range[1]), end = value(range[2]);
      const step = Math.abs(Number(range[3])) || 1;
      const count = Math.floor(Math.abs(end - start) / step) + 1;
      if (count > 100000) throw new RangeError('brace expansion too large');
      const width = /^-?0\d/.test(range[1]) ? range[1].length : 0;
      choices = Array.from({ length: count }, (_, i) => {
        const n = start + (start > end ? -i : i) * step;
        return alpha ? String.fromCharCode(n) : String(n).padStart(width, '0');
      });
    } else if (choices.length === 1) { result.push(s); continue; }
    if (work.length + result.length + choices.length > 100000) throw new RangeError('brace expansion too large');
    for (let i = choices.length - 1; i >= 0; i--) {
      work.push(s.slice(0, m.index) + choices[i] + s.slice(m.index + m[0].length));
    }
  }
  return result;
}

// Use a single star retry point instead of a chain of backtracking .* regexes.
// Only a single bracket class ever goes into RegExp.
function component(s) {
  if (s === '**') return '**';
  const tokens = [];
  const literal = c => fold ? c.toLowerCase() : c;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*') tokens.push(null);
    else if (c === '?') tokens.push(true);
    else if (c === '\\' && i + 1 < s.length) tokens.push(literal(s[++i]));
    else if (c === '[' && s.indexOf(']', i + 2) >= 0) {
      const end = s.indexOf(']', i + 2);
      const body = s.slice(i + 1, end).replace(/^!/, '^');
      try { tokens.push(new RegExp('[' + body + ']', fold ? 'iu' : 'u')); }
      catch { return { test: () => false }; }
      i = end;
    } else tokens.push(literal(c));
  }
  const plain = tokens.every(t => typeof t === 'string');
  const dot = tokens[0] === '.' || s.startsWith('[.]');
  return {
    literal: plain ? s.replace(/\\(.)/g, '$1') : undefined,
    test(name) {
      if (name.startsWith('.') && !dot) return false;
      let i = 0, j = 0, star = -1, retry = 0;
      while (i < name.length) {
        const t = tokens[j];
        if (t === null) { star = j++; retry = i; }
        else if (t === true || t === literal(name[i]) || (t instanceof RegExp && t.test(name[i]))) { i++; j++; }
        else if (star >= 0) { j = star + 1; i = ++retry; }
        else return false;
      }
      while (tokens[j] === null) j++;
      return j === tokens.length;
    },
  };
}

function compile(pattern) {
  const s = win ? pattern.replace(/\\/g, '/') : pattern;
  const root = path.parse(s).root;
  const parts = s.slice(root.length).split(/\/+/).filter(p => p !== '.');
  return { root: root || '.', parts: parts.filter((p, i) => p !== '**' || parts[i - 1] !== '**').map(component) };
}

function excluded(patterns, name) {
  if (!patterns.length) return false;
  const names = name.split(path.sep);
  return patterns.some(({ parts }) => {
    let states = new Set([0]);
    for (const n of names) {
      const next = new Set();
      for (const i of states) {
        if (parts[i] === '**') {
          states.add(i + 1);
          if (!n.startsWith('.')) {
            next.add(i);
            if (i + 1 === parts.length) next.add(i + 1);
          }
        } else if (parts[i]?.test(n)) next.add(i + 1);
      }
      states = next;
    }
    return states.has(parts.length);
  });
}

function validate(values, key) {
  const array = Array.isArray(values);
  if (!array && typeof values === 'object') throw invalidArgType('The "patterns" argument must be an instance of Array', values);
  const list = array ? values : [values];
  for (let i = 0; i < list.length; i++) {
    if (typeof list[i] !== 'string') {
      const field = key + (array ? '[' + i + ']' : '');
      throw invalidArgType('The "' + field + '" ' + (key === 'patterns' ? 'argument' : 'property') + ' must be of type string', list[i]);
    }
  }
  return list.flatMap(expand).map(compile);
}

async function* glob(pattern, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw invalidArgType('The "options" argument must be of type object', options);
  }
  const { exclude, withFileTypes, followSymlinks = false } = options;
  let cwd = options.cwd ?? '.';
  if (cwd && typeof cwd.href === 'string') cwd = require('node:url').fileURLToPath(cwd);
  if (typeof cwd !== 'string') throw invalidArgType('The "paths[0]" argument must be of type string', cwd);
  cwd = path.resolve(cwd);
  if (typeof followSymlinks !== 'boolean') throw invalidArgType('The "options.followSymlinks" property must be of type boolean', followSymlinks);
  if (exclude != null && typeof exclude !== 'function' && !Array.isArray(exclude)) {
    throw invalidArgType('The "options.exclude" property must be of type function or string[]', exclude);
  }
  const filter = typeof exclude === 'function' && exclude;
  const ignores = Array.isArray(exclude) ? validate(exclude, 'options.exclude') : [];
  const fs = require('node:fs');
  const emitted = new Set();
  const parentSteps = new Map();
  const stack = [];
  function queue(pending, name, parts, entry, ancestors, visits) {
    if (!pending.has(name)) pending.set(name, { name, patterns: new Map(), entry, ancestors });
    pending.get(name).patterns.set(parts, visits);
  }
  const roots = new Map();
  for (const { root, parts } of validate(pattern, 'patterns')) {
    if (parts.length && parts[0].literal !== '') queue(roots, root, parts);
  }
  stack.push(...roots.values());

  async function lookup(file, parent = path.dirname(file)) {
    try { return new fs.Dirent(path.basename(file), (await fs.promises.lstat(file)).mode, parent); }
    catch { return null; }
  }

  // A directory is read at most once per frame. readdir closes it before we
  // yield, so return() and a throwing exclude never leave an open handle.
  while (stack.length) {
    const { name, patterns, entry, ancestors = [] } = stack.pop();
    const dir = path.resolve(cwd, name);
    let parents = ancestors, cycle = false;
    if (followSymlinks) {
      let real;
      try { real = await fs.promises.realpath(dir); } catch { continue; }
      cycle = ancestors.includes(real);
      parents = ancestors.concat(real);
    }
    const pending = new Map();
    let listing;
    for (const [parts, visits] of patterns) {
      // A later branch can queue an earlier parent again. Mark it when
      // popped so the deepest branch runs its suffix first, as Node does.
      if (visits?.has(name)) continue;
      visits?.add(name);
      const recursive = parts[0] === '**';
      const part = parts[recursive ? 1 : 0];
      if (!part || part.literal === '') {
        const self = entry || await lookup(dir);
        if (self && !emitted.has(name)) {
          emitted.add(name);
          yield withFileTypes ? self : name;
        }
        if (!recursive) continue;
      }
      if (cycle && recursive) continue;
      const direct = !recursive && part.literal !== undefined;
      let entries;
      if (direct) {
        if (part.literal.includes('\0')) continue;
        const child = await lookup(path.join(dir, part.literal));
        if (!child) continue;
        child.name = part.literal;
        entries = [child];
      } else {
        if (!listing) {
          try { listing = await fs.promises.readdir(dir, { withFileTypes: true }); }
          catch { listing = []; }
        }
        entries = listing;
      }
      let parentQueued = false;
      for (const d of entries) {
        const child = path.join(name, d.name);
        const match = direct || part?.test(d.name);
        if (!match && (!recursive || d.name.startsWith('.'))) continue;
        if (excluded(ignores, child)) continue;
        if (recursive && filter && filter(withFileTypes ? d : d.name)) continue;
        const link = d.isSymbolicLink();
        const descend = d.isDirectory() || (link && (direct || followSymlinks)) || (direct && parts[1] === '**');
        const consumed = recursive ? 2 : 1;
        if ((match && parts.length === consumed || !part && !descend) && !emitted.has(child)) {
          emitted.add(child);
          yield withFileTypes ? d : child;
        }
        if (!descend || (!recursive && parts.length === 1)) continue;
        if (excluded(ignores, child + path.sep)) continue;
        if (filter) {
          const relative = withFileTypes ? await lookup(path.join(dir, d.name), name) : child;
          if (!relative || filter(relative)) continue;
        }
        // '..' is never a readdir entry. Once there is a traversable
        // child, **/.. can cancel that child or step above this directory.
        // Restore the ancestor chain at each target before continuing.
        if (recursive && part?.literal === '..' && !parentQueued) {
          parentQueued = true;
          if (!parentSteps.has(part)) parentSteps.set(part, new Set());
          for (const target of [name, path.join(name, '..')]) {
            if (excluded(ignores, target)) continue;
            if (parts.length > consumed) {
              queue(pending, target, parts.slice(consumed), undefined,
                target === name ? ancestors : ancestors.slice(0, -1), parentSteps.get(part));
            } else if (!emitted.has(target)) {
              const result = withFileTypes ? await lookup(path.resolve(cwd, target)) : target;
              if (!result) continue;
              emitted.add(target);
              yield result;
            }
          }
        }
        if (recursive) queue(pending, child, parts, d);
        if (match && parts.length > consumed) queue(pending, child, parts.slice(consumed), d);
      }
    }
    // Node drains immediate matches in pattern order and then pops children
    // from a stack, so later siblings precede earlier ones.
    for (const frame of pending.values()) stack.push({ ...frame, ancestors: frame.ancestors ?? parents });
  }
}

module.exports = { glob };
