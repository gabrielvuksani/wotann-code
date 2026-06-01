// AUTO-GENERATED from src/daemon/rpc-protocol.json.
// Run: npm run rpc:generate

import Foundation

struct RPCGeneratedRequest<Params: Encodable>: Encodable {
    let jsonrpc: String = RPCProtocol.jsonrpcVersion
    let id: Int
    let method: String
    let params: Params
}

struct RPCGeneratedError: Codable, Equatable {
    let code: Int
    let message: String
    let data: String?
}

struct RPCGeneratedResponse<Result: Decodable>: Decodable {
    let jsonrpc: String
    let id: Int?
    let result: Result?
    let error: RPCGeneratedError?
}

struct AuthHandshakeParams: Codable, Equatable {
    init() {}
}

struct AuthHandshakeResult: Codable, Equatable {
    let token: String
    let protocolVersion: Int
    let handlerSetHash: String
    let expiresAt: String?
}

struct AuthRotateParams: Codable, Equatable {
    let authToken: String
}

struct AuthRotateResult: Codable, Equatable {
    let success: Bool
    let authToken: String?
    let expiresAt: String?
    let rotationDueAt: String?
    let error: String?
}

struct PairLocalParams: Codable, Equatable {
    let requestId: String
    let pin: String
    let nonce: String
    let deviceName: String
    let deviceId: String
}

struct PairLocalResult: Codable, Equatable {
    let success: Bool
    let sessionId: String?
    let authToken: String?
    let authTokenExpiresAt: String?
    let authTokenRotationDueAt: String?
    let protocolVersion: Int?
    let handlerSetHash: String?
    let error: String?
}

struct SecurityKeyExchangeParams: Codable, Equatable {
    let publicKey: String
    let deviceId: String?
    let sessionId: String?
}

struct SecurityKeyExchangeResult: Codable, Equatable {
    let success: Bool
    let publicKey: String?
    let serverPublicKey: String?
    let sessionId: String?
    let keyFingerprint: String?
    let algorithm: String?
    let error: String?
}

enum RPCProtocol {
    static let protocolVersion = 2
    static let jsonrpcVersion = "2.0"
    static let companionBootstrapExemptMethods: Set<String> = [
        "pair",
        "pair.offer",
        "pair.local",
        "security.keyExchange",
        "ping"
    ]
    static let companionStreamEvents: Set<String> = [
        "stream.text",
        "stream.thinking",
        "stream.tool_use",
        "stream.done",
        "stream.error"
    ]
    static let sharedSchemaNames: Set<String> = [
        "BoundedTextPreview",
        "CompanionEventProjection",
        "CompanionSessionProjection",
        "RelayEnvelope",
        "SessionApprovalProjection",
        "SessionCostProjection",
        "SessionProgressProjection",
        "SessionProviderRef",
        "SessionSurfacePresence",
        "SessionVerificationProjection"
    ]
    static let companionMethods: Set<String> = [
        "auth.handshake",
        "auth.rotate",
        "pair.local",
        "security.keyExchange"
    ]
    static let daemonMethods: Set<String> = [
        "agent.run",
        "agentless.cancel",
        "agentless.run",
        "agents.cancel",
        "agents.hierarchy",
        "agents.kill",
        "agents.list",
        "agents.spawn",
        "agents.status",
        "agents.submit",
        "ambient.status",
        "amplifier.config.recommend",
        "approvals.decide",
        "approvals.pending",
        "approvals.subscribe",
        "architect",
        "arena.run",
        "attest.genkey",
        "attest.sign",
        "attest.verify",
        "audit.query",
        "auth.anthropic-login",
        "auth.codex-login",
        "auth.detect-existing",
        "auth.handshake",
        "auth.import-codex",
        "automations.create",
        "automations.delete",
        "automations.list",
        "automations.update",
        "autonomous.cancel",
        "autonomous.run",
        "benchmark.best",
        "benchmark.history",
        "blocks.append",
        "blocks.clear",
        "blocks.get",
        "blocks.kinds",
        "blocks.list",
        "blocks.render",
        "blocks.set",
        "briefing.daily",
        "build.annotate",
        "build.cancel",
        "build.run",
        "build.status",
        "canary.captureBaseline",
        "carplay.dispatch",
        "carplay.parseVoice",
        "carplay.templates",
        "carplay.voice.subscribe",
        "channels.policy.add",
        "channels.policy.list",
        "channels.policy.remove",
        "channels.start",
        "channels.status",
        "channels.stop",
        "chat.send",
        "clipboard.consume",
        "clipboard.history",
        "clipboard.inject",
        "clipboard.read",
        "clipboard.share",
        "companion.devices",
        "companion.pairing",
        "companion.remote.clear",
        "companion.remote.configure",
        "companion.remote.status",
        "companion.session.end",
        "companion.sessions",
        "companion.unpair",
        "composer.apply",
        "computer.driver.execute",
        "computer.session.acceptHandoff",
        "computer.session.approve",
        "computer.session.claim",
        "computer.session.close",
        "computer.session.create",
        "computer.session.expireHandoff",
        "computer.session.handoff",
        "computer.session.list",
        "computer.session.release",
        "computer.session.requestApproval",
        "computer.session.safeStep",
        "computer.session.step",
        "computer.session.stream",
        "config.get",
        "config.set",
        "config.sync",
        "connectors.list",
        "connectors.save_config",
        "connectors.test",
        "connectors.webhook.start",
        "connectors.webhook.stats",
        "connectors.webhook.stop",
        "context.info",
        "context.pressure",
        "continuity.frame",
        "continuity.photo",
        "conversations.list",
        "cost.arbitrage",
        "cost.current",
        "cost.details",
        "cost.snapshot",
        "council",
        "creations.delete",
        "creations.get",
        "creations.list",
        "creations.save",
        "creations.watch",
        "crew.assemble",
        "cron.add",
        "cron.list",
        "cron.remove",
        "cron.setEnabled",
        "crossdevice.context",
        "cursor.emit",
        "cursor.stream",
        "cursor.subscribe",
        "dag.runDag",
        "decisions.list",
        "decisions.record",
        "delivery.acknowledge",
        "delivery.notify",
        "delivery.pending",
        "delivery.subscribe",
        "deploy.run",
        "deploy.targets",
        "device.registerAPNsToken",
        "doc.parseDocx",
        "doc.parseXlsx",
        "doctor",
        "dream",
        "effort.classify",
        "enhance",
        "episodes.complete",
        "episodes.get",
        "episodes.list",
        "episodes.patterns",
        "episodes.recall",
        "episodes.recordEvent",
        "episodes.start",
        "execute",
        "exploit.run.start",
        "exploit.runs.list",
        "file.get",
        "file.list",
        "file.receive",
        "file.send",
        "file.write",
        "files.hotspots",
        "files.search",
        "fleet.list",
        "fleet.summary",
        "fleet.watch",
        "flow.insights",
        "flow.runLoop",
        "flow.runParallel",
        "flow.runSequential",
        "gdpr.delete",
        "gdpr.export",
        "git.branches",
        "git.diff",
        "git.log",
        "git.status",
        "handoffs.execute",
        "health.report",
        "hooks.list",
        "hooks.setProfile",
        "idle.status",
        "ingest.capabilities",
        "inspect.path",
        "intelligence.devSearch",
        "intelligence.extractActionItems",
        "intelligence.followUpChips",
        "intelligence.ingestNotes",
        "intelligence.multimodalExtract",
        "intelligence.outlineCode",
        "live.activity.subscribe",
        "liveActivity.pending",
        "liveActivity.step",
        "liveActivity.subscribe",
        "lsp.completion",
        "lsp.definition",
        "lsp.hover",
        "lsp.symbols",
        "manifest.render",
        "mcp.add",
        "mcp.list",
        "mcp.toggle",
        "meet.summarize",
        "mem0.extract",
        "mem0.facts.list",
        "mem0.retrieve",
        "memory.add",
        "memory.delete",
        "memory.fence",
        "memory.mine",
        "memory.multiTierQuery",
        "memory.quality",
        "memory.search",
        "memory.update",
        "memory.verify",
        "memory.webHistoryAdd",
        "memory.webHistorySearch",
        "mode.set",
        "model.size.classify",
        "models.checkForUpdates",
        "models.recommended",
        "node.error",
        "node.register",
        "node.result",
        "notifications.configure",
        "offload.cancel",
        "offload.providers",
        "offload.run",
        "paused.transition",
        "persistence.nextStrategy",
        "ping",
        "plugins.list",
        "policy.eval",
        "precommit",
        "prompts.adaptive",
        "providers.deleteCredential",
        "providers.list",
        "providers.refresh",
        "providers.saveCredential",
        "providers.snapshot",
        "providers.switch",
        "providers.test",
        "pwr.advance",
        "pwr.status",
        "quickAction",
        "recipe.cancel",
        "recipe.list",
        "recipe.run",
        "remote.access.clear",
        "remote.access.configure",
        "remote.access.status",
        "replan.maybe",
        "repo.map",
        "research",
        "research.run",
        "route.classify",
        "sandbox.exec",
        "sandbox.list",
        "sandbox.session.destroy",
        "sandbox.session.exec",
        "sandbox.session.list",
        "schedule.create",
        "schedule.delete",
        "schedule.fire",
        "schedule.list",
        "screen.capture",
        "screen.input",
        "screen.keyboard",
        "screen.stream",
        "security.keyExchange",
        "session.create",
        "session.list",
        "shell.precheck",
        "skill.optimize_description",
        "skill.telemetry_corpus",
        "skill.telemetry_mark_outcome",
        "skill.telemetry_record",
        "skills.install",
        "skills.list",
        "skills.search",
        "snippet.delete",
        "snippet.get",
        "snippet.import",
        "snippet.list",
        "snippet.save",
        "snippet.use",
        "sop.cancel",
        "sop.list",
        "sop.run",
        "spec.computeDeltas",
        "spec.divergence",
        "spec.parse",
        "status",
        "task.approve",
        "task.cancel",
        "task.cost.check_cap",
        "task.cost.end",
        "task.cost.get",
        "task.cost.list",
        "task.cost.record",
        "task.cost.set_cap",
        "task.cost.start",
        "task.dispatch",
        "task.reject",
        "teams.board",
        "teams.listTemplates",
        "teams.receive",
        "teams.send",
        "teams.showTemplate",
        "terminal.lastError",
        "train.extract",
        "train.status",
        "triggers.list",
        "verifier.enabled",
        "verifier.history",
        "verifier.lastVerdict",
        "voice.status",
        "wakeup.payload",
        "watch.dispatch",
        "watch.templates",
        "workflow.list",
        "workflow.save",
        "workflow.start",
        "workflow.status",
        "workspace.trust",
        "workspace.trust.list",
        "workspace.untrust",
        "workspaces.list"
    ]
    static let daemonMethodSetHash = "71bc2276167e87ef233f69f7f22198425d941a2e0b588477445b360d158bb891"
    static let hkdfSalt = "wotann-v1"
    static let hkdfKeyByteCount = 32
}
