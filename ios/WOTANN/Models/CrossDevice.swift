import Foundation

// MARK: - Cross-Device Sync Models (Round 17)
//
// Typed envelopes for the daemon's clipboard + file-transfer RPCs.
// Mirror desktop-app/src/hooks/useTauriCommand.ts shapes. Kept
// narrow — only fields the iOS UI needs.

// ── Clipboard ─────────────────────────────────────────────

struct ClipEntry: Identifiable, Equatable {
    let id: String
    let text: String
    let source: String
    let contentType: String
    let createdAt: String
}

struct ClipShareResult: Equatable {
    let id: String
    let length: Int
}

// ── File transfer ─────────────────────────────────────────

struct FileTransferEntry: Identifiable, Equatable {
    let id: String
    let name: String
    let size: Int
    let source: String
    let contentType: String
    let createdAt: String
}

struct FileSendResult: Equatable {
    let id: String
    let name: String
    let size: Int
}

struct FileReceiveResult: Equatable {
    let manifest: FileTransferEntry
    let savedTo: String?
    /// Base64-encoded payload — populated when `destination` was nil
    /// in the request (so iOS can write into the app's documents
    /// container). When `savedTo` is non-nil this is also nil.
    let base64: String?
}
