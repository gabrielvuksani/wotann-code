import Foundation
import Observation

// MARK: - AuthViewModel
//
// Cross-surface parity (iOS Auth tab). Wraps the desktop daemon's
// auth.* RPCs:
//   • auth.detect-existing — runs onAppear so the UI surfaces "Already
//     signed in" badges without forcing the user through a re-login.
//   • auth.anthropic-login / auth.codex-login — kicks off the OAuth
//     flow on the desktop. The daemon owns credential lifecycle; iOS
//     just initiates and waits for the resolved envelope.
//   • auth.import-codex — for the explicit "import existing CLI
//     credential" path the daemon uses to surface a Codex token that
//     the user already produced via `codex login`.
//
// The view model exposes immutable observable properties (Quality
// Bar #6 honest stubs: every failure path sets `errorMessage` instead
// of swallowing the error), and never mutates daemon-side state on
// its own — every change funnels through an RPC round-trip.
@MainActor
@Observable
final class AuthViewModel {
    /// True while `auth.detect-existing` is in flight on view appear.
    private(set) var isDetecting: Bool = false
    /// Provider currently mid-login (nil when idle). Used to disable
    /// both buttons while one flow is running so the user doesn't
    /// race two OAuth handshakes.
    private(set) var inFlightProvider: String?
    /// Detection result for Anthropic. nil = not yet checked.
    private(set) var anthropicDetected: AuthDetection?
    /// Detection result for Codex. nil = not yet checked.
    private(set) var codexDetected: AuthDetection?
    /// Last login result envelope keyed by provider id ("anthropic" /
    /// "codex"). Cleared when a fresh attempt starts.
    private(set) var lastResult: [String: AuthLoginResult] = [:]
    /// User-facing error string. Cleared when a new attempt starts.
    var errorMessage: String?

    @ObservationIgnored
    private var rpcClient: RPCClient?

    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    // MARK: - Detection

    func detectExisting() async {
        guard let rpcClient else { return }
        isDetecting = true
        defer { isDetecting = false }
        do {
            let envelope = try await rpcClient.authDetectExisting()
            anthropicDetected = AuthDetection(envelope["anthropic"]?.objectValue ?? [:])
            codexDetected = AuthDetection(envelope["codex"]?.objectValue ?? [:])
            errorMessage = nil
        } catch {
            errorMessage = "Could not check existing credentials: \(error.localizedDescription)"
        }
    }

    // MARK: - Login

    func loginAnthropic() async {
        guard let rpcClient else { return }
        guard inFlightProvider == nil else { return }
        inFlightProvider = "anthropic"
        defer { inFlightProvider = nil }
        errorMessage = nil
        do {
            let envelope = try await rpcClient.authAnthropicLogin()
            let result = AuthLoginResult(envelope: envelope)
            lastResult["anthropic"] = result
            if !result.success, let err = result.error {
                errorMessage = err
            }
            await detectExisting()
        } catch {
            errorMessage = "Anthropic login failed: \(error.localizedDescription)"
        }
    }

    func loginCodex() async {
        guard let rpcClient else { return }
        guard inFlightProvider == nil else { return }
        inFlightProvider = "codex"
        defer { inFlightProvider = nil }
        errorMessage = nil
        do {
            let envelope = try await rpcClient.authCodexLogin()
            let result = AuthLoginResult(envelope: envelope)
            lastResult["codex"] = result
            if !result.success, let err = result.error {
                errorMessage = err
            }
            await detectExisting()
        } catch {
            errorMessage = "Codex login failed: \(error.localizedDescription)"
        }
    }

    func importCodex(path: String) async {
        guard let rpcClient else { return }
        guard inFlightProvider == nil else { return }
        inFlightProvider = "codex"
        defer { inFlightProvider = nil }
        errorMessage = nil
        do {
            let envelope = try await rpcClient.authImportCodex(path: path)
            let result = AuthLoginResult(envelope: envelope)
            lastResult["codex"] = result
            if !result.success, let err = result.error {
                errorMessage = err
            }
            await detectExisting()
        } catch {
            errorMessage = "Codex import failed: \(error.localizedDescription)"
        }
    }
}

// MARK: - Models
//
// Decouple the UI from the raw RPCValue shape so SwiftUI views read
// typed properties, not nested optionals.

struct AuthDetection: Equatable, Hashable {
    let found: Bool
    let path: String?
    let expiresAt: Date?

    init(_ object: [String: RPCValue]) {
        self.found = object["found"]?.boolValue ?? false
        self.path = object["path"]?.stringValue
        if let seconds = object["expiresAt"]?.intValue {
            // Daemon may emit either ms or s — accept both.
            let interval = seconds > 10_000_000_000
                ? TimeInterval(seconds) / 1000.0
                : TimeInterval(seconds)
            self.expiresAt = Date(timeIntervalSince1970: interval)
        } else {
            self.expiresAt = nil
        }
    }
}

struct AuthLoginResult: Equatable, Hashable {
    let success: Bool
    let provider: String
    let expiresAt: Date?
    let tokenSource: String?
    let error: String?

    init(envelope: [String: RPCValue]) {
        self.success = envelope["success"]?.boolValue ?? false
        self.provider = envelope["provider"]?.stringValue ?? ""
        if let seconds = envelope["expiresAt"]?.intValue {
            let interval = seconds > 10_000_000_000
                ? TimeInterval(seconds) / 1000.0
                : TimeInterval(seconds)
            self.expiresAt = Date(timeIntervalSince1970: interval)
        } else {
            self.expiresAt = nil
        }
        self.tokenSource = envelope["tokenSource"]?.stringValue
        self.error = envelope["error"]?.stringValue
    }
}
