import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const SCRIPT_EXT_RE = /\.(m?js|cjs|py|ts|sh|ps1|cmd|bat)$/i;

export function resolveExecutable(command, env = process.env) {
  if (!command) return { found: false, resolved: null };

  const hasSeparator = command.includes('/') || command.includes('\\') || path.isAbsolute(command);
  if (hasSeparator) {
    if (fs.existsSync(command)) return { found: true, resolved: command };
    if (process.platform === 'win32') {
      for (const ext of ['.exe', '.cmd', '.bat', '.ps1']) {
        if (fs.existsSync(command + ext)) return { found: true, resolved: command + ext };
      }
    }
    return { found: false, resolved: null };
  }

  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.PS1').split(';').filter(Boolean)
    : [''];

  for (const dir of dirs) {
    const direct = path.join(dir, command);
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return { found: true, resolved: direct };
    }
    if (process.platform === 'win32') {
      for (const ext of exts) {
        const candidate = path.join(dir, command + ext.toLowerCase());
        const candidateUpper = path.join(dir, command + ext.toUpperCase());
        if (fs.existsSync(candidate)) return { found: true, resolved: candidate };
        if (fs.existsSync(candidateUpper)) return { found: true, resolved: candidateUpper };
      }
    }
  }

  return { found: false, resolved: null };
}

export function staticCheckServer(server) {
  const issues = [...(server.warnings || [])];

  if (server.disabled) {
    return {
      status: 'skip',
      level: 'disabled',
      resolvedCommand: null,
      issues,
      summary: 'Disabled in configuration',
    };
  }

  if (server.transport === 'unknown') {
    return {
      status: 'fail',
      level: 'config',
      resolvedCommand: null,
      issues: [...issues, 'Missing command or url.'],
      summary: 'Invalid server configuration',
    };
  }

  if (server.transport === 'http' || server.transport === 'sse-legacy') {
    let validUrl = false;
    try {
      const parsed = new URL(server._raw?.url || server.url);
      validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      validUrl = false;
    }

    if (!validUrl) {
      return {
        status: 'fail',
        level: 'config',
        resolvedCommand: null,
        issues: [...issues, 'Invalid HTTP(S) URL.'],
        summary: 'Invalid remote URL',
      };
    }

    return {
      status: server.transport === 'sse-legacy' ? 'warn' : 'ok',
      level: 'static',
      resolvedCommand: null,
      issues,
      summary: server.transport === 'sse-legacy'
        ? 'Valid URL (legacy SSE transport)'
        : 'Valid remote Streamable HTTP URL',
    };
  }

  // stdio checks
  const exe = resolveExecutable(server.command);
  if (!exe.found) {
    return {
      status: 'fail',
      level: 'static',
      resolvedCommand: null,
      issues: [...issues, `Executable not found: ${server.command}`],
      summary: `Missing executable (${server.command})`,
    };
  }

  if (server.cwd && !fs.existsSync(server.cwd)) {
    issues.push(`Working directory does not exist: ${server.cwd}`);
    return {
      status: 'fail',
      level: 'static',
      resolvedCommand: exe.resolved,
      issues,
      summary: `Missing cwd (${server.cwd})`,
    };
  }

  // Check absolute script paths in args
  for (const arg of server.args || []) {
    if (path.isAbsolute(arg) && SCRIPT_EXT_RE.test(arg) && !fs.existsSync(arg)) {
      issues.push(`Referenced script not found: ${arg}`);
      return {
        status: 'fail',
        level: 'static',
        resolvedCommand: exe.resolved,
        issues,
        summary: `Missing script (${path.basename(arg)})`,
      };
    }
  }

  return {
    status: issues.length > 0 ? 'warn' : 'ok',
    level: 'static',
    resolvedCommand: exe.resolved,
    issues,
    summary: issues.length > 0 ? issues[0] : 'Executable and paths verified',
  };
}

function killProcessTree(child) {
  if (!child || !child.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      // taskkill may be unavailable or denied; do not leave a probe child alive.
      if (child.exitCode === null) child.kill();
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // Ignore cleanup errors.
  }
}

export function probeStdioServer(server, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const raw = server._raw || {};
    const exe = resolveExecutable(raw.command || server.command);
    if (!exe.found) {
      return resolve({
        status: 'fail',
        level: 'probe',
        latencyMs: 0,
        summary: `Executable not found: ${server.command}`,
      });
    }

    const startedAt = Date.now();
    const mergedEnv = { ...process.env, ...(raw.env || {}) };
    const args = raw.args || server.args || [];
    const cwd = raw.cwd || server.cwd || process.cwd();

    let spawnCmd = exe.resolved;
    let spawnArgs = args;
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe.resolved);
    if (isWinBatch) {
      spawnCmd = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', exe.resolved, ...args];
    }

    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let serverInfo = null;
    let protocolVersion = null;
    let initOk = false;

    const child = spawn(spawnCmd, spawnArgs, {
      cwd,
      env: mergedEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killProcessTree(child);
      resolve({
        ...result,
        latencyMs: Date.now() - startedAt,
      });
    };

    const timer = setTimeout(() => {
      if (initOk) {
        return finish({
          status: 'ok',
          level: 'probe',
          serverInfo,
          protocolVersion,
          toolCount: null,
          summary: `${serverInfo?.name || 'MCP'} ${serverInfo?.version || ''} initialized (tools/list timed out)`.trim(),
        });
      }
      const errHint = stderrBuf.trim().split(/\r?\n/).slice(-2).join(' | ');
      finish({
        status: 'fail',
        level: 'probe',
        summary: `Handshake timed out after ${timeoutMs}ms${errHint ? `: ${errHint.slice(0, 160)}` : ''}`,
      });
    }, timeoutMs);

    child.on('error', (err) => {
      finish({
        status: 'fail',
        level: 'probe',
        summary: `Spawn failed: ${err.message}`,
      });
    });

    child.stdin.on('error', () => {});

    child.stderr.on('data', (chunk) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-4000);
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('{')) continue;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }

        if (msg.id === 1) {
          if (msg.error) {
            return finish({
              status: 'fail',
              level: 'probe',
              summary: `Initialize error: ${msg.error.message || JSON.stringify(msg.error)}`,
            });
          }
          if (msg.result) {
            initOk = true;
            serverInfo = msg.result.serverInfo || null;
            protocolVersion = msg.result.protocolVersion || null;
            try {
              child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
              child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
            } catch {
              return finish({
                status: 'ok',
                level: 'probe',
                serverInfo,
                protocolVersion,
                toolCount: null,
                summary: `${serverInfo?.name || 'MCP'} ${serverInfo?.version || ''} initialized`.trim(),
              });
            }
          }
        } else if (msg.id === 2) {
          const tools = Array.isArray(msg.result?.tools) ? msg.result.tools : null;
          const label = [serverInfo?.name || 'MCP', serverInfo?.version].filter(Boolean).join(' ');
          return finish({
            status: 'ok',
            level: 'probe',
            serverInfo,
            protocolVersion,
            toolCount: tools ? tools.length : null,
            summary: tools
              ? `${label} · ${tools.length} tool${tools.length === 1 ? '' : 's'}`
              : `${label} initialized`,
          });
        }
      }
    });

    child.on('close', (code) => {
      if (initOk) {
        const label = [serverInfo?.name || 'MCP', serverInfo?.version].filter(Boolean).join(' ');
        return finish({
          status: 'ok',
          level: 'probe',
          serverInfo,
          protocolVersion,
          toolCount: null,
          summary: `${label} initialized`,
        });
      }
      const errHint = stderrBuf.trim().split(/\r?\n/).slice(-2).join(' | ');
      finish({
        status: 'fail',
        level: 'probe',
        summary: `Exited (${code}) before MCP handshake${errHint ? `: ${errHint.slice(0, 160)}` : ''}`,
      });
    });

    const initRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcp-doctor', version: '0.1.0' },
      },
    };
    try {
      child.stdin.write(JSON.stringify(initRequest) + '\n');
    } catch (err) {
      finish({
        status: 'fail',
        level: 'probe',
        summary: `Failed writing initialize request: ${err.message}`,
      });
    }
  });
}

export async function probeHttpServer(server, { timeoutMs = 10000 } = {}) {
  const raw = server._raw || {};
  const url = raw.url || server.url;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(raw.headers || {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'mcp-doctor', version: '0.1.0' },
        },
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'warn',
        level: 'probe',
        latencyMs,
        httpStatus: res.status,
        summary: `Endpoint reachable (HTTP ${res.status} auth required)`,
      };
    }

    if (!res.ok) {
      return {
        status: 'fail',
        level: 'probe',
        latencyMs,
        httpStatus: res.status,
        summary: `Remote endpoint returned HTTP ${res.status}`,
      };
    }

    let serverInfo = null;
    try {
      const text = await res.text();
      const parsed = JSON.parse(text);
      serverInfo = parsed.result?.serverInfo || null;
    } catch {
      // May be SSE stream or non-JSON acknowledgment.
    }

    const label = [serverInfo?.name || 'Remote MCP', serverInfo?.version].filter(Boolean).join(' ');
    return {
      status: 'ok',
      level: 'probe',
      latencyMs,
      httpStatus: res.status,
      serverInfo,
      summary: `${label} reachable (HTTP ${res.status})`,
    };
  } catch (err) {
    return {
      status: 'fail',
      level: 'probe',
      latencyMs: Date.now() - startedAt,
      summary: err.name === 'AbortError'
        ? `Remote request timed out after ${timeoutMs}ms`
        : `Network error: ${err.message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkServers(servers, { probe = false, timeoutMs = 15000, concurrency = 3 } = {}) {
  const results = new Array(servers.length);
  let cursor = 0;

  async function worker() {
    while (cursor < servers.length) {
      const idx = cursor++;
      const srv = servers[idx];
      const staticRes = staticCheckServer(srv);

      if (!probe || staticRes.status === 'skip' || staticRes.status === 'fail' || srv.hostBound) {
        if (probe && srv.hostBound && staticRes.status !== 'skip') {
          results[idx] = {
            server: srv,
            ...staticRes,
            status: 'skip',
            summary: 'Skipped live probe (host-bound internal server)',
          };
        } else {
          results[idx] = { server: srv, ...staticRes };
        }
        continue;
      }

      const probeRes = srv.transport === 'stdio'
        ? await probeStdioServer(srv, { timeoutMs })
        : await probeHttpServer(srv, { timeoutMs });

      results[idx] = {
        server: srv,
        resolvedCommand: staticRes.resolvedCommand,
        issues: staticRes.issues,
        ...probeRes,
      };
    }
  }

  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, servers.length)) }, () => worker());
  await Promise.all(workers);
  return results;
}
