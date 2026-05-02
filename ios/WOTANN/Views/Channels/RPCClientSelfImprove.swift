import Foundation

// MARK: - RPCClient + Self-Improve
//
// Cross-surface parity (Task 2): Desktop's SelfImprovePanel and the new
// SelfImproveView on iOS both call the daemon's `self.improve` RPC.
// This extension wraps the call as a typed method so the SwiftUI view
// stays declarative.
//
// Honest stub (QB#3): if the daemon hasn't registered the handler yet,
// the JSON-RPC layer returns a "method not found" error which we
// surface verbatim — never paint fake success.
//
// Safe extension (per task constraints): RPCClient.swift is OFF-LIMITS
// for modifications, so we add new wrappers in a NEW file via a Swift
// extension. The xcodeproj is registered separately via the
// scripts/ios/add-source-file.py helper.

extension RPCClient {

    /// Result of a single self-improve cycle.
    ///
    /// `summary` is the daemon's human-readable description; `applied`
    /// is the number of changes the loop made (0 when the cycle no-op'd
    /// because the agent had nothing concrete to improve).
    struct SelfImproveOutcome: Sendable {
        let summary: String
        let applied: Int
        let raw: String
    }

    /// Trigger one self-improve cycle. The daemon's `self.improve` RPC
    /// kicks off the agent's autonomous improvement loop on the active
    /// session; the result includes a summary line plus optional
    /// `improvements` count.
    func runSelfImprove() async throws -> SelfImproveOutcome {
        let response = try await send("self.improve", params: [:])

        // Two daemon shapes are tolerated:
        //   1. { summary: string, improvements: number }
        //   2. plain string with a freeform message
        if let obj = response.result?.objectValue {
            let summary = obj["summary"]?.stringValue
                ?? obj["message"]?.stringValue
                ?? ""
            let applied = obj["improvements"]?.intValue
                ?? obj["applied"]?.intValue
                ?? 0
            return SelfImproveOutcome(
                summary: summary,
                applied: applied,
                raw: summary
            )
        }
        if let s = response.result?.stringValue {
            return SelfImproveOutcome(summary: s, applied: 0, raw: s)
        }
        return SelfImproveOutcome(summary: "completed (no payload)", applied: 0, raw: "")
    }
}
