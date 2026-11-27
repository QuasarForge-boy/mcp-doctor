import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanAll, discoverSources } from '../src/scanner.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doctor-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeDir = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(homeDir); fs.mkdirSync(cwd);
  const put = (base, rel, data) => {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };
  return { homeDir, cwd, put };
}

test('discovers every supported global, plugin and project source; detects duplicates and warnings', (t) => {
  const { homeDir, cwd, put } = fixture(t);
  put(homeDir, '.gemini/config/mcp_config.json', { mcpServers: { shared: { command: 'node' }, legacy: { url: 'https://example.test/sse', type: 'sse' } } });
  put(homeDir, '.gemini/config/plugins/demo/mcp_config.json', { mcpServers: { plugin: { command: 'node' } } });
  put(homeDir, '.codex/config.toml', '[mcp_servers.codex]\ncommand = "node"\n');
  put(homeDir, '.claude.json', { mcpServers: { shared: { command: 'node' } } });
  put(homeDir, '.cursor/mcp.json', { mcpServers: { cua_repl: { command: 'node' } } });
  put(homeDir, '.gemini/settings.json', { mcpServers: { gemini: { url: 'https://example.test/mcp' } } });
  put(cwd, '.mcp.json', { mcpServers: { projectClaude: { command: 'node' } } });
  put(cwd, '.cursor/mcp.json', { mcpServers: { projectCursor: { command: 'node' } } });
  const scan = scanAll({ homeDir, cwd });
  assert.equal(scan.servers.length, 9);
  assert.equal(scan.sources.filter((s) => s.exists).length, 8);
  assert.deepEqual(new Set(scan.sources.filter((s) => s.exists).map((s) => `${s.source}:${s.scope}`)),
    new Set(['antigravity:global', 'antigravity-plugin:demo:plugin', 'codex:global', 'claude-code:global', 'cursor:global', 'gemini-cli:global', 'claude-code:project', 'cursor:project']));
  assert.deepEqual(scan.duplicates, [{ name: 'shared', sources: ['antigravity', 'claude-code'] }]);
  assert.equal(scan.servers.find((s) => s.name === 'legacy').transport, 'sse-legacy');
  assert.match(scan.servers.find((s) => s.name === 'legacy').warnings.join(' '), /legacy/i);
  assert.equal(scan.servers.find((s) => s.name === 'cua_repl').hostBound, true);
  assert.match(scan.servers.find((s) => s.name === 'cua_repl').warnings.join(' '), /host-bound/i);
  assert.equal(discoverSources({ homeDir, cwd }).length, 8);
  assert.equal(scanAll({ homeDir, cwd, agentFilter: 'antigravity' }).servers.length, 3);
});

test('tolerates malformed JSON and never serializes env, header or URL secrets', (t) => {
  const { homeDir, cwd, put } = fixture(t);
  const secrets = ['env-mock-SECRET-123', 'header-mock-SECRET-456', 'url-mock-SECRET-789', 'password-mock-SECRET-000'];
  put(homeDir, '.gemini/config/mcp_config.json', { mcpServers: {
    local: { command: 'node', env: { API_TOKEN: secrets[0], NORMAL: 'visible' } },
    remote: { url: `https://alice:${secrets[3]}@example.test/mcp?access_token=${secrets[2]}`, headers: { Authorization: secrets[1] } },
  } });
  put(homeDir, '.cursor/mcp.json', '{ invalid json');
  const scan = scanAll({ homeDir, cwd });
  assert.equal(scan.parseErrors.length, 1);
  assert.equal(scan.servers.length, 2);
  const serialized = JSON.stringify(scan);
  for (const secret of secrets) assert.equal(serialized.includes(secret), false, secret);
  assert.equal(scan.servers.find((s) => s.name === 'local').envRedacted.API_TOKEN, '[REDACTED]');
  assert.equal(scan.servers.find((s) => s.name === 'remote').headersRedacted.Authorization, '[REDACTED]');
  assert.equal(scan.servers.find((s) => s.name === 'remote')._raw.headers.Authorization, secrets[1]);
});
