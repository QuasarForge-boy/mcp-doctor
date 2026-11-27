# mcp-doctor

[English](README.md) · [![CI](https://github.com/QuasarForge-boy/mcp-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/QuasarForge-boy/mcp-doctor/actions/workflows/ci.yml) · ![Node.js ≥20](https://img.shields.io/badge/Node.js-%E2%89%A520-339933) · [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**一条命令，查找、诊断并迁移各类编码助手的 MCP 服务配置。** 这个零依赖 Node.js CLI 会发现本地配置、提示重名和可移植性问题、检查命令与 URL，并可实际发起 MCP 握手，再把配置转换成另一种格式。

## 快速开始

需要 Node.js 20 或更高版本。在仓库目录运行：

```sh
node ./bin/mcp-doctor.js scan
node ./bin/mcp-doctor.js check --probe
node ./bin/mcp-doctor.js convert --from codex --to cursor --dry-run
```

安装为命令行工具后，可将 `node ./bin/mcp-doctor.js` 换成 `mcp-doctor`。

## 支持范围

| 工具 | 自动发现的位置 | 转换目标 |
| --- | --- | --- |
| Antigravity | 全局 `~/.gemini/config/mcp_config.json` 和插件配置 | 支持 |
| Codex | 全局 `~/.codex/config.toml` | 支持 |
| Claude Code | 全局 `~/.claude.json`、项目 `.mcp.json` | 支持 |
| Cursor | 全局 `~/.cursor/mcp.json`、项目 `.cursor/mcp.json` | 支持 |
| Gemini CLI | 全局 `~/.gemini/settings.json` | 暂不支持 |

项目配置从当前目录或 `--cwd` 指定的目录查找。扫描会报告重名服务、旧版 SSE 地址、绑定宿主程序的服务和解析失败的文件；单个文件出错不会中断整个扫描。

## 输出示例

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

`check` 默认只做静态检查。加上 `--probe` 后，stdio 服务会收到 MCP `initialize` 和 `tools/list` 请求，HTTP 服务会收到 `initialize` 请求。实时探测会启动配置中的命令或访问配置中的 URL。

## 命令和参数

| 命令 | 作用 |
| --- | --- |
| `scan [--json]` | 发现并汇总 MCP 配置。 |
| `check [--probe] [--json\|--md]` | 检查服务；有失败项时退出码为 1。 |
| `convert --from AGENT --to AGENT [--dry-run]` | 预览或写出目标工具的配置。 |

| 参数 | 作用 |
| --- | --- |
| `--agent NAME` | 只扫描指定来源。 |
| `--only NAME[,NAME]` | 按服务名或 ID 筛选。 |
| `--cwd DIR` | 指定项目配置的查找目录。 |
| `--timeout MS`、`--concurrency N` | 设置探测超时和并发数；默认 15000 毫秒、3 路。 |
| `--from AGENT`、`--to AGENT` | 指定转换来源和目标；目标默认为 Antigravity。 |
| `--out FILE` | 写入文件；若已存在，先生成 `.bak.<时间戳>` 备份。 |
| `--dry-run` | 只打印转换结果，不写文件。 |
| `--include-disabled`、`--include-host-bound` | 转换时包含默认跳过的服务。 |
| `--keep-local-env` | 在转换结果中保留本地环境变量和请求头的原值。 |
| `--json`、`--md` | 输出 JSON；`check` 可输出 Markdown 报告。 |
| `-h`、`--help`、`-v`、`--version` | 显示帮助和版本。 |

迁移示例：

```sh
mcp-doctor convert --from claude-code --to codex --dry-run
mcp-doctor convert --from claude-code --to codex --out ./config.toml
```

## 密钥与可移植性

扫描的 JSON 输出会遮盖敏感环境变量、请求头字段，以及 URL 中的凭据和敏感查询参数。原值仅在内存中供探测和本地转换使用。转换时，敏感环境变量和请求头默认变为 `${VAR}` 占位符；`--keep-local-env` 才会保留字面值。分享输出前仍应检查：命令、参数、非敏感字段和 URL 路径中的任意文本不会被识别为密钥。转换默认排除已禁用和绑定宿主程序的服务。

## 实现概览

`src/scanner.js` 负责发现和规范化配置；`src/parsers/toml.js` 处理 Codex TOML；`src/prober.js` 检查可执行文件并发起握手；`src/converter.js` 输出 JSON 或 TOML 并创建备份；`src/reporter.js` 生成终端与 Markdown 报告；`bin/mcp-doctor.js` 提供命令行入口。运行 `npm test` 可执行零依赖测试。

采用 MIT 许可证，详见 [LICENSE](LICENSE)。
