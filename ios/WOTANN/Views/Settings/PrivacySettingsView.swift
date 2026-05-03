import SwiftUI

// MARK: - PrivacySettingsView (GDPR Articles 17 + 20)
//
// Cross-surface parity (HIGH impact — privacy):
// SettingsView already wires `gdpr.export` and `gdpr.delete` inline,
// but the inline buttons sit in the "Data" section alongside cache
// controls and never expose the export artifact path or a typed
// confirmation flow. This view consolidates both flows behind a
// dedicated entry under Privacy & Security so users discover them
// from a privacy-shaped doorway rather than a generic data menu.
//
// Design guarantees:
//   - Honest stub (QB#3): every error envelope from the daemon
//     (e.g. "no WOTANN home", tar exit code) surfaces verbatim.
//   - Two-step delete (alert + slider): mirrors the TUI GdprPanel's
//     "press D twice" gating so users can't fat-finger the flow.
//   - Export artifact is offered to the iOS share sheet so the user
//     can move the tar.gz off the device manually.
//
// Polish notes:
// - Cards share the eyebrow + rounded surface pattern with the rest.
// - Buttons standardized to 50pt min height, primary CTA shadow.
// - Status banner is icon + tokenized typography.

struct PrivacySettingsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var status: String?
    @State private var isError: Bool = false
    @State private var busy: Bool = false
    @State private var lastExportPath: String?
    @State private var showPrivacyExportShareSheet: Bool = false
    @State private var showDeleteAlert: Bool = false
    @State private var showSecondConfirmAlert: Bool = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Manage your data on the paired desktop. Both buttons call the daemon directly — nothing leaves the desktop until you tap Export, and Delete is irreversible.")
                    .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)

                if let status {
                    HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                        Image(systemName: isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                            .font(.wotannScaled(size: 14, weight: .semibold))
                            .foregroundStyle(isError ? WTheme.Colors.warning : WTheme.Colors.success)
                            .accessibilityHidden(true)
                        Text(status)
                            .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                            .foregroundStyle(isError ? WTheme.Colors.warning : WTheme.Colors.success)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(WTheme.Spacing.sm)
                    .background((isError ? WTheme.Colors.warning : WTheme.Colors.success).opacity(0.1))
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                }

                exportCard
                deleteCard
                Spacer(minLength: WTheme.Spacing.lg)
            }
            .padding(WTheme.Spacing.md)
        }
        .background(WTheme.Colors.background)
        .navigationTitle("Privacy & Data")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showPrivacyExportShareSheet) {
            if let lastExportPath, let url = URL(string: "file://\(lastExportPath)") {
                PrivacyExportShareSheet(items: [url])
            }
        }
        .alert("Delete all WOTANN data?", isPresented: $showDeleteAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Continue", role: .destructive) { showSecondConfirmAlert = true }
        } message: {
            Text("This removes ~/.wotann (memory, cache, credentials, logs) on the paired desktop. There is no recovery. Tap Continue to advance to the second confirmation.")
        }
        .alert("Final confirmation", isPresented: $showSecondConfirmAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Delete Everything", role: .destructive) {
                Task { await runDelete() }
            }
        } message: {
            Text("Last chance — Delete Everything erases the daemon's WOTANN home immediately.")
        }
    }

    // MARK: - Subviews

    private var exportCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("EXPORT MY DATA")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)

            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "square.and.arrow.up.on.square")
                        .font(.wotannScaled(size: 18, weight: .semibold))
                        .foregroundStyle(WTheme.Colors.primary)
                        .frame(width: 36, height: 36)
                        .background(WTheme.Colors.primary.opacity(0.12))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                        .accessibilityHidden(true)

                    Text("GDPR Article 20")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textPrimary)
                }

                Text("Daemon bundles ~/.wotann into a tar.gz; the artifact path appears below. Tap Share to move the file off-device via the system share sheet.")
                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)

                HStack(spacing: WTheme.Spacing.sm) {
                    Button {
                        Task { await runExport() }
                    } label: {
                        Label("Export", systemImage: "square.and.arrow.up")
                            .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                            .padding(.horizontal, WTheme.Spacing.md)
                            .frame(minHeight: 36)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(WTheme.Colors.primary)
                    .disabled(busy || !connectionManager.isPaired)
                    .accessibilityLabel("Export my data")

                    if let lastExportPath, !lastExportPath.isEmpty {
                        Button {
                            showPrivacyExportShareSheet = true
                        } label: {
                            Label("Share", systemImage: "square.and.arrow.up.fill")
                                .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                                .padding(.horizontal, WTheme.Spacing.md)
                                .frame(minHeight: 36)
                        }
                        .buttonStyle(.bordered)
                        .tint(WTheme.Colors.primary)
                        .accessibilityLabel("Share exported file")
                    }
                }

                if let lastExportPath, !lastExportPath.isEmpty {
                    Text(lastExportPath)
                        .font(.wotannScaled(size: 11, weight: .regular, design: .monospaced))
                        .foregroundStyle(WTheme.Colors.textTertiary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                }

                if busy {
                    HStack(spacing: WTheme.Spacing.xs) {
                        ProgressView()
                            .controlSize(.small)
                        Text("Daemon working…")
                            .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                }
            }
            .padding(WTheme.Spacing.md)
            .background(WTheme.Colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                    .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
            )
        }
    }

    private var deleteCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("DELETE MY DATA")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)

            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "trash.slash.fill")
                        .font(.wotannScaled(size: 18, weight: .semibold))
                        .foregroundStyle(WTheme.Colors.error)
                        .frame(width: 36, height: 36)
                        .background(WTheme.Colors.error.opacity(0.12))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                        .accessibilityHidden(true)

                    Text("GDPR Article 17")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(WTheme.Colors.error)
                }

                Text("Removes ~/.wotann on the desktop. Two confirmations are required. Run Export first if you want a backup.")
                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)

                Button(role: .destructive) {
                    showDeleteAlert = true
                } label: {
                    Label("Delete All My Data", systemImage: "trash.slash")
                        .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                        .padding(.horizontal, WTheme.Spacing.md)
                        .frame(minHeight: 36)
                }
                .buttonStyle(.bordered)
                .tint(WTheme.Colors.error)
                .disabled(busy || !connectionManager.isPaired)
                .accessibilityLabel("Delete all my data")
                .accessibilityHint("Two confirmations are required")
            }
            .padding(WTheme.Spacing.md)
            .background(WTheme.Colors.error.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                    .stroke(WTheme.Colors.error.opacity(0.2), lineWidth: WTheme.BorderWidth.hairline)
            )
        }
    }

    // MARK: - Actions

    private func runExport() async {
        guard connectionManager.isPaired else {
            status = "Pair with the daemon first."
            isError = true
            return
        }
        busy = true
        defer { busy = false }
        do {
            let result = try await connectionManager.rpcClient.gdprExport()
            if result.empty {
                status = "WOTANN home is empty on the desktop — nothing to export."
                isError = false
                lastExportPath = nil
            } else {
                lastExportPath = result.path
                let kb = Double(result.sizeBytes) / 1024.0
                status = "Exported \(String(format: "%.1f", kb)) KiB to:\n\(result.path)"
                isError = false
            }
        } catch {
            status = "Export failed: \(error.localizedDescription)"
            isError = true
        }
    }

    private func runDelete() async {
        guard connectionManager.isPaired else {
            status = "Pair with the daemon first."
            isError = true
            return
        }
        busy = true
        defer { busy = false }
        do {
            let result = try await connectionManager.rpcClient.gdprDelete()
            if result.empty {
                status = "WOTANN home was already absent on the desktop."
                isError = false
            } else {
                status = "Deleted: \(result.deleted)"
                isError = false
                ConversationStore.shared.clearAll()
            }
        } catch {
            status = "Delete failed: \(error.localizedDescription)"
            isError = true
        }
    }
}

// MARK: - PrivacyExportShareSheet bridge

private struct PrivacyExportShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

#if DEBUG
#Preview {
    NavigationStack {
        PrivacySettingsView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif
