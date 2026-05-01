import Foundation

#if canImport(AppIntents)
import AppIntents
#endif

// MARK: - Run Snippet Intent (Round 8)
//
// Lets users fire a saved snippet via Siri or the iOS Shortcuts app:
// "Hey Siri, run code review snippet" → daemon renders the snippet's
// body (with any saved default variable values) and returns it as
// the intent's spoken/printed result. From Shortcuts, users can
// chain it into other actions (e.g., paste-into-Notes, send-as-message).
//
// **Why a String parameter and not a Snippet entity**: Apple's
// `AppEntity` would let users pick a snippet from a Spotlight-style
// picker, which is the better long-term UX. But that requires an
// `EntityQuery` implementation that talks to the daemon, which adds
// complexity. v1 takes the snippet *name* as a string — Siri's
// fuzzy matcher handles "code review prompt" → "Code Review" cleanly,
// and Shortcuts users can type the title directly.
//
// **Donation flow**: every successful snippet use in
// `PromptLibraryView` calls `IntentDonationService.shared.donateSnippet`
// which donates *this* intent type pre-populated with the title.
// Apple's heuristics then surface the most-used snippets in:
//   - Siri Suggestions / Spotlight Top Hits
//   - Action Button suggestions on iPhone 15 Pro+
//   - Lock Screen predictive Shortcuts row
//
// All `AppIntent` types live under `Models/` so they compile into
// both the WOTANN main-app target AND the WOTANNIntents extension
// (mirrors the ControlWidgetIntents pattern).

@available(iOS 18.0, *)
struct RunSnippetIntent: AppIntent {
    nonisolated(unsafe) static var title: LocalizedStringResource = "Run Snippet"
    nonisolated(unsafe) static var description: IntentDescription = IntentDescription(
        "Render a saved WOTANN snippet — \"Hey Siri, run code review snippet\".",
        categoryName: "Snippets"
    )

    /// Round 9: openAppWhenRun MUST be true for the runtime to actually
    /// execute the snippet. AppIntents without app launch can only
    /// return text or call other intents — they cannot drive the
    /// daemon RPC stack (which lives in the main process). Keep
    /// declaration order matching the other Writing Tools intents
    /// in ControlWidgetIntents.swift so behaviour is uniform.
    nonisolated(unsafe) static var openAppWhenRun: Bool = true

    @Parameter(title: "Snippet name", description: "The title of the snippet to render")
    var snippetTitle: String

    init() {
        self.snippetTitle = ""
    }

    init(snippetTitle: String) {
        self.snippetTitle = snippetTitle
    }

    /// Round 9 fix: this used to return a placeholder string and was a
    /// real stub at the App Review boundary (a Siri capability declared
    /// in Info.plist with no behavior is a rejection risk per QB#20).
    /// Now wires through the same app-group UserDefaults bridge the
    /// other Writing Tools intents use (see ControlWidgetIntents.swift
    /// AskWOTANNFromShortcutIntent for the pattern).
    ///
    /// Flow:
    ///   1. Siri/Shortcuts invokes RunSnippetIntent with `snippetTitle`.
    ///   2. We write `control.snippet.payload = title` and a fresh
    ///      `requestedAt` timestamp to the shared app group's defaults.
    ///   3. The main app's onContinueUserActivity / scenePhase observer
    ///      (WOTANNApp.swift) reads these on next foreground, opens
    ///      PromptLibraryView, finds the matching snippet by title, and
    ///      triggers `useTemplate(_:)` — which renders via daemon RPC,
    ///      donates the intent, populates `appState.pendingDispatch`,
    ///      and the chat view sends. Same path as a manual tap.
    ///   4. Returns the title back as the intent's value so Shortcuts
    ///      can chain it into Notes / Messages / Mail downstream.
    func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
        let defaults = UserDefaults(suiteName: "group.com.wotann.shared") ?? .standard
        let trimmed = snippetTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        defaults.set(Date().timeIntervalSince1970, forKey: "control.snippet.requestedAt")
        defaults.set(trimmed, forKey: "control.snippet.payload")
        // The dialog is what Siri speaks back. Keep it short.
        let dialog: String = trimmed.isEmpty
            ? "Opening WOTANN. Pick a snippet to run."
            : "Running the \(trimmed) snippet in WOTANN."
        return .result(value: trimmed, dialog: IntentDialog(stringLiteral: dialog))
    }
}

// MARK: - App Shortcuts Provider
//
// iOS only allows ONE `AppShortcutsProvider` per app target. The
// existing `WOTANNControlAppShortcuts` in `Models/ControlWidgetIntents.swift`
// is the consolidated provider. The snippet shortcut declaration lives
// THERE, NOT here — defining a second provider triggers
// "Only 1 AppShortcutsProvider conformance is allowed per app" at the
// AppIntents metadata processor stage and breaks the build. Round 8
// fix in 30ad0f1 follow-up.
