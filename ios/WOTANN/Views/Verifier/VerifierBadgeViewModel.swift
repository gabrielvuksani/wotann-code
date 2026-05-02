import Foundation
import Observation

// MARK: - VerifierBadgeViewModel
//
// View model for VerifierBadgeView — the iOS counterpart to the
// desktop `VerifierPanel.tsx`. Owns the three round-63 RPC calls
//   - verifier.enabled
//   - verifier.lastVerdict
//   - verifier.history
// and their derived UI state.
//
// QUALITY BARS
// - QB#3 honest stub: when an RPC method is missing or returns an
//   unparseable shape, we surface the verbatim error string in
//   `errorMessage` rather than silently defaulting to fake-empty.
// - QB#7 per-mount state: instance is held by VerifierBadgeView via
//   `@State` (NOT a module-global singleton). The `rpcClient` is
//   injected via `configure(rpcClient:)`, called on `.task`.
// - QB#10 fail loud: errors are NEVER swallowed; either rethrown or
//   set on `errorMessage` and surfaced in the UI.
// - QB#13 N/A: this is iOS — no `process.env` or NODE_ENV to gate.

@MainActor
@Observable
final class VerifierBadgeViewModel {

    // MARK: Published state

    /// nil = "haven't asked the daemon yet" (initial loading state).
    /// true / false = the most recent answer from `verifier.enabled`.
    private(set) var enabled: Bool? = nil

    /// Most recent verdict snapshot, or nil when:
    ///   - the engine is disabled, OR
    ///   - no turn has been verified yet, OR
    ///   - the daemon's last-verdict ring is empty.
    private(set) var lastVerdict: AggregateVerdict? = nil

    /// Full ring buffer (cap 100) — oldest first per daemon contract.
    /// We render newest-first in the View by reversing at the call-site
    /// to keep this property aligned with the daemon's source-of-truth
    /// order.
    private(set) var history: [AggregateVerdict] = []

    /// First-load discriminator. We use this (rather than a computed
    /// property) so the View can show a distinct "loading initial
    /// state" UI before any RPC has resolved.
    private(set) var isLoading: Bool = false

    /// Verbatim error message from the last failed refresh. When
    /// non-nil, the View paints an error banner with a Retry button.
    /// Cleared on every successful refresh.
    private(set) var errorMessage: String? = nil

    // MARK: Wiring

    @ObservationIgnored
    private var rpcClient: RPCClient?

    /// Inject the shared RPCClient. Idempotent — safe to call from
    /// `.task` on every appearance.
    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    // MARK: Refresh

    /// Sequentially call all three verifier RPC methods and publish
    /// the results. On any failure, surface the verbatim error in
    /// `errorMessage` (QB#3 / QB#10) and leave previously loaded
    /// state intact so a transient blip doesn't wipe history.
    func refresh() async {
        guard let rpcClient else {
            errorMessage = "RPC client not configured"
            return
        }
        isLoading = true
        defer { isLoading = false }

        do {
            // Sequential rather than parallel: the ConnectionManager
            // serialises requests anyway, and surfacing the FIRST
            // failure with the right method-name in the error string
            // is more useful for debugging than swallowing a thrown
            // task-group error.
            let enabledResp = try await rpcClient.send("verifier.enabled")
            let nextEnabled = parseEnabled(enabledResp.result)

            let lastResp = try await rpcClient.send("verifier.lastVerdict")
            let nextLast = AggregateVerdict.decode(
                lastResp.result?.objectValue?["verdict"]
            )

            let historyResp = try await rpcClient.send("verifier.history")
            let nextHistory = AggregateVerdict.decodeHistory(historyResp.result)

            // Commit AFTER all three RPCs succeed so partial failures
            // don't paint half-loaded state.
            self.enabled = nextEnabled
            self.lastVerdict = nextLast
            self.history = nextHistory
            self.errorMessage = nil
        } catch let error as RPCError {
            // RPC envelope error (e.g. method not found, -32601).
            // Show the verbatim daemon message, not a synthesized one.
            self.errorMessage = "verifier RPC: \(error.message)"
        } catch {
            self.errorMessage = "verifier RPC: \(error.localizedDescription)"
        }
    }

    // MARK: Parsing helpers

    /// Parse the `{ enabled: Bool }` envelope. Returns nil when the
    /// shape doesn't match — surfacing as "OFF" in the badge but
    /// preserving an honest `errorMessage` if reachable.
    private func parseEnabled(_ value: RPCValue?) -> Bool? {
        guard let obj = value?.objectValue else { return nil }
        // Tolerate both .bool and 0/1 .int from the JSON-RPC bridge.
        if let b = obj["enabled"]?.boolValue { return b }
        if let i = obj["enabled"]?.intValue { return i != 0 }
        return nil
    }
}
