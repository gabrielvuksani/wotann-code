import Foundation

// MARK: - Ops Runner Models (Round 9 wave 9)
//
// Typed envelopes for the daemon's build/deploy/offload/sop/agentless
// RPCs. Mirrors the desktop OperationsPanel's TypeScript shapes so
// the iOS Pipelines tab renders the same data without surface drift.
// Kept intentionally narrow: only the fields the iOS UI actually
// shows. If the daemon adds a new field (e.g. "warnings"), extend
// the struct and bump the parser in RPCClient.swift simultaneously.

// ── Build ─────────────────────────────────────────────────

struct OpsBuildVariant: Identifiable, Hashable {
    let id: String
    let model: String
    let status: String
    let summary: String
}

struct OpsBuildOutcome: Equatable {
    let success: Bool
    let prompt: String
    let variants: [OpsBuildVariant]
}

// ── Deploy ────────────────────────────────────────────────

struct OpsDeployTarget: Identifiable, Hashable {
    let id: String
    let name: String
    let kind: String
}

struct OpsDeployOutcome: Equatable {
    let success: Bool
    let target: String
    let env: String
    let log: String
}

// ── Offload ───────────────────────────────────────────────

struct OpsOffloadProvider: Identifiable, Hashable {
    let id: String
    let name: String
    let description: String
    let available: Bool
}

struct OpsOffloadOutcome: Equatable {
    let success: Bool
    let provider: String
    let output: String
    let costUsd: Double?
    let sessionId: String?
}

// ── SOP ───────────────────────────────────────────────────

struct OpsSopSummary: Identifiable, Hashable {
    var id: String { name }
    let name: String
    let description: String
    let stages: [String]
}

struct OpsSopOutcome: Equatable {
    let success: Bool
    let name: String
    let emitted: [String]
    let log: String
}

// ── Agentless ─────────────────────────────────────────────

struct OpsAgentlessOutcome: Equatable {
    let success: Bool
    let output: String
}
