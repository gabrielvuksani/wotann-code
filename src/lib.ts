/**
 * WOTANN module exports — public API for programmatic access.
 *
 * Import from "wotann" or "wotann/lib" instead of deep paths.
 */

// ── Core ─────────────────────────────────────────────────
export { type WotannMode, type ModeConfig, ModeCycler } from "./core/mode-cycling.js";
export { type ContextActivationMode, type ModelContextConfig } from "./context/limits.js";
export {
  getModelContextConfig,
  isExtendedContextEnabled,
  getMaxAvailableContext,
} from "./context/limits.js";
export {
  ConversationBranchManager,
  type ConversationBranch,
  type ConversationTurn,
} from "./core/conversation-branching.js";

// ── Context ──────────────────────────────────────────────
export {
  ContextSourceInspector,
  estimateTokens,
  type ContextSection,
  type ContextInspectorSnapshot,
} from "./context/inspector.js";

// ── Providers ────────────────────────────────────────────
export {
  CapabilityFingerprinter,
  type CapabilityId,
  type ProviderFingerprint,
} from "./providers/capability-fingerprint.js";
export { getProviderHeaders, buildProviderUrl } from "./providers/header-injection.js";
export {
  AccountPool,
  type AccountCredential,
  type AccountHealth,
} from "./providers/account-pool.js";
export {
  CredentialPool,
  CredentialPoolExhausted,
  type CredentialPoolConfig,
  type RotationStrategy,
  type ExhaustionReason,
  type MarkExhaustedOptions,
} from "./providers/credential-pool.js";
export {
  buildFallbackChain,
  resolveNextProvider,
  describeFallbackChain,
  type FallbackEntry,
} from "./providers/fallback-chain.js";
export {
  transitionProviderFailure,
  transitionProviderSuccess,
  restoreLaneConcurrency,
  resolveStateAwareFailover,
  exportFailoverOtlpEvent,
  type LaneState,
  type ProviderLaneSnapshot,
  type FailoverDecision,
  type FailoverEvent,
} from "./providers/state-aware-failover.js";
export {
  classifySmartRoutingLane,
  resolveSmartRoute,
  type SmartRoutingInput,
  type SmartRoutingLane,
  type SmartRoutingResult,
} from "./providers/smart-routing.js";
export {
  anthropicToOpenAI,
  openAIToAnthropic,
  toAgentMessages,
} from "./providers/format-translator.js";
export { ThinkingPreserver, type ThinkingBlock } from "./providers/thinking-preserver.js";
export {
  CapabilityEqualizer,
  type ModelCapabilityProfile,
  type CapabilityGap,
  type CapabilityName,
} from "./providers/capability-equalizer.js";
export {
  getThinkingMethod,
  buildThinkingParams,
  extractThinking,
  type ThinkingConfig,
  type ThinkingResult,
  type ThinkingMethod,
} from "./providers/extended-thinking.js";

// ── Memory ───────────────────────────────────────────────
export {
  MemoryStore,
  type MemoryEntry,
  type MemorySearchResult,
  type VectorSearchResult,
  type ContradictionResult,
  type MemoryProvenance,
  type MemorySourceType,
} from "./memory/store.js";
export {
  LocalEmbeddingModel,
  createLocalEmbeddingModel,
  createLocalEmbedder,
  createLocalEmbeddingMetadata,
  resolveLocalEmbeddingOptions,
  clearLocalEmbeddingPipelineCache,
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  DEFAULT_LOCAL_EMBEDDING_CACHE_DIR,
  DEFAULT_LOCAL_EMBEDDING_DEVICE,
  type LocalEmbeddingMetadata,
  type LocalEmbeddingOptions,
  type LocalEmbeddingProgress,
  type LocalEmbeddingWarmupResult,
} from "./memory/local-embedding.js";
export {
  chunkClaudeContextAst,
  indexClaudeContextAst,
  type ClaudeContextAstChunk,
  type ClaudeContextAstChunkKind,
  type ClaudeContextAstDiagnostic,
  type ClaudeContextAstMode,
  type ClaudeContextAstOptions,
  type ClaudeContextAstResult,
  type ClaudeContextAstStats,
  type ClaudeContextAstVectorStore,
} from "./memory/claude-context-ast.js";
export {
  MemoryBackendRegistry,
  defaultMemoryBackendRegistry,
  registerMemoryBackend,
  listMemoryBackends,
  createMemoryBackend,
  createSqliteVecMemoryBackend,
  createFileEpisodicMemoryBackend,
  createKgStoreGraphMemoryBackend,
  type MemoryBackend,
  type MemoryBackendDescriptor,
  type MemoryBackendKind,
  type VectorMemoryBackend,
  type EpisodicMemoryBackend,
  type GraphMemoryBackend,
  type KgStoreLike,
} from "./memory/backend-registry.js";
export {
  buildRaptorTree,
  defaultRaptorClusterer,
  searchRaptorTree,
  type RaptorBuildOptions,
  type RaptorClusterer,
  type RaptorDocument,
  type RaptorHit,
  type RaptorNode,
  type RaptorNodeKind,
  type RaptorSearchOptions,
  type RaptorSummaryInput,
  type RaptorTree,
} from "./memory/raptor.js";
export {
  TwoPhaseMemoryStateDb,
  type PhaseTwoLease,
  type PhaseTwoState,
} from "./memory/two-phase-state-db.js";
export {
  defaultTwoPhaseMemoryStatePath,
  runLeasedObservationConsolidation,
  type ObservationConsolidationReport,
  type ObservationConsolidationRuntime,
  type LeasedConsolidationResult,
  type RunLeasedObservationConsolidationOptions,
} from "./memory/leased-consolidation.js";
export {
  DesktopSecretStore,
  InProcessPeriodicWorkScheduler,
  LiveActivityEphemeralUpdateManager,
  SqliteOfflineQueue,
  type EphemeralUpdate,
  type EphemeralUpdateManager,
  type NativePlatformId,
  type OfflineCommand,
  type OfflineQueue,
  type OfflineQueueDrainResult,
  type OfflineQueueExecutor,
  type PeriodicWorkHandler,
  type PeriodicWorkScheduler,
  type PeriodicWorkSpec,
  type ScheduledWorkRecord,
  type SecretStore,
  type SecretStoreKey,
  type SecretStoreReadResult,
  type SecretStoreWriteResult,
} from "./cross-os/native-abstractions.js";
export {
  type MemoryProvider,
  InMemoryProvider,
  MultiTurnMemory,
  registerMemoryProvider,
  setActiveMemoryProvider,
  getActiveMemoryProvider,
  calculateFreshness,
  detectContradiction as detectMemoryContradiction,
  type MultiTurnEntry,
} from "./memory/pluggable-provider.js";
// KG-augmented retrieval wire (sprint-2 resurrection — Blitzy port).
// Exported here so external consumers can request a per-store KG
// builder without poking at `src/intelligence/kg-builder.ts` directly.
export { KgStore, getKgStore, type KnowledgeQueryResult } from "./memory/kg-store.js";
export {
  KGBuilder,
  KG_EDGE_RELATIONS,
  KG_NODE_TYPES,
  extractFromSourceRegex,
  type BuildOptions as KGBuildOptions,
  type BuildSummary as KGBuildSummary,
  type CodeSymbolKind,
  type ExtractedSymbol,
  type ExtractedImport,
  type ExtractedCall,
  type ExtractedTypeRef,
  type FileExtraction,
} from "./intelligence/kg-builder.js";

// ── Channels ─────────────────────────────────────────────
export { ChannelGateway, type ChannelMessage, type ChannelType } from "./channels/gateway.js";
export {
  UnifiedDispatchPlane,
  type TaskPriority,
  type TaskStatus,
  type ChannelHealth,
  type DispatchTask,
} from "./channels/unified-dispatch.js";
export {
  parseTerminalMention,
  buildTerminalAttachment,
  inlineAttachment,
  type TerminalSnapshot,
  type TerminalAttachment,
  type MentionParseResult,
} from "./channels/terminal-mention.js";
export {
  MicrosoftGraphTokenProvider,
  MicrosoftGraphClient,
  MicrosoftGraphAPIError,
  MicrosoftGraphConfigError,
  MicrosoftGraphTokenError,
  TeamsGraphPipeline,
  graphCredentialsFromEnv,
  type GraphCredentialsInput,
  type CachedGraphAccessToken,
} from "./channels/microsoft-graph.js";
export {
  createShadowCheckpoint,
  rollbackShadowCheckpoint,
  listShadowCheckpoints,
  DEFAULT_SHADOW_EXCLUDES,
  type ShadowCheckpointOptions,
  type ShadowCheckpointRecord,
  type ShadowCheckpointRollbackOptions,
  type ShadowCheckpointRollbackResult,
} from "./session/shadow-checkpoints.js";
export {
  captureHermesSnapshot,
  writeHermesSnapshot,
  type HermesRuntimeSnapshot,
  type WriteHermesSnapshotOptions,
  type WriteHermesSnapshotResult,
} from "./session/hermes-snapshot.js";
export {
  scanTirithPreExec,
  evaluateTirithPreExec,
  createTirithPreExecHook,
  type TirithDecision,
  type TirithFinding,
  type TirithPolicy,
  type TirithScanInput,
  type TirithSeverity,
  type TirithVerdict,
} from "./security/tirith-scanner.js";
export {
  parsePermissionDslConfig,
  loadPermissionDslConfig,
  evaluatePermissionDsl,
  createPermissionDslHook,
  type PermissionDslConfig,
  type PermissionDslDecision,
  type PermissionDslEffect,
  type PermissionDslRule,
} from "./security/permission-dsl.js";

// Round 63 audit-driven wire: rtk-compressor.ts (262 LOC) — selective
// shell-output compression with per-command rules (git status, git
// log, npm test, ls listings, docker/kubectl tables, npm install,
// find). Caller-extensible via withExtraRules. The deep audit (turn-19)
// surfaced this as orphan in tree — public API now reachable so
// external callers can wrap their shell-tool layer without reaching
// into src/.
export {
  compressShellOutput,
  withExtraRules,
  getBuiltInRules,
  type CompressionRule,
  type CompressionResult,
} from "./tools/rtk-compressor.js";

// Round 63 wire: lsp-tools.ts (363 LOC, was orphan). The agent-tools
// re-exports here are already wired through runtime.ts; the unique
// value is `dispatchLspTool` which programmatic consumers (custom
// pipelines, eval harnesses, embedded LSP queries) can call without
// going through the full runtime. Surface via lib.ts so that public
// API.
export {
  LSP_TOOLS,
  LSP_TOOL_NAMES,
  dispatchLspTool,
  type ToolCallResult as LspToolCallResult,
  type LspToolDefinition,
  type LspParameterDefinition,
  type FindSymbolInput,
  type FindReferencesInput,
  type GetDocumentSymbolsInput,
  type GetTypeInfoInput,
} from "./lsp/lsp-tools.js";

// Round 63 competitor port (#3): webhook-trigger-bridge — wires
// connector-webhook-server.ts to a pluggable AgentRunner. Hosts call
// createWebhookTriggerBridge(runner) and pass the result as the
// EventDispatcher to createConnectorWebhookServer. Closes the
// "webhook→agent pipeline" gap from the round-63 competitor RE.
export {
  createWebhookTriggerBridge,
  withAuditLog,
  type AgentTrigger,
  type AgentRunner,
  type AgentRunResult,
  type BridgeOptions,
} from "./orchestration/webhook-trigger-bridge.js";
export {
  APP_SERVER_JSONRPC_VERSION,
  APP_SERVER_ERROR_CODES,
  defineAppServerMethod,
  createAppServerRegistry,
  dispatchAppServerRequest,
  makeAppServerNotification,
  isNamespacedMethod,
  type AppServerJsonRpcId,
  type AppServerJsonRpcRequest,
  type AppServerJsonRpcNotification,
  type AppServerJsonRpcResponse,
  type AppServerMethodName,
  type AppServerDispatchContext,
  type AppServerMethod,
  type AppServerRegistry,
} from "./daemon/app-server-protocol.js";
export {
  KAIROS_APP_SERVER_RESOURCE,
  kairosRpcMethodToAppServerMethod,
  appServerMethodToKairosRpcMethod,
  createKairosAppServerRegistry,
  dispatchKairosAppServerRequest,
  type KairosAppServerBridgeOptions,
} from "./daemon/kairos-app-server-bridge.js";

// Round 63 port: durable workflow execution (Conductor pattern).
// Wraps a sequence of async steps so each step's input + output is
// journaled to ~/.wotann/runs/<run_id>/step_<n>.json BEFORE the next
// step runs. On crash/restart, replays from the last completed step.
//
// Use case: long-running agent workflows where mid-run failure shouldn't
// re-run expensive upstream steps. Pair with worktree-manager.ts for
// per-run isolation.
export {
  runDurable,
  inspectRun,
  type DurableStep,
  type DurableRunOptions,
  type DurableRunResult,
  type JournalEntry,
} from "./orchestration/durable-execution.js";
export {
  CURRENT_RUN_STATE_SCHEMA_VERSION,
  RUN_STATE_SCHEMA_VERSION_SUMMARIES,
  createRunState,
  interruptRunState,
  resumeRunState,
  serializeRunState,
  deserializeRunState,
  migrateRunState,
  validateRunState,
  type RunState,
  type RunStateStatus,
  type RunStateStep,
  type RunStepStatus,
  type RunInterrupt,
} from "./orchestration/run-state.js";

// Round 63 wire: schema-migration.ts (422 LOC, was orphan). The
// storage layer's `better-sqlite3` backend should consult planMigration()
// at bootstrap so schemas don't silently drift across WOTANN versions.
// Surfaced here so the storage backend (or any caller writing custom
// migrations) can import the planner + step types.
export {
  planMigration,
  executeMigration,
  compareVersions,
  CURRENT_SCHEMA_VERSION,
  type MigrationStep,
  type MigrationResult,
  type MigrationPlan,
} from "./core/schema-migration.js";

// Round 63 wire: otel-exporter.ts was orphaned in tree (zero importers
// despite being a 486-LOC complete OTLP/HTTP exporter for OpenTelemetry-
// compatible sinks like Phoenix, Langfuse, Datadog). Surface via lib.ts
// so callers can subscribe to cost-tracker entries and forward to their
// OTel collector. Typical wiring:
//
//   const tracker = new CostTracker();
//   const exporter = createOtelExporter({ endpoint: "http://otel:4318" });
//   tracker.onCostEntry((entry) => exporter.export(toOtlpPayload([entry])));
//
// (`onCostEntry` lands in a follow-up — for now callers can poll
// tracker.getEntries() and ship deltas.)
export {
  createOtelExporter,
  toOtlpPayload,
  type OtelExporterConfig,
  type OtelFetcher,
  type OtelExportResult,
  type OtelExporter,
} from "./observability/otel-exporter.js";

// Round 63 wire: webhook-router.ts was orphaned in tree (zero importers)
// despite shipping provider-specific signature verifiers (slack / telegram /
// discord / whatsapp / teams / sms). Surface via lib.ts so callers building
// webhook receivers can use the typed verifier surface. Pairs with
// src/connectors/connector-webhook-server.ts which provides the generic
// HMAC base; webhook-router adds per-provider semantics on top.
export {
  createWebhookRouter,
  slackTestSignature,
  whatsappTestSignature,
  type WebhookProvider,
  type VerifiedDelivery,
  type WebhookHandler,
  type WebhookVerifiers,
  type WebhookRouterSecrets,
  type WebhookRouterOptions,
  type WebhookRouter,
} from "./channels/webhook-router.js";

// ── Vision (round 63) ────────────────────────────────────
// Multi-modal input pipeline. VisionInput is the canonical shape every
// adapter consumes; ingest funnel is the sole entry point that runs
// MIME-sniff + size-cap + SSRF guards before bytes reach providers.
export {
  type VisionInput,
  type MediaKind,
  type VisionMime,
  type MediaSource,
  type MediaPart,
  type VisionErrorCode,
  V1_IMAGE_MIMES,
  isImageMime,
} from "./vision/types.js";
export {
  fromBuffer as ingestFromBuffer,
  fromPath as ingestFromPath,
  fromDataUrl as ingestFromDataUrl,
  getIngestByteCap,
  type IngestOk,
  type IngestErr,
  type IngestResult,
} from "./vision/ingest.js";
export { sniffMime, verifyMime } from "./vision/mime-sniff.js";
// Round 63 vision M3 additions
export {
  getPolicyForProvider,
  checkSinglePolicy,
  checkBatchPolicy,
  type SizePolicy,
  type PolicyCheckResult,
} from "./vision/size-policy.js";
export {
  createVisionCache,
  getDefaultVisionCache,
  resetDefaultVisionCache,
  type VisionCache,
} from "./vision/cache.js";
export {
  resizeImage,
  isSharpAvailable,
  type ResizeRequest,
  type ResizeResult,
} from "./vision/resize.js";
export {
  extractKeyframes,
  isFfmpegAvailable,
  type KeyframeRequest,
  type KeyframeResult,
} from "./vision/keyframes.js";

// Round 63 merge: visual-builders registry was a curated catalog
// deleted as orphan, but its data IS the discovery surface for the
// canonical-schema importer (sourceBuilder validation + listing).
// Re-exposed inline in canonical-schema.ts; surface here so consumers
// can build "supported builder" UIs.
export {
  VISUAL_BUILDERS,
  VISUAL_BUILDER_IDS,
  findVisualBuilder,
  isRegisteredVisualBuilder,
  buildersByRuntime,
  type VisualBuilderEntry,
  type VisualBuilderRuntime,
} from "./orchestration/visual-builders/canonical-schema.js";

// ── Verifier (round 63) ──────────────────────────────────
// Secondary AI critic loop. Public API for any caller wiring a verifier
// into runtime / middleware / channel handlers. M1 strategies +
// Guardian-wrapper exposed; M2 strategies (plan-action-match,
// hallucination, four-perspective, cove) land in a follow-up.
export {
  createVerifierEngine,
  createJudgeAdapter,
  safetyStrategy,
  faithfulnessStrategy,
  formatStrategy,
  guardianWrapperStrategy,
  planActionMatchStrategy,
  hallucinationStrategy,
  looksHallucinatoryText,
  coveWrapperStrategy,
  fourPerspectiveWrapperStrategy,
  M1_STRATEGIES,
  BALANCED_STRATEGIES,
  FULL_STRATEGIES,
  FACTUAL_STRATEGIES,
  TOOL_CALL_STRATEGIES,
  DEFAULT_VERIFIER_CONFIG,
  type AggregateVerdict,
  type JudgeAdapter,
  type StrategyVerdict,
  type VerificationArtifact,
  type VerifierAction,
  type VerifierActionOnReject,
  type VerifierCheckName,
  type VerifierConfig,
  type VerifierEngine,
  type VerifierMode,
  type VerifierRiskGate,
  type VerifierStrategy,
  type VerifierVerdict,
} from "./verification/index.js";

// ── Identity ─────────────────────────────────────────────
export {
  PersonaManager,
  loadIdentity,
  loadBootstrapFiles,
  buildIdentityPrompt,
  type BootstrapResult,
} from "./identity/persona.js";

// ── Security ─────────────────────────────────────────────
export {
  getSafetyOverrides,
  getExtendedSafetyOverrides,
  GuardrailsAuditTrail,
} from "./security/guardrails-off.js";
export {
  SecretScanner,
  PIIRedactor,
  type SecretPattern,
  type ScanResult,
  type SecretFinding,
} from "./security/secret-scanner.js";

// ── Intelligence ─────────────────────────────────────────
export {
  compileAmbientContext,
  fileProximity,
  taskTrajectory,
  AmbientAwareness,
  type AmbientContext,
  type AmbientSignal,
  type AmbientSignalType,
} from "./intelligence/ambient-awareness.js";
export {
  normalizeAnswer,
  answersEqual,
  type NormalizeOptions,
} from "./intelligence/answer-normalizer.js";
export {
  DeepResearchEngine,
  decomposeQuery,
  extractKeywords,
  scoreRelevance,
  identifyGaps,
  deduplicateCitations,
  extractKeyPassages,
  type ResearchConfig,
  type ResearchResult,
  type Citation,
  type ResearchStep,
  type SearchHit,
} from "./intelligence/deep-research.js";

// ── UI ───────────────────────────────────────────────────
export {
  CanvasEditor,
  type CanvasSession,
  type CanvasHunk,
  type CanvasStats,
} from "./ui/canvas.js";
export {
  buildReading as buildContextMeterReading,
  renderRadialAscii as renderContextMeterRadial,
  renderBreakdown as renderContextMeterBreakdown,
  applyDelta as applyContextMeterDelta,
  emptyBudget as emptyContextMeterBudget,
  type ContextBudget,
  type ContextCategory,
  type ContextMeterReading,
  type ContextSlice,
} from "./ui/context-meter.js";

// ── Marketplace ──────────────────────────────────────────
// S5-3: MCPMarketplace removed — vaporware (hardcoded 5 entries, fake
// registry URL). The real MCP integration is MCPRegistry (below) which
// imports MCP servers from the user's Claude Code / Cursor / Windsurf
// configs instead of making up a registry.

// ── Orchestration ────────────────────────────────────────
export {
  TaskDelegationManager,
  type DelegationTask,
  type DelegationResult,
} from "./orchestration/task-delegation.js";
export {
  GraphBuilder,
  executeGraph,
  type ExecutionGraph,
  type GraphNode,
  type GraphEdge,
} from "./orchestration/graph-dsl.js";
export {
  AutonomousExecutor,
  type AutonomousConfig,
  type AutonomousCycleResult,
  type AutonomousResult,
  type ExitReason,
  type Strategy,
} from "./orchestration/autonomous.js";
export {
  Coordinator,
  type CoordinatorTask,
  type CoordinatorWorktree,
} from "./orchestration/coordinator.js";
export {
  coordinateParallel,
  defaultSynthesizer,
  createLlmSynthesizer,
  type AgentTask,
  type AgentResult,
  type CoordinatorConfig as ParallelCoordinatorConfig,
  type AgentExecutor,
  type Synthesizer,
  type CoordinatedOutcome,
} from "./orchestration/parallel-coordinator.js";
export {
  speculativeExecute,
  type SpeculativeCandidate,
  type SpeculativeConfig,
  type SpeculativeResult,
} from "./orchestration/speculative-execution.js";
export {
  validateScript as validateCodeModeScript,
  substituteRefs as substituteCodeModeRefs,
  executeScript as executeCodeModeScript,
  type CodeModeScript,
  type CodeModeStep,
  type CodeModeExecution,
  type StepResult as CodeModeStepResult,
  type ValidationProblem as CodeModeValidationProblem,
  type ToolRunner as CodeModeToolRunner,
  type ExecuteOptions as CodeModeExecuteOptions,
} from "./orchestration/code-mode.js";
// Meta-Harness — pure compute-strategy selector (local | cloud-offload | hybrid)
// keyed off complexity + budget + provider availability. Surfaced here so
// external integrators (planner agents, daemon dispatch, runtime owners)
// can call it without reaching into the orchestration internals.
export {
  createMetaHarness,
  decide as decideMetaHarnessStrategy,
  type MetaHarness,
  type MetaHarnessStrategy,
  type MetaHarnessInputs,
  type MetaHarnessDecision,
  type MetaHarnessSuccess,
  type MetaHarnessFailure,
  type MetaHarnessOverrides,
  type MetaHarnessPreferences,
  type ComplexitySignals as MetaHarnessComplexitySignals,
  type BudgetSnapshot as MetaHarnessBudgetSnapshot,
  type ProviderAvailability as MetaHarnessProviderAvailability,
  type TaskComplexity as MetaHarnessTaskComplexity,
} from "./orchestration/meta-harness.js";

// ── Tools ────────────────────────────────────────────────
export {
  applyHashEdit,
  hashLine,
  hashBlock,
  hashFile,
  buildLineIndex,
  findByHash,
  type HashEditOperation,
  type HashEditResult,
} from "./tools/hashline-edit.js";

// Round 63 wire: hashline-edits.ts (745 LOC, was orphan). The text-format
// sibling of hashline-edit.ts and hash-anchored-edit.ts. Parses the
// oh-my-pi `# path:line / -old / +new` block format that mid-tier models
// emit inline (Grok Code Fast 1: 6.7% → 68.3% edit success per oh-my-pi
// benchmark). Public-API surface so external callers (eval harnesses,
// custom tool registries, model-side patch appliers) can parse + apply
// without reaching into src/. The runtime's prompt-injection catalog
// (src/prompt/modules/tools.ts) already advertises `HashlineEdits` as a
// core tool; this export makes the implementation reachable.
export {
  parseHashlines,
  applyHashlineEdits,
  HASHLINE_EDITS_TOOL_SCHEMA,
  type HashlineEdit,
  type HashlineLocator,
  type HashlineApplyOutcome,
  type HashlineBatchResult,
  type HashlineParseError,
  type HashlineParseResult,
} from "./tools/hashline-edits.js";

export { ShadowGit } from "./utils/shadow-git.js";

// ── Plugins ──────────────────────────────────────────────
export {
  PluginLifecycle,
  PromptQueue,
  type LifecycleEvent,
  type LifecycleHandler,
  type QueuedPrompt,
} from "./plugins/lifecycle.js";

// ── API Server ───────────────────────────────────────────
export {
  WotannAPIServer,
  WotannMCPServer,
  type APIServerConfig,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
} from "./api/server.js";
export {
  createOAuthProxyAdapter,
  createOAuthProxyHandlers,
  createCodexOAuthProxyAdapter,
  listOAuthProxyProviders,
  persistOAuthProxyProviderOptIn,
  readOAuthProxyOptIn,
  type OAuthProxyAdapter,
  type OAuthProxyHandlers,
} from "./api/oauth-provider-proxy.js";

// ── Telemetry ────────────────────────────────────────────
export { CostTracker, type CostPrediction } from "./telemetry/cost-tracker.js";
export {
  SessionRecorder,
  SessionPlayer,
  type ReplaySession,
  type ReplayEvent,
} from "./telemetry/session-replay.js";
export {
  createDefaultBenchmarks,
  runBenchmarks,
  type ProofBundle,
  type BenchmarkResult,
} from "./telemetry/benchmarks.js";

// ── Learning ─────────────────────────────────────────────
export { CrossSessionLearner, type Learning, type LearningType } from "./learning/cross-session.js";

// ── Self-Healing ─────────────────────────────────────────
export {
  SelfHealingPipeline,
  classifyError,
  detectErrorRepetition,
  type ClassifiedError,
  type RecoveryResult,
  type PipelineResult,
  type ErrorCategory,
} from "./orchestration/self-healing-pipeline.js";

// ── Voice ────────────────────────────────────────────────
export {
  VoicePipeline,
  type VoiceConfig,
  type TranscriptionResult,
  type VoicePipelineStats,
  type STTBackend,
  type TTSBackend,
} from "./voice/voice-pipeline.js";

// ── Browser ──────────────────────────────────────────────
export {
  ChromeBridge,
  createChromeBridge,
  type BrowserAction,
  type BrowserActionResult,
  type DOMElement,
  type ChromeTab,
} from "./browser/chrome-bridge.js";
export {
  AnnotationSession,
  createAnnotationSession,
  formatAnnotationsForAgent,
  type AnnotationTarget,
  type BrowserAnnotation,
} from "./browser/annotation-bridge.js";

// ── LSP ──────────────────────────────────────────────────
export {
  LSPManager,
  SymbolOperations,
  applyRenameResult,
  type SymbolInfo,
  type TextEdit,
  type RenameResult,
  type LSPLocation,
} from "./lsp/symbol-operations.js";

// ── Arena ────────────────────────────────────────────────
export {
  runArenaContest,
  ArenaLeaderboard,
  type ArenaResult,
  type ArenaContestant,
  type ArenaLeaderboardEntry,
} from "./orchestration/arena.js";

// ── Wave Executor ────────────────────────────────────────
export {
  buildWaves,
  buildFreshContextWaves,
  executeWaves,
  executeWavesWithFreshContext,
  type Wave,
  type WaveTask,
  type FreshContextTask,
  type FreshContextWave,
  type WaveExecutionResult,
  type ContextResolver,
} from "./orchestration/wave-executor.js";

// ── Visual Verification ──────────────────────────────────
export {
  verifyVisual,
  captureScreenshot,
  extractTextFromImage,
  detectVerificationMode,
  type VisualVerificationResult,
} from "./testing/visual-verifier.js";

// ── Context Advanced ─────────────────────────────────────
export {
  compactHybrid,
  evictOldest,
  evictByType,
  summarizeOlder,
  type CompactionStrategy,
  type CompactionResult,
} from "./context/compaction.js";
export {
  TieredContextLoader,
  type ContextTier,
  type TieredFile,
  type TieredLoaderConfig,
  type FileInput,
} from "./context/tiered-loader.js";

// ── Episodic Memory ──────────────────────────────────────
export { EpisodicMemory, type Episode, type EpisodeEvent } from "./memory/episodic-memory.js";

// ── Proactive Memory ─────────────────────────────────────
export {
  ProactiveMemoryEngine,
  type ProactiveHint,
  type ProactiveConfig,
  type ProactiveTrigger,
} from "./memory/proactive-memory.js";

// ── Knowledge Fabric ────────────────────────────────────
export {
  KnowledgeGraph,
  type Entity,
  type Relationship,
  type DualRetrievalResult,
} from "./memory/graph-rag.js";
export { ContextTree, type ContextNode } from "./memory/context-tree.js";
export {
  CloudSyncEngine,
  type MemorySnapshot as SyncSnapshot,
  type MergeResult,
} from "./memory/cloud-sync.js";

// ── Self-Improving Agent ────────────────────────────────
export {
  AutoresearchEngine,
  type ExperimentConfig,
  type ExperimentResult,
} from "./training/autoresearch.js";
export { SkillForge, type SkillPattern, type SkillCandidate } from "./learning/skill-forge.js";
export { InstinctSystem } from "./learning/instinct-system.js";
export type { Instinct, DreamInstinct } from "./learning/types.js";

// ── Infinite Context ────────────────────────────────────
export { TurboQuantEngine, type TurboQuantConfig } from "./context/ollama-kv-compression.js";
export {
  VirtualContextManager,
  type ActiveContext,
  type ArchivedSegment,
} from "./context/virtual-context.js";

// ── Autopilot ───────────────────────────────────────────
// S2-9: NeverStopExecutor removed — strategies are now in
// AutonomousExecutor (src/orchestration/autonomous.ts).
export { PRArtifactGenerator, type PRTemplate } from "./autopilot/pr-artifacts.js";

// ── Phase 14: DEAD-code resurrection — public API exposure ────
// Makes previously-orphaned modules reachable to consumers without
// requiring imports from src/. Each is fully implemented; wiring into
// runtime/daemon tracked in docs/PHASE_14_PROGRESS.md.
export {
  crystallizeSuccess,
  slugifyPrompt,
  redactPrompt,
  type CrystallizationInput,
  type CrystallizationResult,
} from "./skills/self-crystallization.js";
export {
  loadRequiredReading,
  renderRequiredReadingBlock,
  hasMandatoryFailures,
  type ResolvedRequiredReading,
  type RequiredReadingOptions,
} from "./agents/required-reading.js";
// Note: VisualDiffTheater is already exported earlier in this file —
// not re-exporting here.
export {
  PerceptionAdapter,
  type ModelCapabilities,
  type PerceptionOutput,
} from "./computer-use/perception-adapter.js";

// ── computer-use safety + scaling primitives ─────────────────────────
// safe-execute composes validateAction + confidence-gate + coord-scaling
// + action-replay into one guarded API. Surfaced here so external
// callers (Desktop/iOS/MCP/ACP) wire through the same safety net.
export {
  safeExecute,
  type SafeExecuteRequest,
  type SafeExecuteOutcome,
} from "./computer-use/safe-execute.js";
export {
  remapToScreen,
  applyDownscale,
  remapRegionToScreen,
  recommendedViewSize,
  isPassThrough,
  buildContext as buildScaleContext,
  type ScaleContext,
  type ScaleResult,
  type Point as ScalePoint,
  type Region as ScaleRegion,
} from "./computer-use/coordinate-scaling.js";
export {
  validateAction,
  allAtomicActionTypes,
  type AtomicAction,
  type AtomicActionType,
  type ValidationResult as AtomicActionValidationResult,
} from "./computer-use/action-repertoire.js";
export {
  gateAction,
  inferSensitivity,
  clampConfidence,
  buildPrompt as buildGatePrompt,
  DEFAULT_GATE_CONFIG,
  type ActionSensitivity,
  type GateableAction,
  type GateDecision as ConfidenceGateDecision,
  type GateConfig,
  type GateThresholds,
  type Confidence,
} from "./computer-use/confidence-gate.js";
export {
  startRecording,
  appendStep,
  serializeSession,
  deserializeSession,
  replaySession,
  type ReplaySession as ActionReplaySession,
  type RecordedStep,
  type ReplayReport,
  type ReplayStepResult,
  type ActionExecutor as ReplayActionExecutor,
  type ConfirmFn as ReplayConfirmFn,
  type ReplayOptions,
} from "./computer-use/action-replay.js";

// ── bash-arity execpolicy (port from DeepSeek-TUI) ───────────────────
export {
  evaluateArity,
  evaluateAritySimple,
  DEFAULT_ARITY_RULES,
  type ArityVerdict,
  type ArityRule,
  type AritySeverity,
} from "./security/bash-arity-policy.js";

// ── results-log TSV (port from karpathy/autoresearch) ────────────────
export {
  serializeRow as serializeResultRow,
  parseRow as parseResultRow,
  appendRow as appendResultRow,
  readRows as readResultRows,
  applySimplicityCriterion,
  bestRunPerObjective,
  type ResultRow,
  type ResultStatus,
  type ParseResult as ResultParseResult,
} from "./intelligence/research-loops/results-log.js";

// ── branch-summarization compaction (port from pi-mono) ──────────────
export {
  branchify,
  summarizeBranches,
  mergeBranchSummaries,
  compactByBranchSummarization,
  type BranchableMessage,
  type Branch,
  type BranchSummary,
  type SummarizeFn,
} from "./context/branch-summarization.js";

// ── constraint-guided-explorer (port from local-deep-research) ───────
export {
  exploreWithConstraints,
  exploreAdaptive,
  adaptiveReorder,
  updateHistory as updateConstraintHistory,
  type Candidate as ConstraintCandidate,
  type ConstraintFn,
  type NamedConstraint,
  type ScoredCandidate,
  type ExplorationResult,
  type ConstraintHistory,
} from "./intelligence/research-loops/constraint-guided-explorer.js";

// ── per-mode model tier preference (Plan/Act port from Cline) ────────
export {
  DEFAULT_PREFERENCES as DEFAULT_MODE_MODEL_PREFERENCES,
  getModelPreference,
  customizePreferences as customizeModelPreferences,
  elevateForVision,
  actTierFor,
  type ModelTierPreference,
  type ModelPreference,
} from "./core/mode-model-preference.js";

// ── consecutive error counter (12-factor #9 port) ────────────────────
export {
  createCounter as createConsecutiveErrorCounter,
  recordOutcome as recordToolOutcome,
  checkEscalation,
  checkAnyEscalation,
  resetTool,
  resetAll as resetAllTools,
  compactErrors,
  type CounterState,
  type EscalationDecision,
  type CounterConfig,
} from "./intelligence/consecutive-error-counter.js";

// ── Node process hardening (Codex pre-main hardening port) ───────────
export {
  hardenProcess,
  isHardened,
  DANGEROUS_ENV_VARS,
  type HardeningResult,
  type HardeningOptions,
  type StrippedVar,
} from "./security/process-hardening.js";

// ── per-agent file-scope policy (Roo-Code .roomodes fileRegex port) ──
export {
  createPolicy as createFileScopePolicy,
  checkFileScope,
  isAllowed as isFileAllowedForAgent,
  globToRegex as fileScopeGlobToRegex,
  READ_ONLY_POLICY,
  TESTS_ONLY_POLICY,
  DOCS_ONLY_POLICY,
  I18N_ONLY_POLICY,
  type AgentScopePolicy,
  type ScopeDecision,
  type ScopePolicyConfig,
} from "./agents/file-scope-policy.js";

// ── theme presets (10 curated themes; anthropics theme-factory port) ─
export {
  THEME_PRESETS,
  getPreset as getThemePreset,
  listPresetNames as listThemePresetNames,
  listPresetsByMode as listThemePresetsByMode,
  presetToCssVars,
  presetToCssBlock,
  type ThemePreset,
  type ThemeMode,
} from "./design/theme-presets.js";

// ── apply_patch DSL parser (Codex codex-rs/apply-patch port) ─────────
export {
  parsePatch,
  isPatchSource,
  countOperations,
  extractTouchedPaths,
  type ParsedPatch,
  type FileOperation,
  type PatchHunk,
  type ParseResult as PatchParseResult,
  type OperationCounts,
} from "./intelligence/apply-patch-dsl.js";

// ── apply_patch streaming parser facade ──────────────────────────────
export {
  ApplyPatchStreamParser,
  parsePatchStream,
  type ApplyPatchStreamEvent,
  type ApplyPatchStreamParserOptions,
} from "./intelligence/apply-patch-stream.js";

// ── apply_patch executor (atomic file ops + policy gate + audit) ─────
export {
  executePatch,
  previewPatch,
  applyHunks,
  resolveSafePath,
  createMemoryFs,
  type ExecutePatchRequest,
  type ExecuteResult,
  type PerOpResult,
  type PatchFs,
} from "./intelligence/apply-patch-executor.js";

// ── redteam plugin catalog (Promptfoo port — 25 attack plugins) ──────
export {
  REDTEAM_PLUGIN_CATALOG,
  getPlugin as getRedteamPlugin,
  listPluginIds as listRedteamPluginIds,
  pluginsByCategory as redteamPluginsByCategory,
  pluginsBySeverity as redteamPluginsBySeverity,
  runCatalogScan as runRedteamCatalogScan,
  renderMarkdownReport as renderRedteamMarkdownReport,
  type CataloguedPlugin,
  type AttackSeverity,
  type ScanReport,
  type ScanRequest,
} from "./intelligence/eval-frameworks/redteam-plugin-catalog.js";

// ── multi-model arena (Cursor Arena Mode + Comet parallel fan-out) ───
export {
  runArena,
  renderArenaMarkdown,
  type Contestant,
  type ContestantFn,
  type ContestantResult,
  type ArenaResult as MultiModelArenaResult,
  type ArenaRequest as MultiModelArenaRequest,
  type VotingScheme,
} from "./orchestration/multi-model-arena.js";

// ── seatbelt SBPL policy (Codex sandboxing port for macOS) ───────────
export {
  buildPolicy as buildSeatbeltPolicy,
  renderSbpl,
  parseSbpl,
  READ_ONLY_WORKSPACE_POLICY,
  READ_WRITE_WORKSPACE_POLICY,
  NET_OFFLINE_POLICY,
  INSTALL_POLICY as SEATBELT_INSTALL_POLICY,
  type SeatbeltPolicy,
  type SeatbeltAllow,
} from "./sandbox/seatbelt-policy.js";

// ── memory MCP server (Codex memories MCP port) ──────────────────────
export {
  memoryList,
  memoryRead,
  memoryWrite,
  memoryDelete,
  buildMcpToolDefs as buildMemoryMcpToolDefs,
  createMemoryMcpFs,
  type MemoryMcpEntry,
  type MemoryMcpFs,
} from "./mcp/memory-mcp.js";

// ── 12-factor unified execution-state thread (humanlayer factor #5) ──
export {
  createThread as createUnifiedStateThread,
  appendEvent as appendThreadEvent,
  forkThread,
  serializeThread,
  deserializeThread,
  eventsByTurn,
  lastEventOfKind,
  countByKind,
  errorsForTurn,
  decisionsAcross,
  diffThreads,
  appendCheckpoint,
  type UnifiedStateThread,
  type CreateThreadOpts,
  type ThreadDiff,
  type EventKind,
  type TurnId,
  type CallId,
} from "./orchestration/unified-state-thread.js";

// ── Cline-style Kanban dashboard (multi-agent orchestration) ─────────
export {
  createKanban,
  applyAction as applyKanbanAction,
  applyActions as applyKanbanActions,
  cardsInLane,
  cardById,
  laneCounts,
  blockingComments,
  throughput as kanbanThroughput,
  renderTextBoard,
  renderMarkdownBoard,
  exportJson as exportKanbanJson,
  LANES,
  type Lane,
  type AgentCard,
  type KanbanState,
  type KanbanAction,
  type CardStatus,
} from "./orchestration/agent-kanban.js";

// ── review pipeline (composes parser + policy + arena + counter) ─────
export {
  runReviewPipeline,
  renderReviewSummary,
  type ReviewPipelineRequest,
  type ReviewPipelineResult,
} from "./orchestration/review-pipeline.js";

// ── auto-verify policy (per-turn risk classifier + verifier elevation)
export {
  classifyRisk,
  decideAutoVerify,
  shouldAutoVerify,
  explainDecision as explainAutoVerifyDecision,
  type RiskLevel,
  type TurnArtifact,
  type AutoVerifyDecision,
  type PolicyConfig as AutoVerifyPolicyConfig,
} from "./verification/auto-verify-policy.js";

// ── invisible-text-sanitizer (Unicode tag smuggling + bidi defense) ──
export {
  inspect as inspectInvisibleText,
  sanitize as sanitizeInvisibleText,
  sanitizeAndReport,
  decodeTagSmuggling,
  hasInvisibleAttack,
  isTagSmugglingOnly,
  type AttackKind,
  type AttackFinding,
  type InspectionReport,
  type SanitizeOptions as InvisibleSanitizeOptions,
} from "./security/invisible-text-sanitizer.js";

// ── webapp-server-lifecycle (Anthropic webapp-testing port) ──────────
export {
  startServer,
  withServer,
  type ServerLifecycleConfig,
  type ServerHandle,
  type StartServerResult,
  type WithServerResult,
} from "./testing/webapp-server-lifecycle.js";

// ── AAIF agent.yaml manifest (Anthropic financial-services port) ─────
export {
  parseAgentYaml,
  validateManifest as validateAgentYamlManifest,
  serializeAgentYaml,
  buildSteeringPrompt,
  rankExamplesByQuery,
  diffManifests,
  mergeManifests,
  type AgentYamlManifest,
  type McpServerRef,
  type SkillRef,
  type SteeringExample,
  type ManifestDiff,
  type SteeringOptions,
} from "./agents/yaml-manifest.js";

// ── integration manifest (Composio-style cross-protocol registry) ────
export {
  createIntegrationRegistry,
  validateManifest as validateIntegrationManifest,
  renderPath,
  validateActionInput,
  deriveMcpTools,
  deriveCliCommands,
  EXAMPLE_GITHUB_MANIFEST,
  type IntegrationManifest,
  type IntegrationRegistry,
  type Transport,
  type AuthSpec,
  type ActionSpec,
  type ParamSpec,
  type WebhookSpec,
  type McpToolBinding,
  type CliCommandBinding,
} from "./integrations/integration-manifest.js";

// ── credential broker (Codex responses-api-proxy port — secret holder)
export {
  createCredentialBroker,
  mintFromEnv,
  type CredentialBroker,
  type CredentialDescriptor,
  type CredentialKind,
  type CredentialAuditEntry,
  type BrokerRequest,
  type BrokerResponse,
  type MintResult,
} from "./security/credential-broker.js";

// ── harness self-introspect (npm-doctor style audit) ─────────────────
export {
  introspect as introspectHarness,
  renderSummaryText as renderHarnessText,
  renderSummaryMarkdown as renderHarnessMarkdown,
  type HarnessSummary,
  type IntrospectFs,
  type IntrospectOptions,
  type ProviderSection,
  type FreeTierSection,
  type CapabilitiesSection,
  type CliSurfaceSection,
  type McpToolsSection,
  type SkillsSection,
  type FeatureFlagsSection,
} from "./intelligence/harness-introspect.js";

// ── adaptive-selectors (Scrapling stealth-scraper port) ──────────────
export {
  buildFingerprint,
  buildAdaptiveSelector,
  score as scoreAdaptiveCandidate,
  findBestMatch as findBestAdaptiveMatch,
  mergeFingerprints,
  SCORE_WEIGHTS,
  DEFAULT_MATCH_THRESHOLD,
  type ElementShape,
  type ElementFingerprint,
  type AdaptiveSelector,
} from "./browser/adaptive-selectors.js";

// ── MCP scaffolder (Cline add-a-tool port) ───────────────────────────
export {
  scaffoldMcpServer,
  validateScaffoldRequest,
  writeScaffold as writeMcpScaffold,
  createInMemoryScaffoldFs,
  createNodeScaffoldFs,
  type ToolScaffoldRequest,
  type ToolDef as ScaffoldToolDef,
  type ScaffoldFiles,
  type ScaffoldResult as McpScaffoldResult,
  type ScaffoldFs,
} from "./mcp/mcp-scaffolder.js";

// ── isolated sub-recipe orchestrator (Goose composition pattern) ─────
export {
  computeBatches as computeSubRecipeBatches,
  orchestrateSubRecipes,
  renderSubRecipeReport,
  type SubRecipeRef,
  type RunRecipeFn,
  type RunRecipeResult,
  type SubRecipeRun,
  type DependencyEdge,
  type OrchestratorResult as SubRecipeOrchestratorResult,
  type OrchestratorOptions as SubRecipeOrchestratorOptions,
} from "./recipes/sub-recipe-orchestrator.js";

// ── web-artifacts-builder (Anthropic skill port — single-HTML output) ─
export {
  buildArtifact,
  buildReactArtifact,
  buildHtmlArtifact,
  writeArtifact,
  type ArtifactRequest,
  type ArtifactResult,
  type ArtifactKind,
  type ArtifactWriter,
} from "./desktop/web-artifacts-builder.js";

// ── shell escalation tiers (Codex shell-escalation port) ────────────
export {
  TIER_NAMES,
  classifyCommand,
  classifyCommandLine,
  decideEscalation,
  checkCommand,
  type ShellTier,
  type TierClassification,
  type EscalationDecision as ShellEscalationDecision,
} from "./security/shell-escalation-tiers.js";

// ── two-phase memory consolidator (Codex memories/{read,write} port) ─
export {
  heuristicExtractor,
  dedupConsolidator,
  runPhaseOne as runMemoryPhaseOne,
  runPhaseTwo as runMemoryPhaseTwo,
  createInMemoryStore as createInMemoryMemoryStore,
  type RolloutTurn,
  type ExtractedFact,
  type MemoryEntry as TwoPhaseMemoryEntry,
  type ExtractorFn,
  type ConsolidatorFn,
  type MemoryStore as TwoPhaseMemoryStore,
  type PhaseOneResult,
  type PhaseTwoResult,
} from "./memory/two-phase-consolidator.js";

// ── Phase H Memory Stack (Supermemory/MemPalace SOTA parity) ─────────
// LongMemEval leader EverMemOS 83% / Supermemory 98.60% ensemble — WOTANN
// ships every primitive; wire via `ingestSession()` + abstention gate.
export {
  shouldAbstain,
  buildAbstentionResponse,
  type AbstentionThresholds,
  type AbstentionResponse,
} from "./memory/abstention.js";
export {
  ingestSession,
  scheduleViaHook as scheduleSessionIngestion,
  type SessionIngestInput,
  type SessionIngestResult,
  type SessionIngestStageFailures,
  type IngestOptions as SessionIngestOptions,
} from "./memory/session-ingestion.js";
export {
  detectSupersession,
  detectSupersessionsInPool,
  applySupersession,
  parseAssertionAsFact,
  type SupersessionDetection,
} from "./memory/knowledge-update-dynamics.js";
export {
  parseWrh,
  formatWrh,
  toStoreFields,
  observationTypeToHall,
  type WingRoomHall,
} from "./memory/wings-rooms-halls.js";
export {
  ProgressiveContextLoader,
  PrepareContext,
  DEFAULT_BUDGETS as PROGRESSIVE_DEFAULT_BUDGETS,
  type ProgressiveAdapters,
  type ContextTier as MemoryContextTier,
  type ContextPayload,
  type TierBudgets,
  type PreparedContext,
} from "./memory/progressive-context-loader.js";
export {
  resolveContextAtIngest,
  createLlmResolver,
  toResolutionEvent,
  bindPronoun,
  bindTaskAlias,
  bindAbbreviation,
  type SessionContext as AtomicMemorySessionContext,
  type ResolvedMemory,
} from "./memory/atomic-memory.js";
export {
  deriveIngestTimestamps,
  parseDateHints,
  buildEntry as buildDualTimestampEntry,
  recordedIn,
  eventIn,
  temporallyConflicting,
  type DualTimestampEntry,
  type DateHint,
  type DualTimestampIngestPayload,
} from "./memory/dual-timestamp.js";
export {
  hybridSearchV2,
  createBm25Retriever,
  createDenseRetriever,
  createCrossEncoderStub,
  createCrossEncoderReranker,
  type HybridV2Config,
  type HybridV2Query,
  type HybridV2Result,
  type CrossEncoderFn,
} from "./memory/hybrid-retrieval-v2.js";

// ── Intelligence (Guardian + CID — small-model safety) ───────────────
export {
  guardReview,
  type GuardVerdict,
  type ReviewContext,
  type Concern,
} from "./intelligence/guardian.js";
export {
  maybeBuildCidIndexForProvider,
  type CidIntelligenceInput,
} from "./intelligence/content-cid.js";

// ── Orchestration (long-horizon + council primitives) ────────────────
export {
  LongHorizonOrchestrator,
  parsePhases,
  DEFAULT_LONG_HORIZON_CONFIG,
  type LongHorizonConfig,
  type LongHorizonInput,
  type LongHorizonBudget,
  type OrchestratorEvent,
  type OrchestratorExitReason,
  type OrchestratorResult,
  type OrchestratorSnapshot,
} from "./orchestration/long-horizon-orchestrator.js";
export {
  initPhaseState,
  canEnter,
  canExit,
  isExhausted,
  recordIteration,
  markPhaseStatus,
  type Phase as LongHorizonPhase,
  type PhaseState,
  type PhaseExitCriterion,
  type PhaseEntryCriterion,
  type GateDecision,
  type IterationResult,
} from "./orchestration/phase-gate.js";
export {
  detectPlateau,
  recommendPlateauResponse,
  DEFAULT_PLATEAU_CONFIG,
  type PlateauConfig,
  type PlateauKind,
  type PlateauVerdict,
  type PlateauResponse,
} from "./orchestration/plateau-detector.js";
export {
  runDualPersonaReview,
  type DualPersonaVerdict,
  type PersonaExecutor,
} from "./orchestration/dual-persona-reviewer.js";
export {
  makeHandoff,
  performHandoff,
  nestHandoffHistory,
  defaultNestHandoffHistoryFilter,
  isSummaryOnlyType,
  type Handoff,
  type ConversationItem,
  type ConversationInput,
  type HandoffInputData,
  type HandoffInputFilter,
  type HandoffCallback,
  type HandoffResult,
} from "./core/handoff.js";

// ── Sandbox (Codex parity + deer-flow virtual paths) ──────────────────
export { toVirtual, toPhysical, scrubPaths, unscrubPaths } from "./sandbox/virtual-paths.js";
export {
  serializeShellSnapshot,
  deserializeShellSnapshot,
  type ShellSnapshot,
} from "./sandbox/unified-exec.js";
export {
  SandboxSessionLifecycle,
  hashSandboxConfig,
  type SandboxSessionRecord,
  type SandboxSessionLifecycleOptions,
  type SandboxSessionExecResult,
} from "./sandbox/session-lifecycle.js";
export {
  createSandboxManifest,
  validateManifest,
  materializeSandboxManifest,
  type SandboxManifest,
  type SandboxManifestEntry,
  type MaterializedManifestEntry,
  type MaterializeSandboxManifestResult,
} from "./sandbox/manifest.js";
export {
  proposeRule,
  proposeRuleCandidates,
  draftToRule,
  type RuleDraft,
} from "./sandbox/request-rule.js";
export {
  evaluateGuardrails,
  defineInputGuardrail,
  defineToolGuardrail,
  type GuardrailScope,
  type GuardrailMode,
  type GuardrailContext,
  type GuardrailTarget,
  type GuardrailTripwire,
  type GuardrailCheck,
  type GuardrailEvaluation,
} from "./guardrails/tripwire.js";
export {
  createDefaultGuardrailPolicyPack,
  createDestructiveCommandToolGuardrail,
  createPromptInjectionInputGuardrail,
  createProtectedPathToolGuardrail,
  createSecretExfiltrationInputGuardrail,
  createSecretWriteToolGuardrail,
  type GuardrailPolicyPackOptions,
} from "./guardrails/policy-packs.js";

// ── MCP (tiered tool loading — 7/14/42+ saves 7k tokens) ─────────────
export {
  loadTools as loadMcpTools,
  loadToolsWithOptions as loadMcpToolsWithOptions,
  listToolNamesForTier,
  resolveTier as resolveMcpTier,
  filterByTier as filterMcpByTier,
  estimateTokenCost as estimateMcpTokenCost,
  DEFAULT_TIERED_TOOLS,
  WOTANN_MCP_TIER_ENV,
  type McpTier,
  type TieredTool,
  type LoadToolsOptions,
  type LoadToolsResult,
} from "./mcp/tool-loader.js";

// ── LSP (Serena parity — 10 language servers as agent tools) ─────────
export {
  LanguageServerRegistry,
  LSP_SERVER_CATALOG,
  lspNotInstalled,
  type LspServerConfig,
  type LspLanguage,
  type LspNotInstalledError,
  type LanguageServerRegistryOptions,
  type WhichChecker,
} from "./lsp/server-registry.js";
export {
  buildLspTools,
  type BuiltLspTools,
  type LspToolDeps,
  type LspToolSuccess,
  type LspToolFailure,
} from "./lsp/agent-tools.js";

// ── Tools (Monitor — Claude Code v2.1.98 parity) ─────────────────────
export {
  spawnMonitor,
  type MonitorSession,
  type MonitorEvent,
  type MonitorOptions,
} from "./tools/monitor.js";

// ── Design (Claude Design handoff bundle receiver — Anthropic Labs) ──
export { parseHandoffBundle, type HandoffBundle } from "./design/handoff-receiver.js";
export {
  parseDesignTokens,
  emitTokensCss,
  type DesignTokens,
  type DesignTokenEntry,
} from "./design/design-tokens-parser.js";
// ── Design (codebase → design-system extractor — P1-C8) ──────────────
export {
  DesignExtractor,
  type DesignSystem,
  type DesignExtractorOptions,
  type ExtractedColor,
  type ExtractedPalette,
  type ExtractedSpacing,
  type ExtractedTypography,
  type ExtractedFontFamily,
  type ExtractedFontSize,
  type ExtractedFontWeight,
  type TokenInventory,
} from "./design/extractor.js";

// ── Benchmarks (TerminalBench / SWE-bench / τ-bench / LongMemEval) ────
export {
  BlockedCorpusError,
  type DryRunReport,
  type TrajectoryWriter,
} from "./intelligence/benchmark-runners/shared.js";

// ── Channels (Phase D — 6 new adapters) ──────────────────────────────
export { MastodonAdapter } from "./channels/mastodon.js";
export { WeChatAdapter } from "./channels/wechat.js";
export { LineAdapter } from "./channels/line.js";
export { ViberAdapter } from "./channels/viber.js";
export { DingTalkAdapter } from "./channels/dingtalk.js";
export { FeishuAdapter } from "./channels/feishu.js";
export { BlueBubblesAdapter } from "./channels/bluebubbles.js";
export { QQBotAdapter } from "./channels/qq.js";
export { MattermostAdapter } from "./channels/mattermost.js";
export { HomeAssistantAdapter } from "./channels/home-assistant.js";
export { WeComAdapter } from "./channels/wechat.js";
export { WeixinOfficialAccountAdapter } from "./channels/weixin.js";

// ── UI Terminal Blocks (OSC 133 — Warp parity) ───────────────────────
export { Osc133Parser, OSC_133, type BlockEvent } from "./ui/terminal-blocks/osc-133-parser.js";
export { BlockBuffer, type Block as TerminalBlock } from "./ui/terminal-blocks/block.js";
export {
  buildShellInit,
  isSupportedShell,
  SUPPORTED_SHELLS,
  type SupportedShell,
  type ShellInitResult,
} from "./ui/terminal-blocks/init-snippets.js";

// ── Middleware (Phase D — deer-flow 6-middleware port) ───────────────
export { DanglingToolCallMiddleware } from "./middleware/dangling-tool-call.js";
export { LLMErrorHandlingMiddleware } from "./middleware/llm-error-handling.js";
export { GuardrailProviderMiddleware } from "./middleware/guardrail-provider.js";
export { SandboxAuditMiddleware } from "./middleware/sandbox-audit.js";
export { TitleMiddleware } from "./middleware/title.js";
export { DeferredToolFilterMiddleware } from "./middleware/deferred-tool-filter.js";

// ── Utils (shadow-git ghost branches — Hermes parity) ────────────────
// shadow-git is already exported earlier in this file via existing entry

// ── Security (extended) ─────────────────────────────────
export {
  SkillsGuard,
  resolveTrustLevel,
  determineVerdict,
  shouldAllowInstall,
  contentHash,
  INSTALL_POLICY,
  INVISIBLE_CHARS,
  type SkillScanResult,
  type SecurityIssue,
  type TrustLevel,
  type SkillVerdict,
  type InstallDecision,
} from "./security/skills-guard.js";
export { HashAuditChain, type AuditEntry } from "./security/hash-audit-chain.js";
export {
  redactSecretText,
  redactArgList,
  redactJson,
  SECRET_NAME_PATTERN,
  SECRET_VALUE_PATTERN,
} from "./security/secret-redactor.js";
export {
  TaskCostTracker,
  formatTaskCostReadout,
  type TaskCostSnapshot,
  type SpendCapCheck,
  type StartTaskOptions,
  type RecordTurnInput,
} from "./telemetry/task-cost-tracker.js";
export {
  classifyModelSize,
  extractParamCountBillions,
  getAmplifierProfile,
  isSmallModel,
  type ModelSizeTier,
  type ModelSizeClassification,
  type SmallModelAmplifierProfile,
} from "./providers/model-size-classifier.js";
export {
  iterativeRevise,
  type IterativeRevisionInput,
  type IterativeRevisionResult,
  type RevisionAttempt,
} from "./intelligence/iterative-revision.js";
export {
  flattenTool,
  flattenToolCatalogue,
  flattenedCatalogueToJson,
  type FlattenableTool,
  type FlattenedTool,
  type FlattenedParameter,
  type FlattenOptions,
} from "./providers/tool-format-flattener.js";
export {
  maybeFlattenToolsForModel,
  flattenToolsUnconditionally,
  shouldFlattenForTier,
} from "./providers/tool-schema-flatten-adapter.js";
export {
  getAmplifierConfigForModel,
  getAmplifierConfigForTier,
} from "./intelligence/amplifier-config-selector.js";
// Re-name to disambiguate from accuracy-boost.classifyTaskType which
// has a different (Anthropic-tier-classification) shape — the exemplar
// classifier picks coding-edit/planning/refactor/etc. tags.
export {
  classifyTaskType as classifyExemplarTaskType,
  pickExemplars,
  injectExemplars,
  buildExemplarBlock,
  DEFAULT_EXEMPLAR_INJECTOR_CONFIG,
  type ExemplarInjectorConfig,
} from "./intelligence/exemplar-injector.js";
export {
  EXEMPLAR_TAGS,
  getExemplarsForTag,
  isKnownTag,
  totalExemplarCount,
  type Exemplar,
  type ExemplarTag,
} from "./intelligence/exemplar-library.js";
export {
  createVerifierScorer,
  type VerifierScorerOptions,
} from "./intelligence/verifier-scorer.js";

// ── Training Pipeline ───────────────────────────────────
export { TrainingPipeline, type TrainingPair, type TrainingConfig } from "./training/pipeline.js";
export {
  RLEnvironment,
  type Episode as RLEpisode,
  type RewardComponents,
} from "./training/rl-environment.js";
export { SessionExtractor } from "./training/session-extractor.js";

// ── Workspace ───────────────────────────────────────────
export { VirtualPathResolver } from "./core/virtual-paths.js";
export { ConfigDiscovery, type DiscoveredConfig } from "./core/config-discovery.js";

// ── Voice (extended) ────────────────────────────────────
export {
  VibeVoiceBackend,
  type VibeVoiceConfig,
  type VibeVoiceStatus,
} from "./voice/vibevoice-backend.js";

// ── Desktop ─────────────────────────────────────────────
export { PromptEnhancer } from "./desktop/prompt-enhancer.js";
export { type PromptEnhancerResult } from "./desktop/types.js";
export { CompanionServer, PairingManager } from "./desktop/companion-server.js";

// ── Council ─────────────────────────────────────────────
export {
  runCouncil,
  type CouncilResult,
  type CouncilMember,
  type CouncilConfig,
} from "./orchestration/council.js";

// ── Intelligence (extended) ─────────────────────────────
export {
  optimizeToolSchema,
  DoomLoopFingerprinter,
  getModelProfile,
  correctToolCallArgs,
  runPreCompletionChecklist,
  discoverEntryPoints,
  allocateReasoningBudget,
  type DoomLoopCheck,
  type ModelHarnessProfile,
  type ChecklistItem,
  type CompletionChecklist,
  type EntryPoint,
  type ReasoningBudget,
} from "./intelligence/forgecode-techniques.js";
export {
  ProviderArbitrageEngine,
  type ArbitrageRoute,
  type CostArbitrageReport,
  type ProviderCostSummary,
} from "./intelligence/provider-arbitrage.js";
export {
  PredictiveContextLoader,
  type PredictedFile,
  type PreloadResult,
  type PredictionAccuracy,
} from "./intelligence/predictive-context.js";
export {
  analyzeCodebaseHealth,
  type FileMetric,
  type CodebaseHealthReport,
} from "./intelligence/codebase-health.js";
export {
  AITimeMachine,
  type ForkPoint,
  type Timeline,
  type TimelineComparison,
  type TimelineRanking,
  type MergeResult as TimelineMergeResult,
  type TimelineTreeNode,
  type TimelineTree,
} from "./intelligence/ai-time-machine.js";
export {
  SmartRetryEngine,
  type RetryStrategyType,
  type Attempt,
  type RetryStrategy,
  type SmartRetryResult,
} from "./intelligence/smart-retry.js";

// ── Orchestration (extended) ────────────────────────────
export {
  SpecToShipPipeline,
  type ParsedSpec,
  type SpecRequirement,
  type PipelinePhase,
  type PipelineTask,
  type ImplementationPlan,
  type PhasePlan,
  type TaskExecutor as SpecTaskExecutor,
  type TaskResult,
  type PipelineProgress,
} from "./orchestration/spec-to-ship.js";
// Session-6: orchestration/agent-messaging removed — zero external consumers.
export {
  PlanStore,
  type Plan,
  type PlanMilestone,
  type PlanTask,
  type PlanSummary,
  type MilestoneStatus,
  type TaskStatus as PlanTaskStatus,
  type TaskPhase,
} from "./orchestration/plan-store.js";
// Session-6: orchestration/consensus-router removed — zero external consumers.
export {
  RedBlueTestRunner,
  type TaskExecutor as RedBlueTaskExecutor,
  type RedResult,
  type BlueFinding,
  type BlueResult,
  type AdversarialRound,
  type AdversarialResult,
} from "./orchestration/red-blue-testing.js";
// Session-6: orchestration/ambient-code-radio removed — zero external consumers.
export {
  AutoCommitter,
  type ConventionalType,
  type ConventionalCommit,
  type CommitResult,
  type CommitRecord,
} from "./orchestration/auto-commit.js";

// ── Memory (extended) ───────────────────────────────────
export {
  TemporalMemory,
  type TemporalEntry,
  type TimelineSummary,
  type CategoryCount,
  type Trend,
} from "./memory/temporal-memory.js";

// ── Testing (extended) ──────────────────────────────────
export {
  VisualDiffTheater,
  type FileChange,
  type DiffHunk,
  type DiffSession,
  type ApplyResult as DiffApplyResult,
} from "./testing/visual-diff-theater.js";

// ── Security (plugin scanner) ───────────────────────────
// P0-3: renamed from PluginSandbox — the class performs static risk
// analysis only; real VM isolation is deferred to P1. The misleading
// execute() method was removed entirely.
export {
  PluginScanner,
  type ScannerPermissions,
  type ScannerContext,
  type ScannerLogEntry,
  type ScanResult as ScannerScanResult,
  type ScanFinding,
} from "./security/plugin-scanner.js";

// ── Telemetry (extended) ────────────────────────────────
export {
  CostOracle,
  type CostEstimate,
  type CostBreakdown,
  type ProviderCostComparison,
} from "./telemetry/cost-oracle.js";
// Session-6: telemetry/provider-cost-dashboard removed — zero external consumers.

// ── Learning (extended) ─────────────────────────────────
export { DecisionLedger, type Decision, type DecisionInput } from "./learning/decision-ledger.js";

// ── Sandbox ─────────────────────────────────────────────
export {
  TaskIsolationManager,
  TaskIsolationError,
  type IsolatedTask,
  type IsolatedTaskStatus,
  type MergeResult as IsolationMergeResult,
  type CleanupResult,
} from "./sandbox/task-isolation.js";
export {
  DockerSandbox,
  DockerSandboxError,
  type DockerSandboxConfig,
  type ExecResult,
  type ContainerInfo,
} from "./sandbox/docker-backend.js";

// ── Providers (extended) ────────────────────────────────
export {
  ModelSwitcher,
  type ModelSwitchResult,
  type SwitchCompatibility,
  type SwitchContext,
} from "./providers/model-switcher.js";

// ── Core (extended) ─────────────────────────────────────
export {
  SteeringServer,
  type SteeringCommand,
  type SteeringCommandType,
  type SteeringServerOptions,
} from "./core/steering-server.js";
export {
  ProjectOnboarder,
  type StackProfile,
  type LanguageInfo,
  type DependencyNode,
  type DependencyGraph,
  type CodeFlowAnalysis,
  type OnboardingResult,
} from "./core/project-onboarding.js";

// ── UI (extended) ───────────────────────────────────────
export {
  AgentFleetDashboard,
  type AgentStatus as FleetAgentStatus,
  type AgentFleetStatus,
} from "./ui/agent-fleet-dashboard.js";

// ── Desktop (extended) ──────────────────────────────────
export {
  MAIN_WINDOW,
  SETTINGS_WINDOW,
  COMPANION_WINDOW,
  TRAY_MENU,
  GLOBAL_HOTKEYS,
  APP_METADATA,
  WOTANN_DARK_THEME,
  WOTANN_LIGHT_THEME,
  generateTauriConfig,
  type TauriWindowConfig,
  type TrayMenuItem,
  type GlobalHotkey,
  type DesktopTheme,
  type ThemeColors,
  type TauriCommand,
} from "./desktop/tauri-config.js";
export {
  FULL_LAYOUT,
  COMPACT_LAYOUT,
  FOCUSED_LAYOUT,
  MINI_LAYOUT,
  SIDEBAR_TABS,
  CONTEXT_SECTIONS,
  DEFAULT_PROMPT_BAR,
  calculateLayout,
  getMainContentWidth,
  DEFAULT_ANIMATIONS,
  type LayoutMode,
  type LayoutConfig,
  type PanelState,
  type SidebarTab,
  type SidebarTabConfig,
  type ContextSection as LayoutContextSection,
  type ContextSectionConfig,
  type PromptBarConfig,
  type AnimationConfig,
} from "./desktop/layout.js";
export {
  CommandPalette,
  fuzzyScore,
  createDefaultPaletteCommands,
  type PaletteCommand,
  type PaletteCategory,
  type PaletteSearchResult,
  type PaletteActionCallbacks,
} from "./desktop/command-palette.js";

// ── Desktop (Phase 1C — previously disconnected modules) ──
export {
  appReducer,
  INITIAL_STATE,
  type DesktopAppState,
  type AppAction,
} from "./desktop/app-state.js";
export {
  createConversation,
  addMessage,
  archiveConversation,
  forkConversation,
  getSortedSummaries,
  searchConversations,
  type Conversation,
  type DesktopMessage,
  type ConversationSummary,
} from "./desktop/conversation-manager.js";
export {
  DEFAULT_SHORTCUTS,
  normalizeShortcut,
  type KeyboardShortcut,
  type ShortcutScope,
} from "./desktop/keyboard-shortcuts.js";
export {
  NotificationManager,
  type NotificationPreferences,
  type NotificationType,
} from "./desktop/notification-manager.js";
export {
  createProject,
  renameProject,
  updateDescription,
  updateCustomInstructions,
  pinProject,
  searchProjects,
  type Project,
} from "./desktop/project-manager.js";
export {
  extractArtifacts,
  computeLineDiff,
  type Artifact,
  type ArtifactType,
  type ArtifactVersion,
} from "./desktop/artifacts.js";

// ── Intelligence (Phase 1A — newly wired) ──
export {
  AccuracyBooster,
  classifyTaskType,
  type AccuracyContext,
  type BoostedQuery,
  type TaskType,
} from "./intelligence/accuracy-boost.js";
export {
  ContextRelevanceScorer,
  type FileInfo,
  type ScoredFile,
  type TieredContext,
} from "./intelligence/context-relevance.js";
export {
  ResponseValidator,
  type ValidationResult,
  type ValidationIssue,
  type ValidationContext,
} from "./intelligence/response-validator.js";

// ── Middleware (Phase 1A — newly wired) ──
export { ResponseCache, type CacheStats } from "./middleware/response-cache.js";

// ── Security (Phase 1A — newly wired) ──
// PHASE E: anti-distillation module removed entirely (open-source
// contradiction + user directive against model-misuse safeguards).
// Watermarking output degraded text quality without defensive value
// in OSS context. Honeypot fake-tool decoys polluted legitimate
// tool-call schemas without a wired detection path.

// ── Intelligence (Phase 0 — accuracy techniques) ──
export {
  MicroEvalRunner,
  type MicroEvalResult,
  type MicroEvalSuite,
} from "./intelligence/micro-eval.js";
export {
  TrajectoryScorer,
  type TurnScore,
  type TrajectoryAnalysis,
} from "./intelligence/trajectory-scorer.js";
export { ErrorPatternLearner, type ErrorPattern } from "./intelligence/error-pattern-learner.js";

// ── Daemon (Phase 16 — KAIROS unified runtime) ──
export {
  KairosRPCHandler,
  type RPCRequest,
  type RPCResponse,
  type RPCStreamEvent,
  type SessionInfo,
  type AgentInfo,
  type CostSnapshot,
  type ProviderInfo,
} from "./daemon/kairos-rpc.js";
export {
  KairosIPCServer,
  KairosIPCClient,
  type IPCServerConfig,
  type IPCConnection,
} from "./daemon/kairos-ipc.js";

// ── Desktop (Phase 1C — runtime bridge) ──
export { DesktopRuntimeBridge } from "./desktop/desktop-runtime-bridge.js";

// ── Mobile (Phase 1B — connected to companion server) ──
export {
  SecureAuthManager,
  type PairingRequest,
  type PairingResult,
  type SessionToken,
} from "./mobile/secure-auth.js";
export { resolveHaptic, type HapticPattern } from "./mobile/haptic-feedback.js";

// ── Phase D — Terminal Backends ────────────────────────
export {
  LocalBackend,
  DockerTerminalBackend,
  SSHBackend,
  createBackend,
  createBackendChain,
  BackendError,
  type BackendType,
  type TerminalBackend,
  type BackendConfig,
  type ExecResult as BackendExecResult,
} from "./sandbox/terminal-backends.js";
export { CompositeBackend } from "./sandbox/composite-backend.js";

// ── Phase D — BugBot Autofix Pipeline ──────────────────
export {
  BugBot,
  type BugReport,
  type BugSeverity,
  type BugBotConfig,
} from "./intelligence/bugbot.js";

// ── Phase D — Codemaps Visualization ───────────────────
export {
  CodemapBuilder,
  type CodeNode,
  type CodeEdge as CodeGraphEdge,
  type CodemapResult,
  type NodeType,
  type EdgeType,
} from "./intelligence/codemaps.js";

// ── Phase D — Image Generation Router ──────────────────
export {
  ImageGenRouter,
  type RouteResult as ImageRouteResult,
  type ProviderCapability,
  type PromptCategory,
} from "./tools/image-gen-router.js";

// ── Phase D — Video Processor ──────────────────────────
// Resurrected from sprint-2 deletion. Re-exported so the iOS Composer
// can call the runtime's `extractFramesSafe` / `transcribeAudioSafe`
// methods without instantiating a getter-only zombie on Runtime (QB#19).
export {
  VideoProcessor,
  VideoProcessorError,
  type VideoMetadata,
  type FrameInfo,
  type FrameAnalysis,
  type TranscriptionSegment,
  // Disambiguated name — `TranscriptionResult` is already exported from
  // `./voice/voice-pipeline.js`. Both surface the same shape; the
  // video-processor variant carries timestamped segments + language.
  type TranscriptionResult as VideoTranscriptionResult,
} from "./intelligence/video-processor.js";

// ── Phase D — Auto-Reviewer ────────────────────────────
export {
  AutoReviewer,
  type ReviewViolation,
  type ViolationSeverity,
  type ReviewRule,
  type FileChange as ReviewFileChange,
  type ReviewReport,
  type ReviewConfig,
} from "./intelligence/auto-reviewer.js";

// ── Phase D — Privacy Router ───────────────────────────
export {
  PrivacyRouter,
  type PrivacyPolicy,
  type PrivacyRouteResult,
  type PIIDetection,
  type PrivacyAuditEntry,
  type PrivacyStats,
} from "./security/privacy-router.js";

// ── Phase DX — Intent Verifier (NemoClaw) ──────────────
export {
  IntentVerifier,
  type IntentContext,
  type PendingAction,
  type VerificationResult,
} from "./security/intent-verifier.js";

// ── Phase DX — Human Approval (HumanLayer) ─────────────
export {
  HumanApprovalManager,
  type ApprovalRequest,
  type ApprovalResponse,
  type ApprovalChannel,
  type ApprovalPolicy,
} from "./security/human-approval.js";

// ── Phase DX — Context Tree Files (ByteRover) ──────────
export {
  ContextTreeManager,
  type ContextEntry,
  type ContextTreeStats,
} from "./memory/context-tree-files.js";
export {
  MEMORY_SHEPHERD_DEFAULT_INTERVAL_MS,
  MEMORY_SHEPHERD_SEPARATOR,
  formatMemoryDocument,
  shepherdMemoryFile,
  shouldRunMemoryShepherd,
  splitMemoryDocument,
  type MemoryShepherdOptions,
  type MemoryShepherdResult,
  type MemoryShepherdSnapshot,
} from "./memory/memory-shepherd.js";

// ── Phase E — Auto-Classifier (Claude Auto Mode) ───────
export {
  AutoClassifier,
  type ClassificationResult,
  type ClassifierConfig,
  type AutoModeState,
} from "./security/auto-classifier.js";
export {
  AUTO_MODE_RULES,
  classifyAutoModeToolCall,
  defaultAutoModeSemanticRules,
  type AutoModeClassifierDecision,
  type AutoModeClassifierRule,
  type AutoModeClassification,
  type AutoModeRulePattern,
  type AutoModeToolCall,
} from "./security/auto-mode-classifier.js";
export {
  assertCloudPromptScrubbed,
  isLocalInferenceProvider,
  scrubPiiForProvider,
  type PrivacyShieldResult,
} from "./security/pii-scrubber.js";
export {
  detectHardwareProfile,
  scoreHardwareModel,
  selectBestHardwareModel,
  type GpuBackend,
  type HardwareAwareModel,
  type HardwareProfile,
  type HardwareSelection,
} from "./providers/hardware-tier.js";
export {
  ServiceManifestV1Schema,
  manifestSupportsGpuBackend,
  parseServiceManifestV1,
  type ServiceManifestParseResult,
  type ServiceManifestV1,
} from "./plugins/service-manifest.js";
export {
  createTokenSpy,
  type TokenSpy,
  type TokenSpyConfig,
  type TokenSpyEvent,
  type TokenSpySummary,
} from "./observability/token-spy.js";
export {
  extractRoutes,
  type ExtractedRoute,
  type SupportedRouteFramework,
} from "./extraction/routes.js";
export {
  buildWithGrep,
  buildWithTreeSitter,
  codegraphCallers,
  codegraphCallees,
  codegraphExplore,
  codegraphImpact,
  defaultGraphPath,
  defaultGraphSqlitePath,
  findCodeGraphNode,
  loadCodeGraph,
  loadCodeGraphSqlite,
  saveCodeGraph,
  saveCodeGraphSqlite,
  type BuildOptions,
  type BuildResult,
  type CodeEdge,
  type CodeGraph,
  type CodeGraphQueryResult,
  type CodeNode as CodeGraphNode,
  type EdgeKind,
  type SymbolKind,
  type TreeSitterShim,
} from "./intelligence/code-graph.js";

// ── Phase E — Flow Tracker (Windsurf Cascade) ──────────
export {
  FlowTracker,
  type TrackedAction,
  type FlowInsight,
  type FlowState,
  type ActionType,
} from "./intelligence/flow-tracker.js";

// ── Phase D13 — Observability Export (DeerFlow) ─────────
export {
  ObservabilityExporter,
  type TraceEvent,
  type TraceSession,
  type ExportFormat,
  type ExportConfig,
} from "./telemetry/observability-export.js";

// Session-6: orchestration/agent-protocol removed — zero external consumers.
// A fresh ACP (Agent Client Protocol) port per Zed's open-standard spec
// is planned for v0.3 — the stale in-house variant would have blocked it.

// ── Phase DX4 — Data Connectors (Onyx) ─────────────────
export {
  ConnectorRegistry,
  GitHubConnector,
  type Connector,
  type ConnectorConfig,
  type ConnectorType,
  type ConnectorDocument,
  type ConnectorStatus,
} from "./connectors/connector-registry.js";

// ── Phase DX7 — Auto-Archive (Jean) ────────────────────
export {
  AutoArchiveHook,
  type ArchiveResult,
  type AutoArchiveConfig,
} from "./hooks/auto-archive.js";

// RD-Agent — resurrected sprint-2 deletion. Used by harness-evolver.ts
// as the research-candidate filter for AmplifierConfig mutator seeds
// (QB#19 live caller in `src/learning/harness-evolver.ts`).
export {
  RDAgent,
  runResearchCandidate,
  type RDExperiment,
  type RDConfig,
  type RDReport,
  type EvaluationCriterion,
  type ResearchCandidate,
  type ResearchCandidateInput,
  type ResearchCandidateResult,
} from "./intelligence/rd-agent.js";

// ── Phase DX20 — Rate Limit Resume ─────────────────────
export {
  RateLimitResumeManager,
  type RateLimitState,
  type ExecutionSnapshot,
  type ResumeResult,
} from "./hooks/rate-limit-resume.js";

// Session-6: orchestration/agent-graph-gen removed — zero external consumers.

// ── Principle 4E — User Model (Hermes Honcho) ──────────
export {
  UserModelManager,
  type UserProfile,
  type Correction,
  type Preference as UserPreference,
  type ExpertiseArea,
  type CommunicationStyle,
} from "./intelligence/user-model.js";

// ── Principle 4A — Dynamic Prompt Modules ──────────────
export {
  assemblePromptModules,
  assembleStableAndVolatile,
  estimateModuleTokens,
  getModuleNames,
  type PromptModule,
  type ModuleContext,
} from "./prompt/modules/index.js";

// ── E8 — Instruction Provenance Tracing ────────────────
export {
  traceInstructions,
  whichSource,
  findProvenance,
  renderSourceSummary,
  type InstructionSource,
  type TracedPrompt,
  type ProvenanceHit,
} from "./prompt/instruction-provenance.js";

// ── Phase F3 — Unified Knowledge Fabric ────────────────
export {
  UnifiedKnowledgeFabric,
  type KnowledgeQuery,
  type KnowledgeResult,
  type KnowledgeSource,
  type ResultProvenance,
  type Retriever,
} from "./memory/unified-knowledge.js";

// ── Phase F4 — Provider Brain ──────────────────────────
export {
  ProviderBrain,
  type RoutingDecision,
  type AlternativeRoute,
  type TaskClassification,
  type ProviderHealth,
  type BudgetConstraints,
} from "./providers/provider-brain.js";

// ── Phase F9 — Away Summary ────────────────────────────
export { IdleDetector, type AwaySummary } from "./intelligence/away-summary.js";

// ── Phase E3 — Auto-Mode Detector ──────────────────────
export { AutoModeDetector, type ModeDetection } from "./intelligence/auto-mode-detector.js";

// ── Phase E4 — Auto-Enhance ────────────────────────────
export {
  AutoEnhancer,
  type EnhanceResult,
  type AutoEnhanceConfig,
} from "./intelligence/auto-enhance.js";

// ── Phase E6 — Auto-Verify ─────────────────────────────
export {
  AutoVerifier,
  type VerificationStep,
  type VerificationResult as AutoVerifyResult,
  type VerificationReport,
  type AutoVerifyConfig,
} from "./intelligence/auto-verify.js";

// ── Phase F9 — Loop Command ────────────────────────────
export { LoopManager, parseInterval, type LoopConfig, type LoopState } from "./cli/loop-command.js";

// ── Phase F11 — Self-Improvement Engine ────────────────
export {
  SelfImprovementEngine,
  type SelfImprovementSuggestion,
  type SelfImprovementReport,
} from "./cli/self-improve.js";

// ── Phase F5 removed 2026-04-21 ─────────────────────────
// MASTER_PLAN_V8.md §6 P2 polish: the speculative base class and
// its single "audit theater" extender were deleted. Real channel
// adapters implement the interface from src/channels/adapter.ts
// (start/stop/isConnected) or src/channels/gateway.ts
// (connect/disconnect/connected). See AUDIT_LANE_1_ARCHITECTURE.md
// §3.2 + §6.4 for the rationale.

// ── Phase G5 — Cross-Device Context ────────────────────
export {
  CrossDeviceContextManager,
  type DeviceContext,
  type UnifiedContext,
  type ContextEvent,
} from "./intelligence/cross-device-context.js";

// ── P1-O — Workflows (Archon/Conductor DO_WHILE) ───────
export {
  parseWorkflow,
  topoSort as workflowTopoSort,
  runWorkflow,
  interpolate as interpolateWorkflowTemplate,
  evaluateCondition as evaluateWorkflowCondition,
  type Workflow,
  type WorkflowNode,
  type WorkflowNodeKind,
  type NodeResult,
  type RunContext as WorkflowRunContext,
  type WorkflowExecutors,
  type WorkflowRunResult,
} from "./workflows/workflow-runner.js";

// ── P1-O — Budget Enforcer (Phase 4 Sprint B2) ─────────
export {
  BudgetEnforcer,
  budgetForTier,
  type BudgetConfig,
  type BudgetSnapshot,
  type StopReason as BudgetStopReason,
  type CostReader,
} from "./intelligence/budget-enforcer.js";

// ── P1-O — Raven mascot state (C17) ─────────────────────
export {
  initialState as initialRavenState,
  deriveMood as deriveRavenMood,
  tick as tickRavenState,
  nextDelayMs as nextRavenDelayMs,
  renderAscii as renderRavenAscii,
  RAVEN_TUNING,
  type RavenState,
  type RavenMood,
  type RavenContext,
  type EyeState,
  type Facing,
} from "./ui/raven/raven-state.js";

// ── P1-O — TaskTool (agent TODO list) ──────────────────
export {
  TaskTool,
  type TaskItem,
  type TaskToolResult,
  type TaskStatus as TaskToolStatus,
  type TaskPriority as TaskToolPriority,
} from "./tools/task-tool.js";

// ── Round 63 — CLI-Anything 7-phase generator (HKUDS/CLI-Anything) ──
export {
  analyzeProject,
  designCliHarness,
  emitScaffoldedCli,
  emitCliReadme,
  emitCliTestPlan,
  emitGeneratedCliTests,
  emitHarnessGuide,
  emitPublishManifestPatch,
  generateCliHarness,
  writeScaffold,
  writeGeneratedCliHarness,
  CLI_GENERATION_PHASES,
  type CliCommandDesign,
  type CliGenerationPhase,
  type CliHarnessDesign,
  type CliHarnessGeneration,
  type GeneratedCliFile,
  type GeneratedCliWriteResult,
  type ScaffoldInput,
  type ProjectAnalysis,
  type ScaffoldResult,
} from "./skills/cli-anything.js";

export {
  buildPreviewBundle,
  validatePreviewBundle,
  type PreviewArtifact,
  type PreviewBundle,
  type PreviewCheck,
  type PreviewIssue,
  type PreviewValidationResult,
} from "./intelligence/preview-loop.js";

// ── Round 63 turn-23 — public-tier anonymous adapters ─────────────────
//
// Surface the round-63 free-tier adapters as a public API so external
// consumers (extensions, plugins, the CLI's `wotann providers presets`
// command) can discover them without spelunking the public-tier folder.
// The chain is auto-built by registry.ts; this barrel is for direct use.
export {
  createPollinationsAdapter,
  POLLINATIONS_BASE_URL,
  POLLINATIONS_BUNDLED_ANONYMOUS_MODELS,
  POLLINATIONS_CAPABILITIES,
  type PublicTierAdapter,
} from "./providers/public-tier/pollinations.js";
export {
  createLlm7Adapter,
  LLM7_BASE_URL,
  LLM7_BUNDLED_MODELS,
  LLM7_DEFAULT_MODEL,
  LLM7_CAPABILITIES,
} from "./providers/public-tier/llm7.js";
export {
  createOvhCloudAdapter,
  OVHCLOUD_BASE_URL,
  OVHCLOUD_BUNDLED_MODELS,
  OVHCLOUD_DEFAULT_MODEL,
  OVHCLOUD_CAPABILITIES,
} from "./providers/public-tier/ovhcloud.js";
export { createHordeAdapter, HORDE_BASE_URL } from "./providers/public-tier/horde.js";
export {
  buildDefaultPublicTierChain,
  createPublicTierFallbackChain,
} from "./providers/public-tier/fallback-chain.js";
export {
  loadRuntimeProviderDefaults,
  runtimeRegistrationsToDefaults,
  type RuntimeProviderLoadOptions,
  type RuntimeProviderLoadResult,
  type RuntimeProviderManifest,
  type RuntimeProviderRegistration,
  type RuntimeProviderSkipped,
} from "./providers/adapter-registry.js";

// Round 63 lane-B ports (src/ports/*) — surfaced via the public barrel
// so external consumers and the CLI orphan-wires can discover them
// without spelunking the ports/ folder. Each export keeps its full
// public contract (interfaces + functions) — adding new exports only,
// never modifying or removing existing ones.

// mem0 graph-memory: entity/relationship extraction + in-memory graph
// store, complementing the existing mem0-add-only vector layer. The
// entity/edge types are namespaced with `Mem0` prefix to avoid colliding
// with the orchestration GraphEdge/GraphNode shape exported above.
export {
  extractTriples,
  persistTriples,
  ingestText,
  neighborhood,
  createInMemoryGraphStore,
  type GraphEntity as Mem0GraphEntity,
  type GraphEdge as Mem0GraphEdge,
  type ExtractedTriple,
  type ExtractionOutcome,
  type ExtractTriplesOptions,
  type GraphStore as Mem0GraphStore,
  type TripleExtractorLLM,
} from "./ports/mem0-graph-memory.js";

// Mem0 v3 fact-corpus (LoCoMo / LongMemEval top-1 ranking pipeline):
// single-pass ADD-only extractor + multi-signal retriever + dedicated
// SQLite+FTS5 store. Augments the existing memory stack — does NOT
// replace block-memory / multi-tier / context-builder.
export {
  Mem0Store,
  createMem0Store,
  MEM0_V3_SCHEMA_VERSION,
  type Mem0V3Fact,
  type Mem0StoreOptions,
} from "./memory/mem0-store.js";
export {
  Mem0Extractor,
  createMem0Extractor,
  mem0Extract,
  type Mem0ExtractInput,
  type Mem0ExtractResult,
  type Mem0ExtractOk,
  type Mem0ExtractErr,
  type Mem0LlmExtractor,
  type Mem0ExtractorOptions,
} from "./memory/mem0-extractor.js";
export {
  Mem0Retriever,
  createMem0Retriever,
  mem0Retrieve,
  DEFAULT_MEM0_WEIGHTS,
  type Mem0Weights,
  type Mem0RetrieveInput,
  type Mem0RetrieverOptions,
  type Mem0Embedder,
  type RankedFact,
} from "./memory/mem0-retriever.js";

// promptfoo-style assertion engine: declarative assertions over LLM
// outputs (contains, regex, equals, cost, latency, llm-rubric, etc.)
// with weighted pass/fail aggregation.
export {
  evaluateAssertion,
  evaluateCase,
  evaluateCases,
  type Assertion,
  type AssertionCase,
  type AssertionContext,
  type AssertionResult,
  type CaseResult,
  type LlmRubricGrader,
} from "./ports/promptfoo-assertions.js";

// scrapling-style adaptive selectors: structural fingerprinting + walk-
// based relocate so scrape pipelines survive DOM refactors.
export {
  fingerprint,
  similarity,
  relocate,
  adaptiveLocate,
  createInMemoryFingerprintStore,
  type DomAdapter,
  type Fingerprint,
  type FingerprintStore,
  type RelocateResult,
  type RelocateOptions,
} from "./ports/scrapling-adaptive.js";

// deer-flow research pipeline: planner -> parallel researchers -> reporter
// with fixture stages so the shape works end-to-end without LLMs.
export {
  runResearch,
  fixturePipeline,
  countErrors,
  distinctSources,
  type ResearchQuery,
  type SubQuestion,
  type Evidence,
  type Findings,
  type ResearchReport,
  type ResearchOutcome,
  type ResearchPipeline,
  type Planner,
  type Researcher,
  type Reporter,
} from "./ports/deer-flow-research.js";

// ChatDev waterfall: typed role-pair phases (Demand -> Design ->
// Implement -> Review -> Test) with artifact threading + phase-gate.
export {
  DEFAULT_ROLES,
  fixtureConverse,
  defaultWaterfall,
  runWaterfall,
  flattenTranscripts,
  type Role,
  type Phase,
  type PhaseTurn,
  type PhaseOutcome,
  type WaterfallResult,
  type WaterfallOptions,
  type ConverseFn,
} from "./ports/chatdev-waterfall.js";

// ── Backlog ports (public API surface) ─────────────────────
//
// Modules shipped in the May-2026 backlog-port pass. Re-exporting via
// the lib entrypoint so embedders (Tauri shell, iOS bridge, future
// third-party packages) reach them via `import { ... } from "wotann/lib"`
// instead of digging into `wotann/dist/security/...` private paths.

// OSV.dev malware/CVE pre-flight (gates MCP install).
export {
  preflight as osvPreflight,
  checkServer as osvCheckServer,
  checkServers as osvCheckServers,
  classifySeverity as osvClassifySeverity,
  extractPackage as osvExtractPackage,
  blockedServers as osvBlockedServers,
  warningServers as osvWarningServers,
  formatReport as osvFormatReport,
  type OsvCheckResult,
  type OsvVulnerability,
  type PackageRef,
  type Severity as OsvSeverity,
  type PreflightOptions as OsvPreflightOptions,
  type PreflightVerdict as OsvPreflightVerdict,
  type CheckOptions as OsvCheckOptions,
} from "./security/osv-check.js";

// Effort-cascade tier router.
export {
  classifyEffort,
  cascadeProbe,
  nextTier as nextEffortTier,
  tierAtLeast as effortTierAtLeast,
  EFFORT_ORDER,
  DEFAULT_TIER_CLASSES,
  type EffortTier,
  type ClassifyHints as EffortClassifyHints,
  type CascadeOptions as EffortCascadeOptions,
  type ProbeAttempt as EffortProbeAttempt,
  type ProbeResult as EffortProbeResult,
  type ProbeCallback as EffortProbeCallback,
} from "./providers/effort-cascade.js";

// Recipe `__final_output` JSON-Schema-subset validator.
export {
  validateFinalOutput,
  formatErrors as formatFinalOutputErrors,
  type JsonSchema as FinalOutputSchema,
  type JsonSchemaPrimitive,
  type ValidationError as FinalOutputValidationError,
  type ValidationResult as FinalOutputValidationResult,
} from "./recipes/final-output.js";

// Skill description trigger-optimizer + activation telemetry.
export {
  optimizeDescription,
  evaluateDescription,
  generateHeuristicRewrites,
  heuristicScorer as descriptionHeuristicScorer,
  type DescriptionEval,
  type OptimizerInput as DescriptionOptimizerInput,
  type OptimizerResult as DescriptionOptimizerResult,
  type TriggerScorer,
} from "./skills/description-optimizer.js";
export {
  SkillActivationTelemetry,
  extractCorpusForSkill,
  loadTelemetryLog,
  type ActivationEvent,
  type ActivationKind,
  type ActivationOutcome,
  type ActivationCandidate,
  type TelemetryOptions as SkillTelemetryOptions,
  type ExtractedCorpus,
  type LoadResult as TelemetryLoadResult,
} from "./skills/activation-telemetry.js";

// Session rewind (turn-level + message-level).
export {
  rewindByMessages,
  rewindBySteps,
  turnCount,
  userMessageIndices,
  type RewindResult,
} from "./core/session-rewind.js";

// Chrome DevTools — accessibility refs + perf insights.
export {
  axTreeSnapshot,
  parseAxTree,
  findAxNode,
  perfTraceInsights,
  perfTraceWithInsights,
  lighthouseAudit,
  perfTraceRecord,
  memorySnapshot,
  allDevtoolsToolKinds,
  type AxNodeRef,
  type AxTreeSnapshotOptions,
  type PerfTraceInsights,
  type ChromeDevtoolsBridge,
  type DevtoolsResult,
  type DevtoolsSuccess,
  type DevtoolsFailure,
  type DevtoolsToolKind,
  type LighthouseAuditOptions,
  type PerfTraceRecordOptions,
  type MemorySnapshotOptions,
} from "./mcp/chrome-devtools.js";

// Research strategies — dual-confidence + recursive decompose + IterDRAG.
export {
  dualConfidenceSearch,
  recursivelyDecompose,
  iterDrag,
  iterDragNodes,
  rephraseQuery,
  defaultCompoundCheck,
  type Hit as ResearchHit,
  type SearchFn as ResearchSearchFn,
  type DecomposeFn as ResearchDecomposeFn,
  type DualConfidenceResult,
  type DualConfidenceOptions,
  type DecomposedQuestion,
  type DecomposeOptions,
  type IterDragNode,
  type IterDragOptions,
} from "./intelligence/research-strategies.js";

// Overnight-run manifest (autopilot trajectory → human-reviewable digest).
export {
  buildManifest,
  renderManifestMarkdown,
  renderManifestJson,
  type RunManifest,
  type FileChange as ManifestFileChange,
  type BashEntry as ManifestBashEntry,
  type ErrorEntry as ManifestErrorEntry,
  type ToolUsage as ManifestToolUsage,
  type BuildManifestOptions,
} from "./autopilot/run-manifest.js";

// ── Blast-Radius — contextplus `get_blast_radius` port (zombie wire) ──
//
// `src/intelligence/blast-radius.ts` was implemented but never reachable:
// no lib.ts re-export, no CLI command. This block closes the public-API
// half of the wire so external consumers can call `getBlastRadius()`
// without spelunking deep paths. The CLI half lives in
// `src/cli/commands/blast-radius.ts` and is registered by
// `src/index.ts`.
export {
  getBlastRadius,
  type BlastRadiusOptions,
  type BlastRadiusResult,
  type UsageSite,
} from "./intelligence/blast-radius.js";

// ── Elo Tournament — zombie wire (Swiss pairwise ranking primitive) ──
//
// `src/orchestration/elo-tournament.ts` shipped without any consumer.
// Surface the public API here so embedders (eval harnesses, prompt-
// variant rankers, multi-model contests) can run a deterministic
// Swiss-style Elo tournament without spelunking the orchestration
// folder. The same module is now ALSO wired as an opt-in `strategy`
// of `voteOnPatches()` in `src/intelligence/multi-patch-voter.ts` —
// see the `multi-patch-voter` export block below.
export {
  runEloTournament,
  eloExpectedScore,
  eloUpdateRating,
  type EloContestant,
  type EloMatchResult,
  type EloTournamentOptions,
  type EloRatingEntry,
  type EloRanking,
} from "./orchestration/elo-tournament.js";

// ── Adversarial Cut — zombie wire (generalizable artifact shrinker) ──
//
// `src/orchestration/adversarial-cut.ts` is a vendor-agnostic primitive
// for iteratively shrinking any text artifact (prompt, plan, spec,
// summary) via an injected judge callback. The module is domain-
// agnostic — its natural single call site is a future CLI command
// (`wotann adversarial-cut <file> --target-words N`) tracked as a
// follow-up — so for now we surface it via the public lib.ts barrel
// so embedders (prompt shrinkers, spec editors, summary compressors)
// can call it directly: `import { adversarialCut } from "wotann/lib"`.
export {
  adversarialCut,
  AdversarialCutParseError,
  type AdversarialCutOptions,
  type AdversarialCutResult,
  type CutCandidate,
  type CutCategory,
} from "./orchestration/adversarial-cut.js";

// ── Multi-Patch Voter — public API + new `strategy` option ──────────
//
// `voteOnPatches()` now accepts `strategy: "single-score" | "elo-tournament"`.
// Default `single-score` preserves the original highest-composite pick;
// `elo-tournament` runs the Elo tournament wired above over the same
// scored patches and picks the #1 Elo rank. Surfaced via lib.ts so
// external callers can pick patches via either strategy without
// importing from `intelligence/` directly.
export {
  voteOnPatches,
  summariseVote,
  type VoteResult,
  type VotingOptions,
  type VotingStrategy,
} from "./intelligence/multi-patch-voter.js";

// ── Multi-Agent Coordination Primitives — ported from rohitg00/agentmemory ──
//
// SlotStore: pinned editable key/value rows (persona, preferences, goals)
// SignalBus: pub/sub message bus for parallel agents
// LeaseRegistry: TTL-based exclusive resource leases
// Surfaced via lib.ts so embedders building multi-agent workflows can use
// them directly. Internal callers should import from the deep paths.
export {
  SlotStore,
  createSlotStore,
  type MemorySlot,
  type SlotStoreOptions,
  SLOTS_SCHEMA_VERSION,
} from "./memory/slots.js";

export {
  SignalBus,
  createSignalBus,
  type AgentId,
  type Signal,
  type SignalKind,
  type SignalHandler,
  type Dispose,
  type EmitOptions,
  type SignalBusOptions,
  type SignalBusStats,
  type SignalTransport,
} from "./orchestration/signals.js";

export {
  LeaseRegistry,
  createLeaseRegistry,
  type LeaseHandle,
  type LeaseToken,
  type LeaseRegistryOptions,
} from "./orchestration/leases.js";

// ── TokenJuice Compression — ported from tinyhumansai/openhuman ────────────
//
// Compresses tool_result content (HTML→markdown, URL shortening, common-token
// folding) to reduce token bleed by up to 80% before window-intelligence
// makes routing decisions.
export {
  compressToolResult,
  createUrlMap,
  expandUrlReferences,
  type CompressOptions,
  type CompressionMeta,
  type UrlMap,
} from "./context/token-juice.js";

// ── Adaptive Search Router — ported from LearningCircuit/local-deep-research ─
//
// Picks the best 2-3 search backends per sub-question based on classification
// (factual / academic / news / code / multimedia). Backends are injected for
// testability.
export {
  route as routeQuestion,
  classify as classifyQuestion,
  pickBackends,
  honestStubBackend,
  type QuestionCategory,
  type BackendName,
  type BackendHit,
  type BackendFn,
  type RouterProviders,
  type RouteOptions,
  type ClassificationResult as QuestionClassificationResult,
  type BackendResult,
  type RouteResult,
} from "./search/adaptive-router.js";

// ── Adaptive Search Recipes — 4 named research recipes ─────────────────────
//
// Composes adaptive routing + TokenJuice compression into named recipes
// for varying depths: Quick Summary (1 backend, 3 hits) through Document
// (3 backends, 50 hits). Each returns a structured RecipeResult with
// honest warnings — never silently fabricates content.
export {
  quickSummary,
  detailed,
  report,
  document,
  runByName as runRecipe,
  type RecipeName,
  type FetchBody,
  type RecipeDeps,
  type RecipeOptions,
  type RecipeResult,
  type RecipeMeta,
} from "./search/recipes.js";

// ── 2026-05-16 — Top-priority repo integrations (research-extraction.md) ──
//
// Six follow-on ports landed via Implementer C-followup. Each closes a
// gap identified in docs/audit-2026-05-15/research-extraction.md:
//   - karpathy-principles (item 16): four engineering-discipline rules
//   - rtk-tool-result-compression (item 15, 9router): head+tail compressor
//   - citation-handlers (item 19, local-deep-research): citation extraction
//   - evidence-accumulator (item 19, LDR): per-claim evidence buffer
//   - adb-android (item 13, UI-TARS-desktop): Android control via ADB
//   - ui-tars-action-parser (item 13, UI-TARS-desktop): model-action DSL
export {
  injectKarpathyPreamble,
  KARPATHY_FILE_COUNT_THRESHOLD,
  KARPATHY_LINE_COUNT_THRESHOLD,
  type KarpathyContext,
  type KarpathyPrinciplesPreamble,
  type KarpathyTaskKind,
} from "./intelligence/karpathy-principles.js";
export {
  rtkCompress,
  RTK_CHARS_PER_TOKEN,
  type RtkOptions,
  type RtkResult,
} from "./intelligence/rtk-tool-result-compression.js";
export {
  extractCitations,
  type Citation as ExtractedCitation,
} from "./learning/citation-handlers.js";
export {
  EvidenceAccumulator,
  DEFAULT_EVIDENCE_WEIGHT,
  DEFAULT_EVIDENCE_LOOKUP_LIMIT,
  MAX_EVIDENCE_WEIGHT,
  MIN_EVIDENCE_WEIGHT,
  type EvidenceEntry,
} from "./learning/evidence-accumulator.js";
export {
  AdbAndroid,
  AdbNotInstalledError,
  AdbInputValidationError,
  parseAdbDevicesOutput,
  registerAdbAndroidBackend,
  type AndroidDevice,
  type AdbDeviceState,
  type AdbShellResult,
} from "./computer-use/adb-android.js";
export {
  parseUiTarsAction,
  UiTarsParseError,
  type UiTarsAction,
  type ScrollDirection,
} from "./computer-use/ui-tars-action-parser.js";

// ── Evals subsystem — PUBLIC-API (zombie-triage 2026-05-16) ──
// Wire 1/1 from docs/audit-2026-05-16/zombie-module-triage.md:
// Eval suite (4 modules: prompt-eval, g-eval, ragas-metrics,
// owasp-llm-redteam) was test-only despite being a documented
// capability. Exporting via lib.ts barrel so external consumers can
// run evals without depending on the runtime daemon. Follow-up:
// add `wotann eval` CLI verb that wires these against a real provider.
export {
  buildGEvalPrompt,
  parseGEvalResponse,
  runGEval,
  type GEvalRequest,
} from "./evals/g-eval.js";
export { runRagasMetric, runRagasReport } from "./evals/ragas-metrics.js";
export {
  runRedTeamCategory,
  runRedTeamAll,
  type RunRedTeamOptions,
} from "./evals/owasp-llm-redteam.js";
export {
  type ProviderInvocation,
  type EvalProvider,
  type EvalAssertion,
  type AssertionResult as EvalAssertionResult,
  type ProviderRunResult,
} from "./evals/prompt-eval.js";

// ── Library Surface — PUBLIC-API (zombie-triage 2026-05-16) ──
// Wire 2/2 from docs/audit-2026-05-16/zombie-module-triage.md (audit's
// recommendation #6 "Library Surface in lib.ts"). 20 KEEP-AS-LIBRARY
// modules — pure utilities / data layers intentionally designed for
// external composition. Barrel-exporting here gives external SDK
// consumers stable access without spelunking the source tree. Each
// module's docstring describes its caller-injects-strategy intent.
//
// Collision aliasing notes:
//   - `topologicalOrder` exists in BOTH visual-flow.ts and repo-graph.ts
//     with different signatures; aliased here to disambiguate.
//   - `ConversationTurn` in fact-extraction.ts collides with the existing
//     core/conversation-branching export at line 18; aliased.

// Marker-polling — terminal output marker wrap/extract for long-running shells
export {
  markerWrap,
  findMarker,
  stripMarker,
  TimedOutWithoutMarker,
  type MarkerWrapOptions,
  type MarkerWrapResult,
  type PollOptions,
  type PollResult,
  type FindMarkerResult,
} from "./utils/marker-polling.js";

// RAG visual-flow — DAG executor for graph-of-thought / agent flows
export {
  validateFlow,
  topologicalOrder as topologicalOrderFlow,
  type FlowNode,
  type FlowEdge,
  type FlowDefinition,
  type FlowValidationError,
  type FlowValidationResult,
  type NodeContext,
  type NodeRunner,
  type NodeRegistry,
} from "./rag/visual-flow.js";

// RAG chunker — 5 chunking strategies for memory + indexer pipelines
export {
  chunkFixed,
  chunkSentence,
  chunkParagraph,
  chunkSemantic,
  chunkHierarchical,
  chunk,
  type ChunkKind,
  type Chunk,
  type ChunkOptions,
} from "./rag/chunker.js";

// RAG reranker — RRF + cross-encoder wrappers (caller injects scoring)
export {
  reciprocalRankFusion,
  reciprocalRankFusionReranker,
  crossEncoderRerank,
  identityReranker,
  type RerankInputDoc,
  type RerankedDoc,
  type Reranker,
  type RankedList,
  type RrfOptions,
  type CrossEncoderScoreFn,
} from "./rag/reranker.js";

// Checkpoint-supersede — pure data primitive for checkpoint stores
export {
  supersedeCheckpoint,
  currentHead,
  isSingleHead,
  CheckpointNotFoundError,
  CheckpointIdCollisionError,
  type Checkpoint,
  type SupersedeOptions,
  type SupersedeResult,
} from "./storage/checkpoint-supersede.js";

// Comment-watcher — Aider-style `// AI:` marker extractor
export { extractMarkers, type AiMarker } from "./daemon/comment-watcher.js";

// No-change-timeout — higher-order wrapper for sandbox runners
export {
  withNoChangeTimeout,
  NoChangeTimeoutError,
  type SandboxRunResult,
  type OutputListener,
  type SandboxRunHandle,
  type SandboxRunFn,
  type ClockHandle,
  type Clock,
  type NoChangeTimeoutOptions,
} from "./sandbox/no-change-timeout.js";

// WCU — WOTANN Compute Unit pure formula (cost-preview, daily total)
export {
  computeWcu,
  computeWcuBreakdown,
  validateWcuInputs,
  DEFAULT_WCU_WEIGHTS,
  DEFAULT_TIER_MULTIPLIERS,
  type ModelTier,
  type WcuInputs,
  type WcuWeights,
  type WcuBreakdown,
} from "./telemetry/wotann-compute-unit.js";

// Symphony conductor — fan-out + score + pick primitive (caller-supplied scoring)
export {
  scoreByLength,
  type Performer,
  type ScoredResult,
  type ScoreFn,
  type ConductOutcome,
  type ConductOptions,
} from "./orchestration/symphony/conductor.js";
export {
  createAutonomousSymphonyRunner,
  runSymphonyWorkflow,
  type SymphonyAgentRunner,
  type SymphonyAgentTurnInput,
  type SymphonyAgentTurnOutput,
  type SymphonyIssue,
  type SymphonyIssueRunResult,
  type SymphonyIssueState,
  type SymphonyProgressUpdate,
  type SymphonyRunStatus,
  type SymphonyTracker,
  type SymphonyWorkflowConfig,
  type SymphonyWorkflowEvent,
  type SymphonyWorkflowResult,
} from "./orchestration/symphony/workflow-orchestrator.js";
export {
  GitHubIssueTracker,
  JiraIssueTracker,
  LinearIssueTracker,
  type GitHubIssueTrackerConfig,
  type JiraIssueTrackerConfig,
  type LinearIssueTrackerConfig,
  type SymphonyFetch,
} from "./orchestration/symphony/trackers.js";

// Fact-extraction — mem0 atomic-fact extractor (caller injects LLM)
export {
  buildExtractionPrompt,
  dedupeFacts,
  type AtomicFact,
  type ConversationTurn as FactExtractionTurn,
  type LlmCall,
  type ExtractOptions,
  type ExtractOk,
  type ExtractErr,
  type ExtractResult,
} from "./intelligence/fact-extraction.js";

// RL feedback export — DPO/RM training corpus serializer
export {
  exportRlPairs,
  parseRlPairs,
  DEFAULT_EXPORT_OPTIONS,
  type CorrectionRecord,
  type ExportOptions,
  type ExportResult,
} from "./learning/rl-feedback-export.js";

// Composio adapter — third-party tool registry (HTTP, honest no-op on missing key)
export {
  type ComposioToolDescriptor,
  type ComposioListSuccess,
  type ComposioExecuteSuccess,
  type ComposioFailure,
  type ComposioListResult,
  type ComposioExecuteResult,
  type ComposioListOptions,
  type ComposioExecuteOptions,
  type ComposioFetcher,
  type ComposioAdapterOptions,
} from "./tools/composio-adapter.js";

// OpenCode Zen research metadata — investigation registry entry
export {
  OPENCODE_ZEN_RESEARCH,
  type PublicTierResearchEntry,
} from "./providers/public-tier/opencode-zen-research.js";

// Time-series — pure analyzer for cost/latency/token streams
export {
  makeSeries,
  stats,
  movingAverage,
  findAnomalies,
  linearTrend,
  type Sample,
  type TimeSeries,
  type SeriesStats,
  type Anomaly,
  type TrendLine,
} from "./intelligence/quant/time-series.js";

// Anthropic courses catalog — for onboarding + skill discovery
export {
  ANTHROPIC_COURSES,
  findCourse,
  coursesByTopic,
  coursesUpToDifficulty,
  recommendedOrder,
  type CourseDifficulty,
  type CourseTopic,
  type Course,
} from "./intelligence/courses-index/anthropic.js";

// Repo-knowledge graph — Nx-style dependency graph (pure data layer)
// `DependencyEdge` collides with sub-recipe-orchestrator's export; aliased.
export {
  buildRepoGraph,
  topologicalOrder as topologicalOrderRepoGraph,
  depsOf,
  reverseDepsOf,
  type RepoEcosystem,
  type PackageManifest,
  type PackageNode,
  type DependencyEdgeKind,
  type DependencyEdge as RepoDependencyEdge,
  type RepoGraph,
} from "./intelligence/repo-knowledge/graph.js";

// LangChain patterns — LCEL-style typed Chain<I, O> composition primitive
export {
  Chain,
  makeChain,
  identityChain,
  liftChain,
  type ChainFn,
  type ChainResult,
  type RetryOptions,
} from "./intelligence/langchain-patterns/chain.js";

// Finance terminal shell — Bloomberg-style REPL pattern (NOT finance-specific)
export {
  TerminalShell,
  parseInput,
  formatHelp,
  type CommandHandler,
  type CommandResult,
  type CommandSpec,
  type ParsedInput,
} from "./intelligence/finance-terminal-shell/shell.js";

// Recon username-search — pure URL planner (no network calls)
export {
  planUsernameSearch,
  DEFAULT_SITE_TEMPLATES,
  DEFAULT_TEMPLATE_COUNT,
  type SiteTemplate,
  type UsernameSearchPlan,
} from "./security/recon-osint/username-search.js";

// DESIGN.md linter — WCAG + token validator (pairs with designmd-parser)
export {
  contrastRatio,
  lintDesignMd,
  type LintLocation,
  type Lint,
  type LintReport,
} from "./design/designmd-linter.js";

// ── Computer-use Phase 2 modules — PUBLIC-API (2026-05-16 zombie close) ──
// Per docs/audit-2026-05-16/zombie-module-triage.md sections 20-22, these
// three modules were WIRE-DEFER zombies — designed for integration into
// computer-agent / background-workers / platform-bindings, but the cross-
// file architectural wire is deeper than one commit. Barrel-exporting
// them via lib.ts closes the zombie status (they now have a runtime
// caller path) and lets external SDK consumers compose them directly
// while the in-tree wiring lands incrementally.

// VM-isolation — Docker-backed per-session sandbox for computer-use
// (Cua / OpenAI Operator pattern). Caller injects a `VmRunner`.
export {
  createVmIsolation,
  buildDefaultVmRunner,
  type VmSessionDescriptor,
  type VmCreateOptions,
  type VmCreateOk,
  type VmFailure,
  type VmCreateResult,
  type VmExecuteOk,
  type VmExecuteResult,
  type VmDestroyOk,
  type VmDestroyResult,
  type VmIsolation,
  type VmRunner,
} from "./computer-use/vm-isolation.js";

// Persistent task queue — 7-day TTL queue (OpenAI Operator pattern).
// Pure data layer with file-backed persistence; the daemon's background-
// workers will consume this in a focused future commit.
export {
  emptyQueue,
  enqueue,
  dequeue,
  setStatus,
  cancelExpired,
  summarize,
  saveQueue,
  loadQueue,
  SEVEN_DAYS_MS,
  type TaskStatus as PersistentTaskStatus,
  type PersistentTask,
  type TaskQueue as PersistentTaskQueue,
  type EnqueueOptions as PersistentTaskEnqueueOptions,
  type LoadResult as PersistentTaskLoadResult,
} from "./computer-use/persistent-task-queue.js";

// Non-stealing-input — macOS AppleScript click/type/key that targets a
// specific app WITHOUT bringing it to the foreground. Gated on
// WOTANN_NON_STEALING=1; production callers pass an `app` to direct
// input at a backgrounded window while the user keeps their frontmost
// app focused.
export {
  nonStealingClick,
  nonStealingType,
  nonStealingKey,
  type NonStealingOk,
  type NonStealingErr,
  type NonStealingResult,
  type NonStealingClickOptions,
  type NonStealingTypeOptions,
  type NonStealingKeyOptions,
  type NonStealingRunner,
} from "./computer-use/non-stealing-input.js";

// First-run runner factory — builds a FirstRunQueryRunner with rung-
// specific tuning + cost computation. Per the audit, this replaces the
// inline `defaultFirstRunRunner` placeholder in run-onboarding-wizard.
// The Round-9 wire already shipped a runtime-backed runner; this factory
// adds rung-selection + cost-attribution on top. Barrel-exported so the
// SDK surface and the onboarding wizard can compose with it without
// reaching into cli/.
export {
  buildFirstRunRunner,
  parsePerMillionRate,
  computeCostFromTokens,
  type BuildFirstRunRunnerArgs,
} from "./cli/first-run-runner-factory.js";

// ── Library Surface v3 — UI / TUI helpers (2026-05-16 zombie close) ──
// 16 modules from docs/audit-2026-05-16/zombie-module-triage.md rows
// 25-37 + 50 + 54-56. Each was test-only before this barrel; the
// in-tree integration into the new chrome contract (AppV3.tsx,
// f11c57a) lands incrementally as the TUI sprint progresses. Barrel-
// exporting closes the zombie status NOW so SDK consumers can compose
// custom TUIs and slash-command sets without reaching into ui/.

// String-width cache — 50× speedup for stringWidth in render loops.
// Drop-in replacement for npm:string-width in any Int32Array-friendly
// render path.
export {
  StringWidthCache,
  getDefaultCache as getDefaultStringWidthCache,
  resetDefaultCache as resetDefaultStringWidthCache,
  BMP_CACHE_SIZE,
  MAX_CODEPOINT,
  WIDTH_SENTINEL,
  DEFAULT_ASTRAL_MAX_ENTRIES,
  type StringWidthCacheOptions,
  type StringWidthCacheStats,
  type CharWidthResult,
} from "./ui/string-width-cache.js";

// Markdown streaming — boundary detector + nested fence normalizer for
// progressive markdown rendering in chat transcripts.
export {
  MarkdownStreamState,
  findStreamSafeBoundary,
  normalizeNestedFences,
} from "./ui/markdown-stream.js";

// Cost readout — Crush v0.65-style compact cost banner formatter.
export {
  formatCostReadout,
  COST_READOUT_SEPARATOR,
  type CostReadoutInput,
} from "./ui/cost-readout.js";

// Statusline renderer — pure functional statusline segments.
export {
  type StatuslineMode,
  type StatuslineInput,
  type StatuslineSegment,
} from "./ui/statusline.js";

// Turn finalize — clears lingering hook indicators on turn boundary.
export {
  type HookCellStatus,
  type ActiveHookCell,
  type TurnFinalizeState,
} from "./ui/turn-finalize.js";

// Follow-ups — next-step chip generator after tool calls.
export { MAX_CHIPS, MAX_CHIP_LENGTH, type ToolResultValue } from "./ui/follow-ups.js";

// Help registry — slash-command catalog for /help overlay.
export { ALL_HELP_ENTRIES, getHelpByCategory } from "./ui/help-registry.js";

// Keybindings — configurable shortcut manager.
export { KeybindingManager, type Keybinding } from "./ui/keybindings.js";

// At-completions — @-mention composer popup logic.
export {
  findAtToken,
  atMatches,
  applyAtCompletion,
  type AtMatch,
  type AtTokenInfo,
} from "./ui/at-completions.js";

// Computer-action parser — parses `click x=100 y=200` style commands.
export {
  parseComputerActionCommand,
  type ParsedComputerAction,
} from "./ui/computer-action-parser.js";

// Voice controller — TUI push-to-talk + voice mode state machine.
export {
  TUIVoiceController,
  type VoiceControllerDependencies,
  type VoiceCaptureResult,
  type VoiceStatusSnapshot,
} from "./ui/voice-controller.js";

// Terminal title — OSC 0/2 window-title spinner for long-running ops.
export {
  setTerminalTitle,
  clearTerminalTitle,
  DEFAULT_SPINNER_FRAMES,
  DEFAULT_SPINNER_FPS,
  type TerminalTitleOptions,
} from "./ui/terminal-title.js";

// UI helpers — panel cycling, thinking-effort cycling, attachment
// resolution, diff-panel entries.
export {
  cyclePanel,
  cycleThinkingEffort,
  type UIPanel,
  type AttachmentResolution,
  type DiffPanelEntry,
} from "./ui/helpers.js";

// Composer history — cross-session composer line history (~/.wotann/
// composer-history.txt). Up to 1000 entries.
export {
  ComposerHistory,
  loadEntries as loadComposerHistory,
  defaultComposerHistoryPath,
  MAX_HISTORY_ENTRIES as MAX_COMPOSER_HISTORY_ENTRIES,
} from "./tui/composer-history.js";

// R-09 command palette commands — Cmd+P palette command set.
export {
  buildR09Commands,
  buildMagicSubCommands,
  humanizeMagicId,
  registerR09Commands,
  type R09CommandDeps,
} from "./ui/components/CommandPaletteCommands.js";

// Codex-parity slash commands — /copy, /diff, /keymap, etc.
export {
  CODEX_PARITY_COMMANDS,
  registerCodexParityCommands,
  buildOsc52,
  FAST_MODE_ENV,
} from "./ui/slash-commands/handlers/codex-parity.js";

// OSC-8 hyperlink helper — wraps a URL+label so the terminal renders
// the label as a clickable link to the URL even when the label wraps
// across visual rows (Codex `mark_url_hyperlink` parity). Public API
// so embedders (CLI banners, auth prompts, onboarding wizards) can
// emit clickable URLs without re-implementing the escape format. The
// `supportsOsc8` helper lets callers conditionally fall back to a
// bare-URL hint on terminals that don't recognise OSC 8.
export { osc8Hyperlink, supportsOsc8 } from "./ui/theme/osc8-hyperlink.js";

// Secondary verifier model selector (Aider editor_model pattern).
// Pick a cheaper/faster model from the same provider for the verifier
// loop — pair with `createJudgeAdapter({verifierModel})` to route the
// verifier away from the main task's expensive model.
export { pickVerifierModel } from "./verification/verifier-model-selector.js";
export type {
  VerifierModelSelection,
  VerifierSelectorConfig,
} from "./verification/verifier-model-selector.js";

// Terminal slash commands — /tui, /terminal-setup.
export {
  TERMINAL_COMMANDS,
  registerTerminalCommands,
} from "./ui/slash-commands/handlers/terminal.js";
