import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repo, 'bin', 'mcp-doctor.js');
const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;

test('CLI help, version, JSON scan, Markdown check, dry-run conversion and unknown command', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doctor-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: {
    fixture: { command: process.execPath, env: { API_TOKEN: 'CLI-MOCK-SECRET' } },
  } }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd, env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  const help = run('--help');
  assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /Usage:/);
  const ver = run('--version');
  assert.equal(ver.status, 0, ver.stderr); assert.equal(ver.stdout.trim(), version);
  const scan = run('scan', '--json', '--cwd', cwd);
  assert.equal(scan.status, 0, scan.stderr);
  const data = JSON.parse(scan.stdout);
  assert.equal(data.servers.length, 1);
  assert.equal(data.servers[0].name, 'fixture');
  assert.equal(scan.stdout.includes('CLI-MOCK-SECRET'), false);
  const check = run('check', '--md', '--cwd', cwd);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /# MCP Doctor Report/);
  assert.match(check.stdout, /\| OK \| antigravity \| `fixture` \|/);
  const converted = run('convert', '--from', 'antigravity', '--to', 'codex', '--dry-run', '--cwd', cwd);
  assert.equal(converted.status, 0, converted.stderr);
  assert.match(converted.stdout, /\[mcp_servers\.fixture\]/);
  assert.match(converted.stdout, /\$\{API_TOKEN\}/);
  assert.equal(converted.stdout.includes('CLI-MOCK-SECRET'), false);
  const unknown = run('bogus');
  assert.equal(unknown.status, 2); assert.match(unknown.stderr, /Unknown command: bogus/);
});
