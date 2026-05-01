import SwiftUI

// MARK: - ClipboardSyncView
//
// Round 18 — iOS surface for cross-device clipboard. Mirrors the
// Desktop ClipboardPanel: type/share + view history + pull entry to
// the local UIPasteboard. Backed by RPCClient.clipboardShare /
// History / Consume from Round 17b.

struct ClipboardSyncView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var draft: String = ""
    @State private var entries: [ClipEntry] = []
    @State private var errorMessage: String?
    @State private var busy: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Share text across paired devices (CLI / Mac / iOS).")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)

                if let errorMessage {
                    Text(errorMessage)
                        .font(.callout)
                        .foregroundColor(WTheme.Colors.warning)
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.warning.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                }

                // Compose
                VStack(alignment: .leading, spacing: 6) {
                    Text("Share text").font(.headline)
                    TextField("Type or paste text…", text: $draft, axis: .vertical)
                        .lineLimit(3...6)
                        .textFieldStyle(.roundedBorder)
                    HStack {
                        Button {
                            Task { await shareTyped() }
                        } label: {
                            Label("Share typed", systemImage: "paperplane")
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                        Button {
                            Task { await shareLocal() }
                        } label: {
                            Label("Share iPhone clipboard", systemImage: "doc.on.clipboard")
                        }
                        .buttonStyle(.bordered)
                        .disabled(busy)
                    }
                }
                .padding(WTheme.Spacing.md)
                .background(WTheme.Colors.surface)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))

                // History
                Text("History").font(.headline).padding(.top, 4)
                if entries.isEmpty {
                    Text("(empty)").font(.callout).foregroundColor(WTheme.Colors.textSecondary)
                } else {
                    ForEach(entries) { entry in
                        HStack(alignment: .top, spacing: 6) {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(entry.source.uppercased())
                                        .font(.caption2.weight(.semibold))
                                        .foregroundColor(WTheme.Colors.primary)
                                    Spacer()
                                    Text(entry.id.prefix(8))
                                        .font(.caption.monospaced())
                                        .foregroundColor(WTheme.Colors.textSecondary)
                                }
                                Text(entry.text.replacingOccurrences(of: "\n", with: " ⏎ "))
                                    .font(.callout)
                                    .lineLimit(2)
                            }
                            Spacer(minLength: 4)
                            Button {
                                Task { await pullToPasteboard(entry) }
                            } label: {
                                Image(systemName: "arrow.down.doc")
                            }
                            .buttonStyle(.bordered)
                            .disabled(busy)
                        }
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.surfaceAlt)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                    }
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Clipboard Sync")
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    // MARK: - Actions

    private func refresh() async {
        guard connectionManager.isPaired else { return }
        do {
            entries = try await connectionManager.rpcClient.clipboardHistory(limit: 50)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func shareTyped() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await connectionManager.rpcClient.clipboardShare(text: text, source: "ios")
            draft = ""
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func shareLocal() async {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            errorMessage = "iPhone clipboard is empty."
            return
        }
        busy = true
        defer { busy = false }
        do {
            _ = try await connectionManager.rpcClient.clipboardShare(text: text, source: "ios")
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func pullToPasteboard(_ entry: ClipEntry) async {
        busy = true
        defer { busy = false }
        do {
            let consumed = try await connectionManager.rpcClient.clipboardConsume(id: entry.id, andDelete: true)
            UIPasteboard.general.string = consumed.text
            HapticService.shared.trigger(.success)
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
