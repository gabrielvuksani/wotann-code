import Foundation

// MARK: - HookInfo
//
// Typed mirror of the daemon's hooks.list payload (kairos-rpc.ts:7988
// returns { name, event, priority, profile, kind } per hook). Used by
// the iOS HooksSettingsView and RPCClient.hooksList wrapper.
//
// Cross-surface parity: TUI/CLI/macOS all listed daemon hooks; iOS
// was the only surface missing the read+profile-switch capability.

struct HookInfo: Identifiable, Hashable {
    let name: String
    let event: String
    let profile: String
    let kind: String
    let priority: Int

    var id: String { "\(name)#\(event)" }
}
