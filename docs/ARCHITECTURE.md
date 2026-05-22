# WOTANN Architecture

This document describes the architecture that exists in the current tree.
It is intentionally source-linked and implementation-backed: when behavior
is not wired, it is not shown as a live path.

## Verified source map

| Area | Primary files |
|---|---|
| Runtime composition | `src/core/runtime.ts`, `src/core/agent-bridge.ts`, `src/providers/registry.ts` |
| Caller-agnostic agent loop | `src/core/runtime-agent-loop.ts`, `src/cli/runtime-query.ts`, `src/core/agent-tool-context.ts` |
| Runtime tool dispatch | `src/core/runtime-tool-dispatch.ts`, `src/tools/agent-tools.ts`, `src/mcp/runtime-tools.ts` |
| Middleware | `src/middleware/pipeline.ts` |
| Hooks | `src/hooks/engine.ts`, `src/core/types.ts`, `src/core/agent-tool-context.ts` |
| Memory | `src/memory/store.ts`, `src/memory/backend-registry.ts`, `src/memory/retrieval-registry.ts` |
| Intelligence | `src/intelligence/code-graph.ts`, `src/intelligence/rd-agent.ts`, `src/intelligence/auto-verify.ts`, `src/intelligence/guardian.ts` |
| Daemon/RPC | `src/daemon/kairos.ts`, `src/daemon/kairos-rpc.ts`, `src/daemon/rpc-handlers/*` |
| MCP server/client | `src/mcp/mcp-server.ts`, `src/mcp/servers/wotann-tools.ts`, `src/mcp/client.ts` |
| Desktop companion | `src/desktop/companion-server.ts`, `desktop-app/src/hooks/useEngine.ts`, `desktop-app/src/store/index.ts` |
| Mobile bridge | `src/mobile/secure-auth.ts`, `ios/WOTANN/Networking/RPCClient.swift`, `android/app/src/main/kotlin/com/wotann/android/data/network/RpcClient.kt` |
| Voice | `src/voice/*`, `ios/WOTANN/Services/DuplexVoiceSession.swift`, `android/app/src/main/kotlin/com/wotann/android/services/VoiceService.kt` |
| Channels | `src/channels/*` |

## Top-level topology

```mermaid
flowchart TB
  subgraph Surfaces
    CLI[CLI]
    TUI[Ink TUI / AppV3]
    Desktop[Tauri Desktop]
    IOS[iOS / Watch / Share]
    Android[Android]
    Channels[Messaging channels]
    MCPHost[MCP host: Cursor / Claude Code / Cline / Zed]
  end

  CLI --> RuntimeQuery[runRuntimeQuery]
  TUI --> RuntimeQuery
  Desktop --> Companion[Desktop companion server]
  IOS --> MobileRpc[Mobile RPC client]
  Android --> MobileRpc
  Channels --> ChannelGateway[Channel gateway]
  MCPHost --> WotannMcpServer[wotann mcp serve]

  Companion --> KairosRpc[KAIROS RPC]
  MobileRpc --> KairosRpc
  ChannelGateway --> Runtime[WotannRuntime]
  RuntimeQuery --> AgentLoop[runAgent]
  WotannMcpServer --> McpTools[WOTANN MCP tools adapter]
  McpTools --> Runtime
  KairosRpc --> Runtime
  AgentLoop --> Runtime

  Runtime --> Middleware[41-layer middleware pipeline]
  Runtime --> Hooks[Hook engine: 31 events]
  Runtime --> Memory[Memory stores and retrieval]
  Runtime --> Tools[Runtime + agent tools]
  Runtime --> Providers[Provider infrastructure: 25 defaults + runtime manifests]
  Tools --> Runtime
  Providers --> Bridge[AgentBridge]
  Bridge --> Models[Provider adapters / model APIs / local models]
```

The important boundary is that the model only receives a normalized
conversation, tool schemas, and returned tool results. Tool execution,
memory retrieval, provider failover, sandbox policy, hooks, and UI/IPC
behavior remain harness responsibilities.

## Chat send flow

```mermaid
sequenceDiagram
  autonumber
  participant User
  participant Surface as CLI/TUI/Desktop/Mobile
  participant Entry as runRuntimeQuery or KAIROS RPC chat.send
  participant AgentLoop as runAgent
  participant Runtime as WotannRuntime.query
  participant Middleware as MiddlewarePipeline
  participant Bridge as AgentBridge
  participant Provider as Provider adapter

  User->>Surface: prompt + options
  Surface->>Entry: normalized WotannQueryOptions
  Entry->>AgentLoop: prompt, context, tools, query callback
  loop until done or iteration cap
    AgentLoop->>Runtime: query(turnOptions)
    Runtime->>Middleware: before hooks
    Runtime->>Bridge: provider-normalized query
    Bridge->>Provider: stream request
    Provider-->>Bridge: text / tool_use / errors
    Bridge-->>Runtime: StreamChunk
    Runtime->>Middleware: after hooks
    Runtime-->>AgentLoop: StreamChunk
    AgentLoop-->>Entry: text or control event
  end
  Entry-->>Surface: streamed text, errors, usage, provider/model
```

Notes:

- CLI/headless callers use `src/cli/runtime-query.ts`, which calls
  `runAgent` instead of dropping to a one-shot `runtime.query`.
- Daemon and companion RPC paths also route chat through the runtime
  rather than maintaining a second agent loop.
- `RuntimeQueryResult` records output, errors, token/cost delta, and
  provider/model for the single call.

## Tool execution flow

```mermaid
sequenceDiagram
  autonumber
  participant Model
  participant Runtime as WotannRuntime
  participant AgentLoop as runAgent
  participant Ctx as buildAgentToolContext
  participant Tools as executeAgentTool / dispatchRuntimeTool
  participant MCP as External MCP tools
  participant Middleware as Tool guards + audit

  Model-->>Runtime: tool_use chunk
  Runtime-->>AgentLoop: StreamChunk with tool request
  AgentLoop->>Ctx: build execution context from runtime + cwd + permission mode
  AgentLoop->>Tools: execute tool(name, input)
  Tools->>Middleware: sandbox / flow / pair / audit checks
  alt built-in runtime or agent tool
    Tools-->>AgentLoop: tool_result event
  else enabled external MCP tool
    Tools->>MCP: callMcpRuntimeTool
    MCP-->>Tools: MCP result envelope
    Tools-->>AgentLoop: tool_result event
  end
  AgentLoop->>Runtime: next turn includes tool_result
  Runtime->>Model: normalized tool result message
```

The split is deliberate: `runtime-tools.ts` defines a broad tool
catalogue, while `runtime-tool-dispatch.ts` owns the dispatchers that are
byte-compatible with the inline runtime path. The runtime only advertises
tools that have execution wiring.

## Voice flow

```mermaid
sequenceDiagram
  autonumber
  participant User
  participant Surface as iOS/Android/Desktop voice UI
  participant Voice as Voice session/service
  participant STT as STT adapter
  participant Runtime as WotannRuntime
  participant Provider as Provider/model
  participant TTS as TTS adapter

  User->>Surface: push-to-talk / audio stream
  Surface->>Voice: start duplex voice session
  Voice->>STT: transcribe audio
  STT-->>Voice: transcript
  Voice->>Runtime: prompt transcript + context
  Runtime->>Provider: streamed model turn
  Provider-->>Runtime: response stream
  Runtime-->>Voice: text chunks
  Voice->>TTS: synthesize response
  TTS-->>Surface: playable audio / partial playback
```

Voice is a surface adapter around the same runtime path. The speech
layers convert audio to prompt text and response text back to audio; they
do not own separate memory, provider, or tool logic.

## Companion relay and mobile pairing flow

```mermaid
sequenceDiagram
  autonumber
  participant Device as iOS/Android/Desktop companion
  participant Pairing as Secure pairing / ECDH + HKDF
  participant Relay as Companion server / KAIROS RPC
  participant Runtime as WotannRuntime
  participant Providers as Provider infrastructure

  Device->>Pairing: pairing request / PIN / local endpoint
  Pairing-->>Device: session token + encrypted framing keys
  Device->>Relay: authenticated RPC request
  Relay->>Runtime: chat, provider, memory, or status operation
  Runtime->>Providers: query / status / model list
  Providers-->>Runtime: provider result
  Runtime-->>Relay: RPC response or stream
  Relay-->>Device: encrypted response
```

Current pairing is local/companion-oriented. README and install docs
describe Tailscale/Cloudflare Tunnel style remote access as configured
endpoints, not a hidden Supabase relay.

## MCP server flow

```mermaid
sequenceDiagram
  autonumber
  participant Host as MCP host
  participant Server as WotannMcpServer
  participant Adapter as createWotannMcpAdapter
  participant Runtime as WotannRuntime collaborators
  participant Skills as SkillRegistry
  participant Memory as Memory/search

  Host->>Server: initialize(protocolVersion)
  Server-->>Host: negotiated capabilities
  Host->>Server: tools/list or prompts/list
  Server->>Adapter: resolve available WOTANN tools
  Adapter-->>Server: tool metadata
  Server-->>Host: MCP response
  Host->>Server: tools/call
  Server->>Adapter: call mcp__wotann__*
  alt dependency wired
    Adapter->>Runtime: memory/search/session/orchestration operation
    Runtime-->>Adapter: result
  else dependency unavailable
    Adapter-->>Server: honest unavailable envelope
  end
  Server-->>Host: tools/call response
```

`wotann mcp serve` is stdio-first. It advertises prompts only when a
`SkillRegistry` is wired and exposes UI resources through the MCP Apps
resource path.

## Memory write flow

```mermaid
sequenceDiagram
  autonumber
  participant Caller as Runtime/tool/session caller
  participant Memory as MemoryStore.insert
  participant Context as Context generator
  participant Time as deriveIngestTimestamps
  participant SQLite as SQLite + FTS5
  participant Vector as Optional vector backend
  participant Search as Retrieval registry

  Caller->>Memory: MemoryEntry without createdAt/updatedAt
  Memory->>Time: derive document/event timestamps
  alt contextual generator installed
    Memory->>Context: generate short retrieval context
    Context-->>Memory: cleaned bounded context
  else no generator
    Memory-->>Memory: keep raw value
  end
  Memory->>SQLite: insert memory_entries row
  opt embedding provided by caller
    Caller->>Vector: upsert embedding / chunk vector
  end
  Search->>SQLite: FTS5 / temporal / metadata / summary retrieval
  Search->>Vector: optional dense retrieval
```

`MemoryStore.insert` is synchronous and writes the canonical row. Dense
vector population is caller-owned so memory can run without native vector
extensions and still provide FTS5 retrieval.

## Hook lifecycle flow

```mermaid
sequenceDiagram
  autonumber
  participant Producer as Runtime/tool/UI producer
  participant Engine as HookEngine
  participant Handler as Registered hook handler
  participant Resolver as Optional defer resolver
  participant Recorder as Optional hook recorder
  participant Caller as Calling path

  Producer->>Engine: fire(event payload)
  Engine->>Engine: filter profile, pause state, enablement, predicate
  loop priority order
    Engine->>Handler: handler(payload)
    Handler-->>Engine: allow / warn / modify / block / defer
    alt block
      Engine->>Recorder: record block metadata
      Engine-->>Caller: blocking HookResult
    else defer with resolver
      Engine->>Resolver: resolve decision
      Resolver-->>Engine: final HookResult
    else modify
      Engine->>Engine: thread modified content to later hooks
    else warn
      Engine->>Engine: aggregate warning
    end
  end
  Engine->>Recorder: record fire metadata
  Engine-->>Caller: allow, modify, warn, or block
```

The async path runs hooks with timeouts and can resolve `defer` decisions.
The sync path is deliberately narrower: async handlers and async
predicates are surfaced as warnings instead of being silently treated as
success.

## Runtime module map

```mermaid
flowchart LR
  Query[WotannRuntime.query] --> Middleware[MiddlewarePipeline]
  Query --> Bridge[AgentBridge]
  Query --> Memory[Memory context]
  Query --> Hooks[HookEngine]
  Query --> ProviderInfra[Provider infrastructure]
  ProviderInfra --> ProviderRegistry[Provider registry]
  ProviderInfra --> RuntimeProviders[Runtime provider manifests]
  Bridge --> ProviderAdapters[Provider adapters]
  AgentLoop[runAgent] --> Query
  AgentLoop --> ToolContext[buildAgentToolContext]
  ToolContext --> ToolDispatch[executeAgentTool / dispatchRuntimeTool]
  ToolDispatch --> BuiltIns[Built-in agent/runtime tools]
  ToolDispatch --> MCP[MCP runtime tools]
  BuiltIns --> Query
  MCP --> Query
```

The runtime is the composition root. Surface-specific code should stop at
normalizing input and presenting output; provider, memory, hooks,
middleware, and tool execution stay in the runtime layer.

## Intelligence module map

```mermaid
flowchart TB
  Intelligence[src/intelligence] --> CodeGraph[Code graph and outlines]
  Intelligence --> Search[Grounded search and smart file search]
  Intelligence --> Verification[Auto-verify, verifier scoring, guardian]
  Intelligence --> Evolution[RD-Agent, harness evolver, micro-evals]
  Intelligence --> Context[Predictive context, exemplars, prompts]
  Intelligence --> Analysis[Trace, blast radius, flow tracking]

  CodeGraph --> Runtime[Runtime/tool callers]
  Search --> Runtime
  Verification --> Runtime
  Evolution --> CLI[CLI commands]
  Context --> AgentLoop[Agent loop context]
  Analysis --> Audit[Audit/review surfaces]
```

Intelligence modules are mostly pure services called by runtime, CLI, or
review/evolution commands. They do not replace the runtime loop; they
enrich context, verification, planning, search, and evolution decisions.

## Memory module map

```mermaid
flowchart TB
  MemoryStore[MemoryStore: SQLite + FTS5] --> Entries[memory_entries]
  MemoryStore --> KG[knowledge_nodes / knowledge_edges]
  MemoryStore --> Provenance[provenance / temporal fields]
  MemoryStore --> Retrieval[RetrievalRegistry]
  MemoryStore --> BackendRegistry[Memory backend registry]

  BackendRegistry --> SqliteVec[sqlite-vec backend]
  BackendRegistry --> EpisodicFiles[episodic-files backend]
  BackendRegistry --> KgStore[KG-store backend]

  Retrieval --> FTS[FTS5 search]
  Retrieval --> Hybrid[Hybrid retrieval]
  Retrieval --> Rerank[Cross-encoder rerank]
  Retrieval --> Extended[Temporal / metadata / summary modes]

  Contextual[Contextual chunk generator] --> MemoryStore
  RAPTOR[RAPTOR summaries] --> Retrieval
  AstChunks[AST/code chunks] --> BackendRegistry
```

Memory remains local-first. Optional vector and retrieval upgrades attach
behind explicit registries so callers can use the same `MemoryStore`
contract with or without native dense-vector support.

## Data and trust boundaries

| Boundary | Trust rule |
|---|---|
| Surface -> daemon/RPC | Authenticated local session or paired-device token; mobile framing uses the secure-auth path. |
| Runtime -> provider | Provider adapters receive normalized requests; provider-specific auth stays in provider infrastructure. |
| Model -> tool execution | Tool calls pass through runtime/agent-tool dispatch, middleware gates, and sandbox/audit layers. |
| External MCP -> runtime | External MCP tools are enabled/configured explicitly and called through the MCP runtime tool adapter. |
| Memory writes | Memory is local-first; redaction and audit/encryption layers protect sensitive payloads before persistence. |
| Remote access | Remote companion access is explicit endpoint configuration, not automatic cloud relay discovery. |

## Counted invariants

These counts are verified from current source and should be regenerated
when the related systems change:

- `Object.keys(PROVIDER_DEFAULTS).length` = 25 provider defaults.
- `new MiddlewarePipeline().layers.length` = 41 middleware layers.
- Hook taxonomy is 31 events: 28 producer-wired and 3 advisory.
- `src/memory/` currently has 80 top-level TypeScript modules.
- `src/intelligence/` currently has 85 top-level TypeScript modules.
- `src/orchestration/` currently has 79 top-level TypeScript modules.
