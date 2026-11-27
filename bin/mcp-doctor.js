#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanAll } from '../src/scanner.js';
import { checkServers } from '../src/prober.js';
import { convertServers, SUPPORTED_TARGETS, writeWithBackup } from '../src/converter.js';
import { formatCheckMarkdown, formatCheckText, formatScanText } from '../src/reporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

function printHelp() {
  console.log(`mcp-doctor v${pkg.version}
Scan, diagnose, live-probe, and convert MCP server configs across AI coding agents.

Usage:
  mcp-doctor scan [options]
  mcp-doctor check [options]
  mcp-doctor convert --from <agent> --to <agent> [options]

Commands:
  scan       Discover MCP configs across Antigravity, Codex, Claude Code, Cursor, Gemini CLI.
  check      Verify executables/paths, or run live MCP JSON-RPC handshakes with --probe.
  convert    Convert MCP servers between agents (${SUPPORTED_TARGETS.join(', ')}).

Options:
  --agent <name>        Filter by source agent (e.g. antigravity, codex, cursor, claude-code)
  --only <name>         Filter by server name (comma-separated)
  --probe               Perform real MCP initialize + tools/list handshake (check only)
  --timeout <ms>        Probe timeout in milliseconds (default: 15000)
  --concurrency <n>     Max concurrent live probes (default: 3)
  --from <agent>        Source agent for convert
  --to <agent>          Target agent for convert (${SUPPORTED_TARGETS.join(', ')})
  --out <path>          Write converted output to file (creates timestamped .bak if file exists)
  --dry-run             Preview converted config without writing files
  --include-disabled    Include disabled servers during convert
  --include-host-bound  Include host-bound internal servers during convert
  --keep-local-env      Keep literal env/header values instead of \${VAR} placeholders
  --cwd <dir>           Workspace directory for project-level MCP discovery
  --json                Output machine-readable JSON (secrets always redacted)
  --md                  Output Markdown report (check only)
  -v, --version         Show version
  -h, --help            Show this help message
`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = {};
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') {
      flags.help = true;
    } else if (a === '-v' || a === '--version') {
      flags.version = true;
    } else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      const booleanFlags = new Set([
        'probe', 'json', 'md', 'dry-run', 'include-disabled', 'include-host-bound', 'keep-local-env',
      ]);
      if (booleanFlags.has(key)) {
        flags[key] = true;
      } else if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }

  return { command: positionals[0] || 'scan', flags };
}

function filterByOnly(servers, onlyFlag) {
  if (!onlyFlag || typeof onlyFlag !== 'string') return servers;
  const allow = new Set(onlyFlag.split(',').map((s) => s.trim()).filter(Boolean));
  return servers.filter((s) => allow.has(s.name) || allow.has(s.id));
}

async function main() {
  const { command, flags } = parseArgs(process.argv);

  if (flags.version) {
    console.log(pkg.version);
    return;
  }
  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const cwd = typeof flags.cwd === 'string' ? path.resolve(flags.cwd) : process.cwd();
  const agentFilter = typeof flags.agent === 'string' ? flags.agent : null;

  if (command === 'scan') {
    const scan = scanAll({ cwd, agentFilter });
    scan.servers = filterByOnly(scan.servers, flags.only);
    if (flags.json) {
      console.log(JSON.stringify(scan, null, 2));
    } else {
      console.log(formatScanText(scan));
    }
    return;
  }

  if (command === 'check') {
    const scan = scanAll({ cwd, agentFilter });
    const targetServers = filterByOnly(scan.servers, flags.only);
    const timeoutMs = flags.timeout ? Number.parseInt(flags.timeout, 10) : 15000;
    const concurrency = flags.concurrency ? Number.parseInt(flags.concurrency, 10) : 3;
    const probe = Boolean(flags.probe);

    const results = await checkServers(targetServers, { probe, timeoutMs, concurrency });
    if (flags.json) {
      console.log(JSON.stringify({ scannedAt: scan.scannedAt, probe, results }, null, 2));
    } else if (flags.md) {
      console.log(formatCheckMarkdown(scan, results, { probe }));
    } else {
      console.log(formatCheckText(scan, results, { probe }));
    }

    const hasFail = results.some((r) => r.status === 'fail');
    process.exitCode = hasFail ? 1 : 0;
    return;
  }

  if (command === 'convert') {
    const fromAgent = typeof flags.from === 'string' ? flags.from : agentFilter;
    const toAgent = typeof flags.to === 'string' ? flags.to : 'antigravity';
    if (!fromAgent) {
      console.error('Error: convert requires --from <agent> (e.g. --from codex --to antigravity).');
      process.exitCode = 2;
      return;
    }

    const scan = scanAll({ cwd, agentFilter: fromAgent });
    const targetServers = filterByOnly(scan.servers, flags.only);
    const converted = convertServers(targetServers, {
      target: toAgent,
      includeDisabled: Boolean(flags['include-disabled']),
      includeHostBound: Boolean(flags['include-host-bound']),
      keepLocalEnv: Boolean(flags['keep-local-env']),
    });

    if (flags.out && !flags['dry-run']) {
      const { absPath, backupPath } = writeWithBackup(flags.out, converted.outputText);
      const summary = {
        writtenTo: absPath,
        backupPath,
        target: converted.target,
        convertedCount: converted.convertedCount,
        skipped: converted.skipped,
        placeholderVars: converted.placeholderVars,
      };
      console.log(flags.json ? JSON.stringify(summary, null, 2) : `Wrote ${converted.convertedCount} server(s) to ${absPath}${backupPath ? ` (backup: ${backupPath})` : ''}`);
      return;
    }

    if (flags.json) {
      console.log(JSON.stringify({
        target: converted.target,
        convertedCount: converted.convertedCount,
        skipped: converted.skipped,
        placeholderVars: converted.placeholderVars,
        mcpServers: converted.mcpServers,
      }, null, 2));
    } else {
      console.log(converted.outputText);
      if (converted.skipped.length > 0) {
        console.error(`Skipped (${converted.skipped.length}): ${converted.skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}`);
      }
    }
    return;
  }

  console.error(`Unknown command: ${command}\nRun "mcp-doctor --help" for usage.`);
  process.exitCode = 2;
}

main().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exitCode = 1;
});
