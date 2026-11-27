import test from 'node:test';
import assert from 'node:assert/strict';
import { parseToml, serializeCodexMcpServers } from '../src/parsers/toml.js';

test('parses BOM, quoted table segments, Windows paths, escapes, comments and multiline values', () => {
  const config = parseToml(`\uFEFF# config
[mcp_servers."my.srv"]
command = 'C:\\Program Files\\Node\\node.exe' # outside
args = [
  "line\\nnext", # comment
  'C:\\work\\server.js',
  "hash#inside"
]
metadata = { label = "a#b", nested = { enabled = true, count = 2 } }
[mcp_servers."my.srv".env]
API_TOKEN = "a\\t\\\"b#c"
PLAIN = 'x#y'
`);
  const srv = config.mcp_servers['my.srv'];
  assert.equal(srv.command, 'C:\\Program Files\\Node\\node.exe');
  assert.deepEqual(srv.args, ['line\nnext', 'C:\\work\\server.js', 'hash#inside']);
  assert.deepEqual(srv.metadata, { label: 'a#b', nested: { enabled: true, count: 2 } });
  assert.deepEqual(srv.env, { API_TOKEN: 'a\t"b#c', PLAIN: 'x#y' });
});

test('serializes Codex servers and round trips quoted names, env, headers and backslashes', () => {
  const input = {
    'my.srv': {
      command: 'C:\\Program Files\\node.exe', args: ['C:\\work\\server.js', "O'Brien", 'a#b'],
      cwd: 'C:\\work', env: { API_TOKEN: '${API_TOKEN}', PATH_HINT: 'C:\\tools' },
      headers: { Authorization: '${AUTHORIZATION}', 'X-Label': 'a#b' }, disabled: true,
    },
    remote: { url: 'https://example.test/mcp?mode=fast' },
  };
  const text = serializeCodexMcpServers(input);
  assert.match(text, /\[mcp_servers\."my\.srv"\.env\]/);
  assert.match(text, /command = 'C:\\Program Files\\node\.exe'/);
  assert.match(text, /enabled = false/);
  const parsed = parseToml(text).mcp_servers;
  assert.equal(parsed['my.srv'].command, input['my.srv'].command);
  assert.deepEqual(parsed['my.srv'].args, input['my.srv'].args);
  assert.deepEqual(parsed['my.srv'].env, input['my.srv'].env);
  assert.deepEqual(parsed['my.srv'].http_headers, input['my.srv'].headers);
  assert.equal(parsed['my.srv'].enabled, false);
  assert.equal(parsed.remote.url, input.remote.url);
});
