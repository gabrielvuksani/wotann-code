# MCP (Model Context Protocol)

WOTANN speaks MCP in **both directions**:

1. **As a client** — connect external MCP servers (filesystem,
   chrome-devtools, your own) and expose their tools to the agent.
2. **As a server** — run WOTANN itself as a stdio MCP server so another
   tool (Cursor, Claude Code, Zed, …) can call WOTANN's memory, skills,
   and orchestration as first-class tools in _its_ agent loop.

This document describes what is actually implemented in `src/mcp/`. It
is not aspirational.

Protocol: WOTANN's server implements MCP **`2025-11-25`** and negotiates
down to `2025-06-18` / `2024-11-05` from the client's
`params.protocolVersion`. Unsupported versions fall back to the latest
supported version with a logged warning rather than a silent mismatch.

---

## 1. Using external MCP servers (WOTANN as client)

### Add a server

```bash
wotann mcp add filesystem \
  --command npx \
  --args -y @modelcontextprotocol/server-filesystem . \
  --transport stdio \           # stdio (default) | http
  --force                       # overwrite a same-named server
```

This registers the server in `~/.wotann/wotann.yaml`. `--command` is
required. Before the entry is written, an **OSV.dev malware/CVE
pre-flight** runs against the package; confirmed malware blocks by
default, and `--strict-malware-check` additionally blocks on
high/critical CVEs. `--skip-malware-check` opts out (not recommended).

```bash
wotann mcp list                 # list configured servers
wotann mcp remove <name>        # remove from ~/.wotann/wotann.yaml
```

### Import from other tools

If you already configured MCP servers in another MCP-aware tool,
import them instead of re-authoring:

```bash
wotann mcp import --from-claude     # ~/.claude/settings.json (mcpServers)
wotann mcp import --from-cursor     # ~/.cursor/mcp.json
wotann mcp import --from-windsurf   # ~/.windsurf/mcp.json
wotann mcp import --from-codex      # ~/.codex/mcp.json
wotann mcp import --from-vscode     # VSCode settings.json (stable + Insiders, mac/linux/win)
wotann mcp import --from-cursor --dry-run    # preview without writing
```

Imports merge into `~/.wotann/mcp.json` and run the same malware
pre-flight as `mcp add` (with `--skip-malware-check` /
`--strict-malware-check`).

### Discover & health-check

```bash
# Non-destructively scan known tool config paths and list servers
# you *could* import (Claude Desktop, Cursor, Windsurf, Codex, …).
wotann mcp discover

# Probe configured servers (initialize → tools/list) and report
# status, latency, tool count, and any error per server.
wotann mcp health
```

`wotann mcp discover` (`src/mcp/discovery.ts`) probes each known source
equally — no vendor bias — and reports unreadable/unparseable paths
with an explicit `error` rather than dropping them silently.
`wotann mcp health` (`src/mcp/health-probe.ts`) is also what powers the
live MCP status badge in Desktop/iOS settings.

### Export

```bash
wotann mcp export                 # ACP-compatible JSON to stdout
wotann mcp export --out mcp.json  # …or to a file
```

### Tiered tool loading (token budget)

Every external MCP tool the agent sees costs context tokens (name +
description + JSON-schema). `src/mcp/tool-loader.ts` supports **tiered
loading** via `WOTANN_MCP_TIER`:

| Tier             | Tools                    | When                    |
| ---------------- | ------------------------ | ----------------------- |
| `core` (default) | ~7 — the daily workflow  | always safe             |
| `standard`       | ~14 — common ops         | most sessions           |
| `all`            | the full catalogue (42+) | when nothing less works |

```bash
WOTANN_MCP_TIER=standard wotann run "…"
```

Tier inheritance is explicit: a `core` tool is in `core`, `standard`,
and `all`; a `standard` tool is in `standard` and `all`. When no tier
is set, the full adapter catalogue is exposed (legacy behaviour).

---

## 2. Running WOTANN as an MCP server (WOTANN as server)

```bash
wotann mcp serve
```

This boots a `WotannMcpServer` bound to **stdio** and exposes WOTANN's
runtime as MCP tools so MCP-aware hosts (Claude Code, Cursor, Cline,
Zed, etc.) can call into the same memory, skills, and orchestration
WOTANN uses standalone.

The server binds to the current directory by default. Hosts that launch
MCP servers outside the project can pass `--workspace <dir>` or set
`WOTANN_PROJECT_DIR`; WOTANN also honors `CLAUDE_PROJECT_DIR` for
compatibility with host-managed MCP launches. Additional plugin skill
roots can be surfaced through `WOTANN_PLUGIN_ROOT` or
`CLAUDE_PLUGIN_ROOT`.

The server implements:

- `initialize` (with protocol-version negotiation)
- `tools/list`, `tools/call`
- `prompts/list`, `prompts/get` — **only when a `SkillRegistry` is
  wired** (the `prompts` capability is not advertised otherwise; the
  defensive fallback still returns `[]` so misbehaving clients don't
  crash). See [`SKILLS.md`](SKILLS.md) and
  `src/mcp/skills-as-prompts.ts`.
- `resources/list`, `resources/read` — WOTANN's MCP Apps UI resources
  under stable `ui://wotann/*` URIs (`src/mcp/ui-resources.ts`).
- `elicitation/create` — server→client structured-input requests
  (`src/mcp/elicitation.ts`); over the CLI it opens the controlling
  TTY (`/dev/tty`) for input and honestly declines when there is no
  TTY (CI, daemon) rather than silently accepting.
- `shutdown`

The `wotann mcp serve` adapter wires real WOTANN collaborators where
they are exposed: unified-knowledge memory search, skills/prompts, the
Memory tool shim, session end, and workspace git status. Tools whose
runtime dependency isn't yet exposed return an **honest "unavailable"
envelope**, never a fabricated success.

Security model: the server trusts the calling MCP client (it runs in
the user's own process) — there is no auth on this surface. Tool
execution permissions are the host's responsibility.

### Host config

Most MCP hosts accept a JSON server map shaped like this:

```json
{
  "mcpServers": {
    "wotann": {
      "command": "wotann",
      "args": ["mcp", "serve"],
      "env": {
        "WOTANN_PROJECT_DIR": "/absolute/path/to/project"
      }
    }
  }
}
```

When WOTANN is installed through npm, the `command` can stay `wotann`.
For source checkouts, use `npx tsx /path/to/wotann/src/index.ts` as the
command and `["mcp", "serve", "--workspace", "/absolute/path/to/project"]`
as the args.

### Embedding the server programmatically

```ts
import { WotannMcpServer } from "wotann/mcp/mcp-server.js";
import { createWotannMcpAdapter } from "wotann/mcp/servers/wotann-tools.js";

const adapter = createWotannMcpAdapter({
  searchMemory: async (q) => /* … */ [],
  // Inject the deps you have; unwired ones return an honest
  // "unavailable" envelope.
});

const server = new WotannMcpServer({
  info: { name: "wotann", version: "0.5.73" },
  adapter,
  // optional: skillRegistry (enables prompts/*), tier, env,
  // onMcpToolCall hook, custom stdin/stdout/stderr.
});
```

The exposed tool surface (`src/mcp/servers/wotann-tools.ts`) is
namespaced `mcp__wotann__*` and includes `memory_search`, `memory`,
`skill_load`, `shadow_git_status`, `session_end`, `approval_request`,
`council_vote`, `arena_run`, `exploit_lane`, `workshop_dispatch`, and
`fleet_view`.

---

## 3. Authoring a new MCP server (scaffolder)

`src/mcp/mcp-scaffolder.ts` generates a complete, typed MCP server
project from a declarative `ToolScaffoldRequest`:

```bash
# Print a sample request to stdout
wotann ow mcp-scaffold example

# Generate the server from a request JSON
wotann ow mcp-scaffold from-json request.json --out ./weather-mcp
wotann ow mcp-scaffold from-json request.json --dry-run
```

A request looks like:

```jsonc
{
  "name": "weather-mcp",
  "description": "MCP server for weather lookups",
  "transport": "stdio",
  "tools": [
    {
      "name": "get_current_weather",
      "description": "Get the current weather for a city",
      "inputSchema": {
        "city": { "type": "string", "required": true, "description": "City name" },
      },
    },
  ],
}
```

The request is validated (`validateScaffoldRequest`) before anything is
written. A successful scaffold emits **5 files**, all immutable
(frozen) outputs — the generator never mutates the request:

```
src/server.ts          # the MCP server with your tools registered
package.json            # deps + bin
tsconfig.json
README.md
test/server.test.ts     # a smoke test
```

You then implement each tool's handler in `src/server.ts`, build, and
register it back into WOTANN with `wotann mcp add` (or import it from
wherever you run it).

---

## Where MCP config lives

| File                    | Purpose                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `~/.wotann/wotann.yaml` | servers added via `wotann mcp add` (under an `mcpServers` block)                              |
| `~/.wotann/mcp.json`    | merged registry written by `wotann mcp import`; consumed by the daemon, ACP handlers, and TUI |

Imported sources are read from each tool's native location
(`~/.claude/settings.json`, `~/.cursor/mcp.json`,
`~/.windsurf/mcp.json`, `~/.codex/mcp.json`, VSCode `settings.json`,
Claude Desktop's `claude_desktop_config.json`) — WOTANN never rewrites
those source files.
