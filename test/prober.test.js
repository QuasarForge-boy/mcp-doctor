import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { resolveExecutable, staticCheckServer, probeStdioServer, probeHttpServer, checkServers } from '../src/prober.js';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-doctor-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const stdio = (overrides = {}) => ({ name: 'mock', source: 'test', transport: 'stdio', command: process.execPath, args: [], warnings: [], ...overrides });

test('resolveExecutable finds absolute and PATH commands and rejects missing commands', (t) => {
  const dir = temp(t);
  const name = process.platform === 'win32' ? 'tool.cmd' : 'tool';
  const file = path.join(dir, name);
  fs.writeFileSync(file, '');
  assert.deepEqual(resolveExecutable(file), { found: true, resolved: file });
  assert.equal(resolveExecutable('tool', { PATH: dir }).resolved, file);
  assert.deepEqual(resolveExecutable(''), { found: false, resolved: null });
  assert.equal(resolveExecutable(path.join(dir, 'missing')).found, false);
});

test('static checks cover ok, warn, fail, skip, missing cwd and absolute script', (t) => {
  const dir = temp(t);
  assert.equal(staticCheckServer(stdio()).status, 'ok');
  assert.equal(staticCheckServer(stdio({ warnings: ['host-bound'] })).status, 'warn');
  assert.equal(staticCheckServer(stdio({ disabled: true })).status, 'skip');
  assert.equal(staticCheckServer(stdio({ command: path.join(dir, 'missing') })).status, 'fail');
  assert.match(staticCheckServer(stdio({ cwd: path.join(dir, 'missing') })).summary, /Missing cwd/);
  assert.match(staticCheckServer(stdio({ args: [path.join(dir, 'missing.js')] })).summary, /Missing script/);
  assert.equal(staticCheckServer({ transport: 'unknown', warnings: [] }).status, 'fail');
  assert.equal(staticCheckServer({ transport: 'sse-legacy', url: 'https://example.test/sse', warnings: [] }).status, 'warn');
  assert.equal(staticCheckServer({ transport: 'http', url: 'file:///tmp/a', warnings: [] }).status, 'fail');
});

test('real stdio MCP initialize and tools/list handshake', async (t) => {
  const dir = temp(t);
  const script = path.join(dir, 'mock.mjs');
  fs.writeFileSync(script, `import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  if (req.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'fixture', version: '1.2' } } }));
  if (req.method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'one' }, { name: 'two' }] } }));
}
`);
  const result = await probeStdioServer(stdio({ args: [script] }), { timeoutMs: 3000 });
  assert.equal(result.status, 'ok');
  assert.equal(result.toolCount, 2);
  assert.equal(result.serverInfo.name, 'fixture');
  assert.equal(result.protocolVersion, '2024-11-05');
});

test('real stdio timeout and early nonzero exit', async (t) => {
  const dir = temp(t);
  const hang = path.join(dir, 'hang.mjs');
  const exit = path.join(dir, 'exit.mjs');
  fs.writeFileSync(hang, 'setInterval(() => {}, 1000);\n');
  fs.writeFileSync(exit, 'process.exit(7);\n');
  const timed = await probeStdioServer(stdio({ args: [hang] }), { timeoutMs: 500 });
  assert.equal(timed.status, 'fail');
  assert.match(timed.summary, /timed out/);
  const early = await probeStdioServer(stdio({ args: [exit] }), { timeoutMs: 3000 });
  assert.equal(early.status, 'fail');
  assert.match(early.summary, /Exited \(7\)/);
});

test('real HTTP initialize: JSON success, auth, server error and timeout', async (t) => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, method: req.method, body: JSON.parse(body) });
    if (req.url === '/hang') return;
    if (req.url === '/auth') { res.writeHead(401); res.end(); return; }
    if (req.url === '/error') { res.writeHead(500); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'http-fixture', version: '2' } } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const probe = (suffix, timeoutMs = 1000) => probeHttpServer({ url: base + suffix }, { timeoutMs });
  const ok = await probe('/ok');
  assert.equal(ok.status, 'ok'); assert.equal(ok.serverInfo.name, 'http-fixture');
  assert.equal((await probe('/auth')).status, 'warn');
  assert.equal((await probe('/error')).status, 'fail');
  const timed = await probe('/hang', 100);
  assert.equal(timed.status, 'fail'); assert.match(timed.summary, /timed out/);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body.method, 'initialize');
});

test('checkServers skips host-bound live probes and disabled servers', async () => {
  const results = await checkServers([
    stdio({ hostBound: true, warnings: ['Host-bound internal MCP service'] }),
    stdio({ disabled: true }),
  ], { probe: true, timeoutMs: 100 });
  assert.deepEqual(results.map((r) => r.status), ['skip', 'skip']);
});
