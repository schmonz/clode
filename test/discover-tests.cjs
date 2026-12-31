'use strict';
const fs = require('node:fs');
const path = require('node:path');

// The suite and its checks share one walk. A fixture can itself look like a
// runnable test. Skip fixture trees, dependencies and hidden files (including
// AppleDouble sidecars) at every depth.
function discoverTests(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'fixtures') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...discoverTests(p));
    else if (e.name.endsWith('.test.cjs')) out.push(p);
  }
  return out;
}

module.exports = discoverTests;
