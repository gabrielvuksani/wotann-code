import Foundation
import Network

/// Detects whether iOS has granted Local Network access without showing a
/// fresh prompt to the user. Apple deliberately doesn't expose
/// `LNAuthorizationStatus`, so we infer state by starting an `NWBrowser` for
/// our published Bonjour service type and watching its state machine:
///
///   * `.waiting(error)` → privacy gate blocked the browse → **denied**
///   * `.ready` + a result lands within the timeout → **granted**
///   * `.ready` with no peers within the timeout → **granted**
///     (No peers may simply mean no WOTANN desktop is on the LAN; we treat
///     "browser came up cleanly without `.waiting` or `.failed`" as the
///     positive signal, since a denied app gets `.waiting` almost
///     immediately on iOS 14+.)
///
/// Probing is idempotent: once the user has answered the prompt (allow OR
/// deny), starting another `NWBrowser` does NOT reshow the system sheet.
/// So this is safe to call from `.onAppear`, on `willEnterForeground`, and
/// after the user toggles Settings.
@MainActor
enum LocalNetworkPermission {
    enum Status {
        case unknown
        case granted
        case denied
    }

    /// Probe LN permission. Default 2.5s budget — short enough for the UI to
    /// stay responsive, long enough for `.waiting` to fire on a real denial
    /// (which typically lands within ~200ms).
    static func probe(timeout: TimeInterval = 2.5) async -> Status {
        let parameters = NWParameters()
        parameters.includePeerToPeer = true
        let browser = NWBrowser(
            for: .bonjour(type: "_wotann._tcp", domain: nil),
            using: parameters,
        )

        return await withCheckedContinuation { (continuation: CheckedContinuation<Status, Never>) in
            let resolver = ProbeResolver(continuation: continuation, browser: browser)

            browser.stateUpdateHandler = { state in
                Task { @MainActor in
                    switch state {
                    case .waiting:
                        resolver.finish(.denied)
                    case .failed:
                        resolver.finish(.denied)
                    default:
                        break
                    }
                }
            }

            browser.browseResultsChangedHandler = { _, _ in
                Task { @MainActor in
                    resolver.finish(.granted)
                }
            }

            browser.start(queue: .main)

            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) {
                Task { @MainActor in
                    // Browser came up cleanly with no `.waiting` and no
                    // `.failed` within the budget — treat as granted. A user
                    // who denied access would have hit `.waiting` long
                    // before this fallback fires.
                    resolver.finish(.granted)
                }
            }
        }
    }
}

@MainActor
private final class ProbeResolver {
    private var resolved = false
    private let continuation: CheckedContinuation<LocalNetworkPermission.Status, Never>
    private let browser: NWBrowser

    init(
        continuation: CheckedContinuation<LocalNetworkPermission.Status, Never>,
        browser: NWBrowser,
    ) {
        self.continuation = continuation
        self.browser = browser
    }

    func finish(_ status: LocalNetworkPermission.Status) {
        guard !resolved else { return }
        resolved = true
        browser.cancel()
        continuation.resume(returning: status)
    }
}
