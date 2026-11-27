const USE_COLOR = !process.env.NO_COLOR && process.stdout.isTTY;

const c = {
  reset: (s) => (USE_COLOR ? `\x1b[0m${s}\x1b[0m` : s),
  bold: (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (USE_COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s) => (USE_COLOR ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (USE_COLOR ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (USE_COLOR ? `\x1b[31m${s}\x1b[0m` : s),
  cyan: (s) => (USE_COLOR ? `\x1b[36m${s}\x1b[0m` : s),
  gray: (s) => (USE_COLOR ? `\x1b[90m${s}\x1b[0m` : s),
};

function badge(status) {
  switch (status) {
    case 'ok': return c.green('[OK]  ');
    case 'warn': return c.yellow('[WARN]');
    case 'fail': return c.red('[FAIL]');
    case 'skip': return c.gray('[SKIP]');
    default: return `[${status}]`;
  }
}

export function formatScanText(scan) {
  const lines = [];
  const activeSources = scan.sources.filter((s) => s.exists);
  lines.push(c.bold(`mcp-doctor scan`) + c.dim(`  (${scan.scannedAt})`));
  lines.push(
    `Found ${c.cyan(String(scan.servers.length))} MCP server(s) across ${c.cyan(String(activeSources.length))} config file(s).`
  );
  lines.push('');

  const bySource = new Map();
  for (const srv of scan.servers) {
    if (!bySource.has(srv.source)) bySource.set(srv.source, []);
    bySource.get(srv.source).push(srv);
  }

  for (const src of activeSources) {
    const list = bySource.get(src.source) || [];
    lines.push(`${c.bold(src.source)} ${c.dim(`(${src.scope}) -> ${src.path}`)}`);
    if (src.error) {
      lines.push(`  ${c.red('[PARSE ERROR]')} ${src.error}`);
      continue;
    }
    if (list.length === 0) {
      lines.push(`  ${c.dim('(empty)')}`);
      continue;
    }
    for (const srv of list) {
      const state = srv.disabled ? c.gray('disabled') : c.green(srv.transport);
      const target = srv.transport === 'stdio'
        ? [srv.command, ...(srv.args || [])].join(' ')
        : (srv.url || '-');
      lines.push(`  - ${c.bold(srv.name)} [${state}] ${c.dim(target)}`);
      for (const w of srv.warnings) {
        lines.push(`      ${c.yellow('!')} ${w}`);
      }
    }
  }

  if (scan.duplicates.length > 0) {
    lines.push('');
    lines.push(c.yellow('Duplicate MCP names across agents:'));
    for (const dup of scan.duplicates) {
      lines.push(`  - ${c.bold(dup.name)}: ${dup.sources.join(', ')}`);
    }
  }

  lines.push('');
  lines.push(c.dim('All sensitive env/header/URL tokens are automatically redacted.'));
  return lines.join('\n');
}

export function formatCheckText(scan, results, { probe = false } = {}) {
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;

  const lines = [];
  lines.push(
    c.bold(`mcp-doctor check${probe ? ' --probe' : ''}`) +
    c.dim(`  (${scan.scannedAt})`)
  );
  lines.push(
    `Summary: ${c.green(`${counts.ok} ok`)} · ${c.yellow(`${counts.warn} warn`)} · ${c.red(`${counts.fail} fail`)} · ${c.gray(`${counts.skip} skip`)}`
  );
  lines.push('');

  const bySource = new Map();
  for (const r of results) {
    const key = r.server.source;
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(r);
  }

  for (const [source, list] of bySource.entries()) {
    lines.push(c.bold(source));
    for (const r of list) {
      const timing = typeof r.latencyMs === 'number' && r.level === 'probe'
        ? c.dim(` (${r.latencyMs}ms)`)
        : '';
      lines.push(`  ${badge(r.status)} ${c.bold(r.server.name.padEnd(22))} ${r.summary}${timing}`);
      if (r.issues && r.issues.length > 0 && r.status !== 'skip') {
        for (const issue of r.issues) {
          if (issue !== r.summary) {
            lines.push(`           ${c.yellow('!')} ${issue}`);
          }
        }
      }
    }
  }

  return lines.join('\n');
}

export function formatCheckMarkdown(scan, results, { probe = false } = {}) {
  const lines = [
    `# MCP Doctor Report (${probe ? 'Live Probe' : 'Static Check'})`,
    '',
    `- Scanned at: \`${scan.scannedAt}\``,
    `- Platform: \`${scan.platform}\``,
    `- Total servers: ${results.length}`,
    '',
    '| Status | Agent | Server | Transport | Detail | Latency |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const r of results) {
    const latency = typeof r.latencyMs === 'number' && r.level === 'probe' ? `${r.latencyMs}ms` : '-';
    const detail = String(r.summary || '').replace(/\|/g, '\\|');
    lines.push(
      `| ${r.status.toUpperCase()} | ${r.server.source} | \`${r.server.name}\` | ${r.server.transport} | ${detail} | ${latency} |`
    );
  }

  return lines.join('\n') + '\n';
}
