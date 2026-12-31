'use strict';
// H5 — MCP-over-WebSocket, end-to-end, inside the real bundle under quaude: a
// ws-configured MCP server, the bundle connects (npm ws, over node-shim's http and
// net), does the MCP handshake, the model calls the ws MCP tool, and the
// tool's result marshals back into the Anthropic tool_result.
const test = require('node:test');
const { spawnCollect } = require('../lib/spawn-collect.cjs');
const { throwawayHome } = require('../lib/throwaway-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { REPO, tjsPath, skipUnlessTjs, engineSpawn, LOADER } = require('../lib/node-shim-helper.cjs');
const { startMockAnthropic, cannedSSE, cannedToolUseSSE } = require('../lib/mock-anthropic-helper.cjs');
const { toolResultText, assertFailsOnMissingOutput } = require('../../scripts/lib/tool-result.cjs');
const { startMockMcpWs } = require('./mock-mcp-ws.cjs');

const { runScanned } = require('../lib/debug-log-gate.cjs');
function providerBin() { const p = process.env.CLODE_PROVIDER_BIN; return p && fs.existsSync(p) ? p : null; }
// THROUGH CLODE'S OWN STAGING (../lib/oracle-models.cjs's stageCli), not the raw
// extractor directly. The raw libexec/extract-claude-js.cjs emits the graph
// EXACTLY as upstream shipped it, residual cyclic
// `import.meta.require("/$bunfs/root/chunk-….js")` edges and all; only clode's
// staging (libexec/clode-extract.cjs) merges those away. This file used to call
// the raw extractor directly and died on the first residual require — see
// oracle-models.cjs's own header for the full incident (five CI jobs at once).
function stageBundle(bin) {
  const { dir, cli } = require('../lib/oracle-models.cjs').stageCli(bin);
  return { dir, cli };
}
// Every turn writes a debug log, READ after it (test/lib/debug-log-gate.cjs): no naude runs beside it here, so the absolute
// rules (shim faults, timeouts), and a finding fails the row with its lines.
let debugRuns = 0;
function bootP(cli, dir, args, env, timeoutMs) {
  return runScanned(`${dir}-debug-${++debugRuns}.log`, (dbg) => {
    const [cmd, argv] = engineSpawn(['run', LOADER, cli, ...args, ...dbg]);
    return spawnCollect(cmd, argv, { cwd: dir, env }, { timeoutMs });
  }, { label: `quaude (${args.join(' ').slice(0, 80)})` });
}
const MCP_MARKER = 'MCP-WS-NEEDLE-8842';

// Skipped from 2026-09-02 to 2026-12-27: the server never got a connection under quaude while naude's got all four MCP
// events. The bundle's client is npm ws, which hands http.request a createConnection of its own, and node-shim refused
// it (net.connect and tls.connect behind it were walls too). They are real now: test/shim/node-shim-ws-client.test.cjs.
test('MCP-over-WebSocket under tjs: connect + handshake + tool call', async (t) => {
  if (skipUnlessTjs(t)) return;
  const bin = providerBin(); if (!bin) { t.skip('no CLODE_PROVIDER_BIN'); return; }
  const mcp = await startMockMcpWs({ marker: MCP_MARKER, toolName: 'echo_needle' });
  if (!mcp) { t.skip('no ws package available for the mock MCP server'); return; }
  try {
    const { dir, cli } = stageBundle(bin);
    const mcpConfig = path.join(dir, 'mcp.json');
    fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { mymock: { type: 'ws', url: mcp.url } } }));
    // Judged on the tool_result (scripts/lib/tool-result.cjs), not the follow-up body: the
    // body carries the tool_use and the tool definitions too, so a substring search of it
    // proves nothing about what the MCP call returned.
    const MCP = { name: 'mcp__mymock__echo_needle', input: {}, id: 'toolu_mcp_1' };
    const returned = (m) => toolResultText(m, MCP.id).includes(MCP_MARKER);
    assertFailsOnMissingOutput(returned, MCP);
    const mock = await startMockAnthropic({
      respond: (body) => body.includes(MCP.id) ? cannedSSE('MCPDONE') : cannedToolUseSSE(MCP.name, MCP.input, MCP.id),
    });
    try {
      const env = { ...process.env, ...throwawayHome(`${dir}-home`), ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-mock', NODE_PATH: path.join(REPO, 'deps', 'claude', 'node_modules') };
      const r = await bootP(cli, dir, ['-p', 'call the mcp tool', '--allowedTools', MCP.name, '--mcp-config', mcpConfig], env, 120000);
      assert.ok(mcp.seen.includes('initialize'),
        `MCP server never got initialize — the ws transport failed to connect. seen=${JSON.stringify(mcp.seen)}\nstderr:\n${r.stderr.slice(-600)}`);
      assert.ok(mcp.seen.includes('tools/call'),
        `MCP tool was never called over ws. seen=${JSON.stringify(mcp.seen)}`);
      assert.ok(returned(mock),
        `MCP tool result did not propagate to the tool_result: ${JSON.stringify(toolResultText(mock, MCP.id).slice(0, 1500))}`);
    } finally { await mock.close(); }
  } finally { await mcp.close(); }
});
