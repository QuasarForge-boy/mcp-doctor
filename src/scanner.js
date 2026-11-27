import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseToml } from './parsers/toml.js';

const SENSITIVE_KEY_RE = /(key|token|secret|password|passwd|auth|cookie|credential|private|bearer|session)/i;
const HOST_BOUND_COMMAND_RE = /(ChatGPT\.exe|node_repl\.exe|codex-computer-use)/i;
const HOST_BOUND_NAMES = new Set(['cua_repl', 'node_repl']);

export function isSensitiveKey(key) {
  return SENSITIVE_KEY_RE.test(String(key));
}

export function redactMap(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = isSensitiveKey(k) ? '[REDACTED]' : String(v ?? '');
  }
  return out;
}

export function redactUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) {
      u.username = u.username ? 'REDACTED' : '';
      u.password = u.password ? 'REDACTED' : '';
    }
    for (const key of [...u.searchParams.keys()]) {
      if (isSensitiveKey(key)) {
        u.searchParams.set(key, 'REDACTED');
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function safeReadJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return { empty: true, data: {} };
  return { empty: false, data: JSON.parse(raw) };
}

function classifyTransport(raw) {
  const url = raw.url || raw.serverUrl || raw.httpUrl || null;
  if (raw.command) return 'stdio';
  if (url) {
    if (raw.type === 'sse' || /\/sse(\?|$)/i.test(url)) return 'sse-legacy';
    return 'http';
  }
  return 'unknown';
}

function normalizeServer({ name, raw, source, scope, configPath }) {
  const url = raw.url || raw.serverUrl || raw.httpUrl || null;
  const transport = classifyTransport(raw);
  const disabled = raw.disabled === true || raw.enabled === false;
  const command = raw.command ? String(raw.command) : null;
  const args = Array.isArray(raw.args) ? raw.args.map(String) : [];
  const cwd = raw.cwd ? String(raw.cwd) : null;
  const env = raw.env && typeof raw.env === 'object' ? raw.env : {};
  const headers = (raw.headers || raw.http_headers) && typeof (raw.headers || raw.http_headers) === 'object'
    ? (raw.headers || raw.http_headers)
    : {};

  const warnings = [];
  if (transport === 'sse-legacy') {
    warnings.push('Uses legacy HTTP+SSE transport; prefer Streamable HTTP (/mcp) or mcp-remote bridge.');
  }
  if (HOST_BOUND_NAMES.has(name) || (command && HOST_BOUND_COMMAND_RE.test(command))) {
    warnings.push('Host-bound internal MCP service; not portable across different AI agents.');
  }
  if (transport === 'unknown') {
    warnings.push('Neither command nor url is configured.');
  }

  const record = {
    id: `${source}:${name}`,
    name,
    source,
    scope,
    configPath,
    transport,
    disabled,
    command,
    args,
    cwd,
    url: redactUrl(url),
    envKeys: Object.keys(env),
    envRedacted: redactMap(env),
    headerKeys: Object.keys(headers),
    headersRedacted: redactMap(headers),
    hostBound: HOST_BOUND_NAMES.has(name) || Boolean(command && HOST_BOUND_COMMAND_RE.test(command)),
    warnings,
  };

  // Attach non-enumerable raw config so JSON.stringify never leaks secrets.
  Object.defineProperty(record, '_raw', {
    value: {
      command,
      args,
      cwd,
      url,
      env,
      headers,
      disabled,
    },
    enumerable: false,
    configurable: false,
    writable: false,
  });

  return record;
}

export function discoverSources({ homeDir = os.homedir(), cwd = process.cwd() } = {}) {
  const sources = [
    {
      source: 'antigravity',
      scope: 'global',
      format: 'json',
      path: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      key: 'mcpServers',
    },
    {
      source: 'codex',
      scope: 'global',
      format: 'toml',
      path: path.join(homeDir, '.codex', 'config.toml'),
      key: 'mcp_servers',
    },
    {
      source: 'claude-code',
      scope: 'global',
      format: 'json',
      path: path.join(homeDir, '.claude.json'),
      key: 'mcpServers',
    },
    {
      source: 'cursor',
      scope: 'global',
      format: 'json',
      path: path.join(homeDir, '.cursor', 'mcp.json'),
      key: 'mcpServers',
    },
    {
      source: 'gemini-cli',
      scope: 'global',
      format: 'json',
      path: path.join(homeDir, '.gemini', 'settings.json'),
      key: 'mcpServers',
    },
    {
      source: 'claude-code',
      scope: 'project',
      format: 'json',
      path: path.join(cwd, '.mcp.json'),
      key: 'mcpServers',
    },
    {
      source: 'cursor',
      scope: 'project',
      format: 'json',
      path: path.join(cwd, '.cursor', 'mcp.json'),
      key: 'mcpServers',
    },
  ];

  // Discover Antigravity plugin-scoped mcp_config.json files.
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pluginMcp = path.join(pluginsDir, entry.name, 'mcp_config.json');
        if (fs.existsSync(pluginMcp)) {
          sources.push({
            source: `antigravity-plugin:${entry.name}`,
            scope: 'plugin',
            format: 'json',
            path: pluginMcp,
            key: 'mcpServers',
          });
        }
      }
    } catch {
      // Ignore unreadable plugin directory.
    }
  }

  return sources;
}

export function scanAll({ homeDir = os.homedir(), cwd = process.cwd(), agentFilter = null } = {}) {
  const discovered = discoverSources({ homeDir, cwd });
  const sources = [];
  const servers = [];
  const parseErrors = [];

  for (const src of discovered) {
    if (agentFilter && src.source !== agentFilter && !src.source.startsWith(`${agentFilter}-plugin:`)) {
      continue;
    }

    const exists = fs.existsSync(src.path);
    if (!exists) {
      sources.push({
        source: src.source,
        scope: src.scope,
        path: src.path,
        exists: false,
        serverCount: 0,
      });
      continue;
    }

    try {
      let map = {};
      if (src.format === 'toml') {
        const rawText = fs.readFileSync(src.path, 'utf8');
        const parsed = parseToml(rawText);
        map = parsed[src.key] && typeof parsed[src.key] === 'object' ? parsed[src.key] : {};
      } else {
        const { data } = safeReadJson(src.path);
        map = data && typeof data[src.key] === 'object' && data[src.key] !== null ? data[src.key] : {};
      }

      const names = Object.keys(map);
      sources.push({
        source: src.source,
        scope: src.scope,
        path: src.path,
        exists: true,
        serverCount: names.length,
      });

      for (const name of names) {
        const raw = map[name];
        if (!raw || typeof raw !== 'object') continue;
        servers.push(
          normalizeServer({
            name,
            raw,
            source: src.source,
            scope: src.scope,
            configPath: src.path,
          })
        );
      }
    } catch (err) {
      sources.push({
        source: src.source,
        scope: src.scope,
        path: src.path,
        exists: true,
        serverCount: 0,
        error: err.message,
      });
      parseErrors.push({
        source: src.source,
        path: src.path,
        error: err.message,
      });
    }
  }

  // Detect duplicate server names across sources.
  const byName = new Map();
  for (const srv of servers) {
    if (!byName.has(srv.name)) byName.set(srv.name, []);
    byName.get(srv.name).push(srv.source);
  }
  const duplicates = [];
  for (const [name, list] of byName.entries()) {
    if (list.length > 1) {
      duplicates.push({ name, sources: list });
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    platform: process.platform,
    sources,
    servers,
    duplicates,
    parseErrors,
  };
}
