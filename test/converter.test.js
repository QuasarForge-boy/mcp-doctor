import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convertServers, writeWithBackup } from '../src/converter.js';
import { parseToml } from '../src/parsers/toml.js';

const servers = [
  { name: 'shared', source: 'codex', transport: 'stdio', command: 'node', _raw: { command: 'node', args: ['server.js'], env: { API_TOKEN: 'mock-secret', MODE: 'dev' } } },
  { name: 'shared', source: 'cursor', transport: 'http', url: 'https://example.test/mcp?api_key=REDACTED', _raw: { url: 'https://example.test/mcp?api_key=mock-url-secret', headers: { Authorization: 'mock-header-secret', 'X-Mode': 'test' } } },
  { name: 'off', source: 'codex', transport: 'stdio', disabled: true, _raw: { command: 'node' } },
  { name: 'cua_repl', source: 'codex', transport: 'stdio', hostBound: true, _raw: { command: 'node' } },
];

for (const target of ['antigravity', 'cursor', 'claude-code', 'codex']) {
  test(`converts to ${target} with filtering, placeholders and collision prefix`, () => {
    const result = convertServers(servers, { target });
    assert.equal(result.convertedCount, 2);
    assert.deepEqual(result.skipped.map((s) => s.name), ['off', 'cua_repl']);
    assert.deepEqual(Object.keys(result.mcpServers), ['shared', 'cursor-shared']);
    assert.equal(result.mcpServers.shared.env.API_TOKEN, '${API_TOKEN}');
    assert.equal(result.mcpServers['cursor-shared'].headers.Authorization, '${AUTHORIZATION}');
    assert.equal(result.mcpServers['cursor-shared'].url.includes('mock-url-secret'), false);
    assert.deepEqual(new Set(result.placeholderVars), new Set(['API_TOKEN', 'AUTHORIZATION']));
    if (target === 'codex') {
      const parsed = parseToml(result.outputText);
      assert.equal(parsed.mcp_servers.shared.env.API_TOKEN, '${API_TOKEN}');
      assert.equal(parsed.mcp_servers['cursor-shared'].http_headers.Authorization, '${AUTHORIZATION}');
    } else {
      assert.deepEqual(JSON.parse(result.outputText).mcpServers, result.mcpServers);
    }
  });
}

test('explicit inclusion and keepLocalEnv retain source values', () => {
  const result = convertServers(servers, { target: 'cursor', includeDisabled: true, includeHostBound: true, keepLocalEnv: true });
  assert.equal(result.convertedCount, 4);
  assert.equal(result.mcpServers.off.disabled, true);
  assert.equal(result.mcpServers.shared.env.API_TOKEN, 'mock-secret');
  assert.equal(result.mcpServers['cursor-shared'].headers.Authorization, 'mock-header-secret');
  assert.match(result.mcpServers['cursor-shared'].url, /mock-url-secret/);
  assert.deepEqual(result.placeholderVars, []);
});

test('writeWithBackup creates a timestamped backup on overwrite', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doctor-convert-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'nested', 'mcp.json');
  assert.equal(writeWithBackup(file, 'old').backupPath, null);
  const result = writeWithBackup(file, 'new');
  assert.match(result.backupPath, /mcp\.json\.bak\.\d{4}-/);
  assert.equal(fs.readFileSync(result.backupPath, 'utf8'), 'old');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
});
