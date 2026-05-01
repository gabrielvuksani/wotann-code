import SwiftUI

// MARK: - HooksSettingsView (cross-surface parity)
//
// V9 cross-surface gap (audit MEDIUM): TUI/CLI/macOS Desktop all
// expose `hooks.list` + `hooks.setProfile` (kairos-rpc.ts:7988,
// 8014); iOS had no surface, so phone users couldn't see what
// hooks were enforcing or temporarily relax the profile to
// investigate a false-positive.
//
// Profile semantics (matches src/core/types.ts:204):
//   - minimal:  only essentials (security guards stay on)
//   - standard: default — full guardrails
//   - strict:   the strictest profile (extra checks + audits)
//
// QB#3 (honest stub): if the daemon returns an error envelope,
// surface it; never paint fake success after a failed setProfile.

struct HooksSettingsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var hooks: [HookInfo] = []
    @State private var activeProfile: String = "standard"
    @State private var pendingProfile: String = "standard"
    @State private var loading: Bool = false
    @State private var saving: Bool = false
    @State private var errorMessage: String?
    @State private var statusMessage: String?

    private let validProfiles = ["minimal", "standard", "strict"]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Hooks enforce WOTANN's behavioral rules — security guards, format checks, audit trails. The active profile controls how strict the runtime is. Switching profiles takes effect immediately on the daemon.")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)

                if let errorMessage {
                    banner(errorMessage, color: WTheme.Colors.warning)
                }
                if let statusMessage {
                    banner(statusMessage, color: WTheme.Colors.success)
                }

                profileCard
                hooksListCard
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Hooks")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await refresh() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .disabled(loading)
            }
        }
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    // MARK: - Subviews

    private func banner(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.callout)
            .foregroundColor(color)
            .padding(WTheme.Spacing.sm)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(color.opacity(0.1))
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    private var profileCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Active profile").font(.headline)
            Text("Currently: \(activeProfile.capitalized)")
                .font(.callout)
                .foregroundColor(WTheme.Colors.textSecondary)
            Picker("Profile", selection: $pendingProfile) {
                ForEach(validProfiles, id: \.self) { p in
                    Text(p.capitalized).tag(p)
                }
            }
            .pickerStyle(.segmented)
            .disabled(saving || loading)

            HStack {
                Button {
                    Task { await applyProfile() }
                } label: {
                    Label("Apply", systemImage: "checkmark.circle.fill")
                }
                .buttonStyle(.borderedProminent)
                .disabled(
                    saving ||
                    loading ||
                    pendingProfile == activeProfile ||
                    !connectionManager.isPaired
                )

                if saving {
                    HStack(spacing: 4) {
                        ProgressView()
                        Text("Switching…").font(.caption)
                            .foregroundColor(WTheme.Colors.textSecondary)
                    }
                }
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private var hooksListCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Registered hooks").font(.headline)
                Spacer()
                Text("\(hooks.count)")
                    .font(.caption.monospaced())
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            if loading && hooks.isEmpty {
                HStack(spacing: 6) {
                    ProgressView()
                    Text("Loading…").font(.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            } else if hooks.isEmpty {
                Text("No hooks registered (or daemon not paired).")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)
            } else {
                ForEach(hooks) { hook in
                    hookRow(hook)
                }
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func hookRow(_ hook: HookInfo) -> some View {
        HStack(alignment: .top, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                Text(hook.name)
                    .font(.callout.weight(.semibold))
                Text("\(hook.event) · \(hook.kind)")
                    .font(.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(hook.profile.uppercased())
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(WTheme.Colors.primary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(WTheme.Colors.primary.opacity(0.15))
                    .clipShape(Capsule())
                Text("priority \(hook.priority)")
                    .font(.caption2)
                    .foregroundColor(WTheme.Colors.textTertiary)
            }
        }
        .padding(WTheme.Spacing.sm)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    // MARK: - Actions

    private func refresh() async {
        guard connectionManager.isPaired else {
            errorMessage = "Pair with the daemon first."
            return
        }
        loading = true
        errorMessage = nil
        statusMessage = nil
        defer { loading = false }
        do {
            let result = try await connectionManager.rpcClient.hooksList()
            await MainActor.run {
                hooks = result.hooks.sorted {
                    if $0.event == $1.event { return $0.priority < $1.priority }
                    return $0.event < $1.event
                }
                activeProfile = result.activeProfile
                pendingProfile = result.activeProfile
            }
        } catch {
            errorMessage = "Failed to load hooks: \(error.localizedDescription)"
        }
    }

    private func applyProfile() async {
        guard validProfiles.contains(pendingProfile) else {
            errorMessage = "Profile must be minimal, standard, or strict."
            return
        }
        saving = true
        errorMessage = nil
        statusMessage = nil
        defer { saving = false }
        do {
            let applied = try await connectionManager.rpcClient.hooksSetProfile(pendingProfile)
            await MainActor.run {
                activeProfile = applied
                pendingProfile = applied
                statusMessage = "Active profile is now \(applied)."
            }
            // Refresh per-hook list — the per-hook `profile` field
            // can shift when the active profile changes.
            await refresh()
        } catch {
            errorMessage = "Failed to switch profile: \(error.localizedDescription)"
        }
    }
}

#if DEBUG
#Preview {
    NavigationStack {
        HooksSettingsView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif
