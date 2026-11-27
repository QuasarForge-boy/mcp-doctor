# mcp-doctor

[简体中文](README.zh-CN.md) · [![CI](https://github.com/QuasarForge-boy/mcp-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/QuasarForge-boy/mcp-doctor/actions/workflows/ci.yml) · ![Node.js ≥20](https://img.shields.io/badge/Node.js-%E2%89%A520-339933) · [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Find, check, and move MCP server configurations across coding agents.** One zero-dependency Node.js CLI discovers local config files, spots duplicate names and portability problems, verifies commands and URLs, optionally performs a real MCP handshake, and converts servers to another agent's format.

## Start in seconds

Requires Node.js 20 or newer. From a checkout:

```sh
node ./bin/mcp-doctor.js scan
node ./bin/mcp-doctor.js check --probe
node ./bin/mcp-doctor.js convert --from codex --to cursor --dry-run
```

After installing the package, use `mcp-doctor` in place of `node ./bin/mcp-doctor.js`.

## What it covers

| Agent | Config discovered | Convert target |
| --- | --- | --- |
| Antigravity | Global `~/.gemini/config/mcp_config.json` and plugin configs | Yes |
| Codex | Global `~/.codex/config.toml` | Yes |
| Claude Code | Global `~/.claude.json` and project `.mcp.json` | Yes |
| Cursor | Global `~/.cursor/mcp.json` and project `.cursor/mcp.json` | Yes |
| Gemini CLI | Global `~/.gemini/settings.json` | No |

Project paths are resolved from the current directory or `--cwd`. Scanning reports duplicate server names, legacy SSE endpoints, host-bound services, and malformed config files without stopping the entire scan.

## Example output

```text
$ mcp-doctor scan
mcp-doctor scan  (2026-11-27T08:00:00.000Z)
Found 2 MCP server(s) across 2 config file(s).

codex (global) -> /Users/dev/.codex/config.toml
  - filesystem [stdio] node /Users/dev/mcp/filesystem.js
cursor (project) -> /Users/dev/work/.cursor/mcp.json
  - docs [http] https://example.com/mcp?access_token=REDACTED
```

```text
$ mcp-doctor check
Summary: 1 ok · 1 warn · 0 fail · 0 skip
```

`check` performs static validation by default. Add `--probe` to send MCP `initialize` and `tools/list` to stdio servers, or an HTTP `initialize` request to remote servers. A live probe can launch configured commands and contact configured URLs.

## Commands and flags

| Command | Purpose |
| --- | --- |
| `scan [--json]` | Discover and summarize MCP configs. |
| `check [--probe] [--json\|--md]` | Validate servers; return exit code 1 when any check fails. |
| `convert --from AGENT --to AGENT [--dry-run]` | Preview or write another agent's config. |

| Flag | Effect |
| --- | --- |
| `--agent NAME` | Scan one source agent. |
| `--only NAME[,NAME]` | Select server names or IDs. |
| `--cwd DIR` | Set project discovery directory. |
| `--timeout MS`, `--concurrency N` | Control live probe time and parallelism (defaults: 15000 ms, 3). |
| `--from AGENT`, `--to AGENT` | Set conversion source and target; target defaults to Antigravity. |
| `--out FILE` | Write conversion output; preserve an existing file as `.bak.<timestamp>`. |
| `--dry-run` | Print converted config without writing. |
| `--include-disabled`, `--include-host-bound` | Include servers skipped by default during conversion. |
| `--keep-local-env` | Keep literal local env and header values in converted output. |
| `--json`, `--md` | JSON output; Markdown reports for `check`. |
| `-h`, `--help`, `-v`, `--version` | Help and version. |

Example migration:

```sh
mcp-doctor convert --from claude-code --to codex --dry-run
mcp-doctor convert --from claude-code --to codex --out ./config.toml
```

## Secrets and portability

Scan JSON redacts values under sensitive env and header keys, plus URL credentials and sensitive query parameters. Raw values are kept only in memory for probing and explicit local conversion. Conversion replaces sensitive env and header values with `${VAR}` placeholders by default; `--keep-local-env` opts into literal values. Review output before sharing it: arbitrary text in commands, arguments, nonsensitive keys, and URL paths is not treated as a secret. Host-bound internal services and disabled servers are excluded from conversion unless requested.

## How it works

`src/scanner.js` discovers and normalizes configs; `src/parsers/toml.js` handles Codex TOML; `src/prober.js` checks executables and performs live handshakes; `src/converter.js` writes JSON or TOML and backups; `src/reporter.js` formats terminal and Markdown reports. `bin/mcp-doctor.js` connects the CLI. Run `npm test` for the zero-dependency test suite.

MIT licensed. See [LICENSE](LICENSE).
