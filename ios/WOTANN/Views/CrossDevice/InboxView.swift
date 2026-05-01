import SwiftUI

// MARK: - InboxView
//
// Round 18 — iOS surface for cross-device file inbox. Lists files
// shared from paired devices and lets the user save each one to
// the app's Documents container via fileReceive(destination:).

struct InboxView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var entries: [FileTransferEntry] = []
    @State private var errorMessage: String?
    @State private var busyId: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Files shared from paired devices land here. Tap “Save” to pull into the WOTANN Documents container.")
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

                if entries.isEmpty {
                    Text("(no pending files)")
                        .font(.callout)
                        .foregroundColor(WTheme.Colors.textSecondary)
                } else {
                    ForEach(entries) { entry in
                        HStack(alignment: .center, spacing: 8) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(entry.name).font(.callout.weight(.semibold))
                                Text("\(formatBytes(entry.size)) · \(entry.source) · \(entry.contentType)")
                                    .font(.caption)
                                    .foregroundColor(WTheme.Colors.textSecondary)
                            }
                            Spacer()
                            Button {
                                Task { await save(entry) }
                            } label: {
                                if busyId == entry.id {
                                    ProgressView()
                                } else {
                                    Label("Save", systemImage: "square.and.arrow.down")
                                }
                            }
                            .buttonStyle(.bordered)
                            .disabled(busyId != nil)
                        }
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                    }
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Inbox")
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    // MARK: - Actions

    private func refresh() async {
        guard connectionManager.isPaired else { return }
        do {
            entries = try await connectionManager.rpcClient.fileList(limit: 50)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func save(_ entry: FileTransferEntry) async {
        busyId = entry.id
        defer { busyId = nil }
        do {
            // Receive base64 inline (destination omitted) so we can
            // write into the iOS app's sandboxed Documents directory.
            let result = try await connectionManager.rpcClient.fileReceive(id: entry.id, destination: nil, andDelete: true)
            guard let base64 = result.base64, let data = Data(base64Encoded: base64) else {
                errorMessage = "daemon returned no payload"
                return
            }
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let target = docs.appendingPathComponent(entry.name)
            try data.write(to: target)
            HapticService.shared.trigger(.success)
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func formatBytes(_ n: Int) -> String {
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 { return String(format: "%.1f KB", Double(n) / 1024.0) }
        if n < 1024 * 1024 * 1024 { return String(format: "%.1f MB", Double(n) / 1024.0 / 1024.0) }
        return String(format: "%.2f GB", Double(n) / 1024.0 / 1024.0 / 1024.0)
    }
}
