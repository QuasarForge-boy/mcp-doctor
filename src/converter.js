import fs from 'node:fs';
import path from 'node:path';
import { isSensitiveKey } from './scanner.js';
import { serializeCodexMcpServers } from './parsers/toml.js';

export const SUPPORTED_TARGETS = ['antigravity', 'cursor', 'claude-code', 'codex'];

export function convertServers(servers, {
  target = 'antigravity',
  includeDisabled = false,
  includeHostBound = false,
  keepLocalEnv = false,
} = {}) {
  if (!SUPPORTED_TARGETS.includes(target)) {
    throw new Error(`Unsupported target "${target}". Expected one of: ${SUPPORTED_TARGETS.join(', ')}`);
  }

  const mcpServers = {};
  const skipped = [];
  const placeholderVars = new Set();

  for (const srv of servers) {
    if (srv.disabled && !includeDisabled) {
      skipped.push({ name: srv.name, reason: 'disabled in source config' });
      continue;
    }
    if (srv.hostBound && !includeHostBound) {
      skipped.push({ name: srv.name, reason: 'host-bound internal server' });
      continue;
    }

    const raw = srv._raw || {};
    const entry = {};

    if (srv.transport === 'stdio') {
      entry.command = raw.command || srv.command;
      if (Array.isArray(raw.args) && raw.args.length > 0) entry.args = [...raw.args];
      if (raw.cwd) entry.cwd = path.resolve(raw.cwd);

      const envOut = {};
      for (const [k, v] of Object.entries(raw.env || {})) {
        if (isSensitiveKey(k) && !keepLocalEnv) {
          envOut[k] = `\${${k}}`;
          placeholderVars.add(k);
        } else {
          envOut[k] = String(v);
        }
      }
      if (Object.keys(envOut).length > 0) entry.env = envOut;
    } else if (srv.transport === 'http' || srv.transport === 'sse-legacy') {
      entry.url = keepLocalEnv ? (raw.url || srv.url) : srv.url;
      const headersOut = {};
      for (const [k, v] of Object.entries(raw.headers || {})) {
        if (isSensitiveKey(k) && !keepLocalEnv) {
          const varName = k.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
          headersOut[k] = `\${${varName}}`;
          placeholderVars.add(varName);
        } else {
          headersOut[k] = String(v);
        }
      }
      if (Object.keys(headersOut).length > 0) entry.headers = headersOut;
    } else {
      skipped.push({ name: srv.name, reason: 'unknown transport (missing command/url)' });
      continue;
    }

    if (srv.disabled) entry.disabled = true;

    let key = srv.name;
    if (Object.prototype.hasOwnProperty.call(mcpServers, key)) {
      key = `${srv.source.replace(/[^a-zA-Z0-9_-]/g, '-')}-${srv.name}`;
    }
    mcpServers[key] = entry;
  }

  const outputText = target === 'codex'
    ? serializeCodexMcpServers(mcpServers)
    : JSON.stringify({ mcpServers }, null, 2) + '\n';

  return {
    target,
    format: target === 'codex' ? 'toml' : 'json',
    convertedCount: Object.keys(mcpServers).length,
    skipped,
    placeholderVars: [...placeholderVars],
    mcpServers,
    outputText,
  };
}

export function writeWithBackup(outPath, content) {
  const absPath = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  let backupPath = null;
  if (fs.existsSync(absPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = `${absPath}.bak.${stamp}`;
    fs.copyFileSync(absPath, backupPath);
  }
  fs.writeFileSync(absPath, content, 'utf8');
  return { absPath, backupPath };
}
