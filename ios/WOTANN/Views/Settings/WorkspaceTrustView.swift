import SwiftUI

// MARK: - WorkspaceTrustView (PHASE C — SB-N1 lift to UI)

/// iOS UI for managing trusted workspaces. Without trust, the daemon
/// silently drops CLAUDE.md / AGENTS.md / .cursorrules from untrusted
/// workspace dirs — this view surfaces the trust ledger so users can
/// add/remove workspaces from their phone after pairing.
///
/// Wires to daemon RPC handlers `workspace.trust`, `workspace.untrust`,
/// `workspace.trust.list` (added in kairos-rpc.ts in this same change).
///
/// Polish notes:
/// - Section headers match Settings root.
/// - Replaced `.font(.system(.caption, design: .monospaced))` with
///   the wotannScaled helper so Dynamic Type works.
/// - Status banner is icon + tokenized typography.
struct WorkspaceTrustView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var trustedHashes: [String] = []
    @State private var newPath: String = ""
    @State private var statusMessage: String?
    @State private var isLoading = false

    var body: some View {
        Form {
            Section {
                if isLoading {
                    HStack(spacing: WTheme.Spacing.xs) {
                        ProgressView()
                            .controlSize(.small)
                        Text("Loading…")
                            .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                } else if trustedHashes.isEmpty {
                    HStack(spacing: WTheme.Spacing.sm) {
                        Image(systemName: "shield.slash")
                            .font(.wotannScaled(size: 17, weight: .regular))
                            .foregroundStyle(WTheme.Colors.textTertiary)
                            .accessibilityHidden(true)
                        Text("No trusted workspaces yet.")
                            .font(.wotannScaled(size: 14, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    .frame(minHeight: 36)
                } else {
                    ForEach(trustedHashes, id: \.self) { hash in
                        HStack(spacing: WTheme.Spacing.sm) {
                            Image(systemName: "checkmark.shield.fill")
                                .font(.wotannScaled(size: 15, weight: .semibold))
                                .foregroundStyle(WTheme.Colors.success)
                                .accessibilityHidden(true)
                            Text(hash)
                                .font(.wotannScaled(size: 12, weight: .regular, design: .monospaced))
                                .foregroundStyle(WTheme.Colors.textPrimary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("Trusted workspace hash: \(hash)")
                    }
                }
            } header: {
                sectionHeader("TRUSTED WORKSPACES (\(trustedHashes.count))")
            } footer: {
                Text("Workspaces listed here load CLAUDE.md, AGENTS.md, and .cursorrules. Untrusted workspaces silently drop these files.")
                    .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
            }
            .listRowBackground(WTheme.Colors.surface)

            Section {
                TextField("Workspace path (e.g. /Users/me/projects/foo)", text: $newPath)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))

                Button {
                    Task { @MainActor in
                        await trustWorkspace()
                    }
                } label: {
                    HStack(spacing: WTheme.Spacing.xs) {
                        Image(systemName: "plus.shield")
                            .font(.wotannScaled(size: 14, weight: .semibold))
                        Text("Trust This Workspace")
                            .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        Spacer()
                    }
                    .frame(maxWidth: .infinity, minHeight: 36)
                }
                .disabled(newPath.trimmingCharacters(in: .whitespaces).isEmpty || isLoading)
                .accessibilityLabel("Trust this workspace")

                // 2026-05-16 — closes WIRE-followup #4 from
                // docs/audit-2026-05-16/rpc-triage-report.md. The
                // workspace.untrust RPC handler already existed but had
                // no calling surface. Untrust by exact path — the list
                // above shows anonymized hashes only, so we can't bind
                // an untrust button to a row. Asking for the path keeps
                // the privacy guarantee while making the surface live.
                Button(role: .destructive) {
                    Task { @MainActor in
                        await untrustWorkspace()
                    }
                } label: {
                    HStack(spacing: WTheme.Spacing.xs) {
                        Image(systemName: "minus.shield")
                            .font(.wotannScaled(size: 14, weight: .semibold))
                        Text("Remove Trust for This Workspace")
                            .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        Spacer()
                    }
                    .frame(maxWidth: .infinity, minHeight: 36)
                }
                .disabled(newPath.trimmingCharacters(in: .whitespaces).isEmpty || isLoading)
                .accessibilityLabel("Untrust this workspace")

                if let msg = statusMessage {
                    HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                        Image(systemName: msg.starts(with: "Error") ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                            .font(.wotannScaled(size: 13, weight: .semibold))
                            .foregroundStyle(msg.starts(with: "Error") ? WTheme.Colors.error : WTheme.Colors.success)
                            .accessibilityHidden(true)
                        Text(msg)
                            .font(.wotannScaled(size: 12, weight: .medium, design: .rounded))
                            .foregroundStyle(msg.starts(with: "Error") ? WTheme.Colors.error : WTheme.Colors.success)
                    }
                }
            } header: {
                sectionHeader("ADD WORKSPACE")
            }
            .listRowBackground(WTheme.Colors.surface)
        }
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Trusted Workspaces")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadTrusted()
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }

    @MainActor
    private func loadTrusted() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await connectionManager.rpcClient.send(
                "workspace.trust.list", params: [:]
            )
            if let arr = response.result?.objectValue?["hashes"]?.arrayValue {
                trustedHashes = arr.compactMap { $0.stringValue }.sorted()
            }
        } catch {
            statusMessage = "Error loading list: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func trustWorkspace() async {
        let path = newPath.trimmingCharacters(in: .whitespaces)
        guard !path.isEmpty else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await connectionManager.rpcClient.send(
                "workspace.trust", params: ["path": .string(path)]
            )
            if response.result?.objectValue?["ok"]?.boolValue == true {
                let added = response.result?.objectValue?["added"]?.boolValue ?? false
                statusMessage = added ? "Trusted: \(path)" : "Already trusted: \(path)"
                newPath = ""
                await loadTrusted()
            } else {
                statusMessage = "Error: trust handler did not return ok"
            }
        } catch {
            statusMessage = "Error: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func untrustWorkspace() async {
        let path = newPath.trimmingCharacters(in: .whitespaces)
        guard !path.isEmpty else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await connectionManager.rpcClient.send(
                "workspace.untrust", params: ["path": .string(path)]
            )
            if response.result?.objectValue?["ok"]?.boolValue == true {
                let removed = response.result?.objectValue?["removed"]?.boolValue ?? false
                statusMessage = removed ? "Untrusted: \(path)" : "Was not trusted: \(path)"
                newPath = ""
                await loadTrusted()
            } else {
                statusMessage = "Error: untrust handler did not return ok"
            }
        } catch {
            statusMessage = "Error: \(error.localizedDescription)"
        }
    }
}

#Preview {
    NavigationStack {
        WorkspaceTrustView()
    }
    .preferredColorScheme(.dark)
}
