import Foundation

// MARK: - Doc Reader Models (Round 11)
//
// Typed envelopes for the daemon's doc.parseDocx and doc.parseXlsx
// RPCs. Mirrors the desktop DocxContent/XlsxContent shapes. Kept
// narrow — only fields the iOS UI shows. If the daemon adds a new
// field, extend the struct AND the RPCClient parser.

// ── Shared metadata ───────────────────────────────────────

struct DocMetadata: Equatable {
    let title: String
    let author: String
    let subject: String
    let description: String
    let creator: String
    let lastModifiedBy: String
    let created: String
    let modified: String
    let fileSizeBytes: Int
    let truncated: Bool
}

// ── DOCX ──────────────────────────────────────────────────

struct DocxHeading: Identifiable, Equatable {
    var id: String { "\(level)-\(text)" }
    let level: Int
    let text: String
}

struct DocxResult: Equatable {
    let text: String
    let paragraphCount: Int
    let headings: [DocxHeading]
    let metadata: DocMetadata
}

// ── XLSX ──────────────────────────────────────────────────

struct XlsxSheet: Identifiable, Equatable {
    var id: String { name }
    let name: String
    let rowCount: Int
    let colCount: Int
    let rows: [[String]]
    let truncated: Bool
}

struct XlsxResult: Equatable {
    let sheets: [XlsxSheet]
    let metadata: DocMetadata
}
