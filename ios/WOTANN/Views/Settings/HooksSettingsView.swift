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
//
// Polish notes:
// - Card surfaces share the same eyebrow + rounded-rect + hairline
//   pattern with Settings root and AboutView.
// - Section headers use the small-uppercase eyebrow.
// - Hook rows have a clearer "profile pill" so users can scan
//   which profile the hook is bound to at a glance.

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
                    .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)

                if let errorMessage {
                    banner(errorMessage, color: WTheme.Colors.warning, icon: "exclamationmark.triangle.fill")
                }
                if let statusMessage {
                    banner(statusMessage, color: WTheme.Colors.success, icon: "checkmark.circle.fill")
                }

                profileCard
                hooksListCard
            }
            .padding(WTheme.Spacing.md)
        }
        .background(WTheme.Colors.background)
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
                .accessibilityLabel("Refresh hooks")
            }
        }
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    // MARK: - Subviews

    private func banner(_ text: String, color: Color, icon: String) -> some View {
        HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
            Image(systemName: icon)
                .font(.wotannScaled(size: 13, weight: .semibold))
                .foregroundStyle(color)
                .accessibilityHidden(true)
            Text(text)
                .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                .foregroundStyle(color)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(WTheme.Spacing.sm)
        .background(color.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
    }

    private var profileCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("ACTIVE PROFILE")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)

            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                HStack {
                    Text("Currently:")
                        .font(.wotannScaled(size: 14, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)
                    Text(activeProfile.capitalized)
                        .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textPrimary)
                        .padding(.horizontal, WTheme.Spacing.sm)
                        .padding(.vertical, WTheme.Spacing.xxs)
                        .background(WTheme.Colors.primary.opacity(0.15))
                        .clipShape(Capsule())
                }

                Picker("Profile", selection: $pendingProfile) {
                    ForEach(validProfiles, id: \.self) { p in
                        Text(p.capitalized).tag(p)
                    }
                }
                .pickerStyle(.segmented)
                .disabled(saving || loading)
                .accessibilityLabel("Hook profile")

                HStack {
                    Button {
                        Task { await applyProfile() }
                    } label: {
                        HStack(spacing: WTheme.Spacing.xs) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.wotannScaled(size: 14, weight: .semibold))
                            Text("Apply")
                                .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                        }
                        .padding(.horizontal, WTheme.Spacing.md)
                        .frame(minHeight: 36)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(WTheme.Colors.primary)
                    .disabled(
                        saving ||
                        loading ||
                        pendingProfile == activeProfile ||
                        !connectionManager.isPaired
                    )
                    .accessibilityLabel("Apply selected profile")

                    if saving {
                        HStack(spacing: WTheme.Spacing.xs) {
                            ProgressView()
                                .controlSize(.small)
                            Text("Switching…")
                                .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textSecondary)
                        }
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

    private var hooksListCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            HStack {
                Text("REGISTERED HOOKS")
                    .font(.wotannScaled(size: 12, weight: .semibold))
                    .tracking(WTheme.Tracking.wide)
                    .foregroundStyle(WTheme.Colors.textTertiary)
                Spacer()
                Text("\(hooks.count)")
                    .font(.wotannScaled(size: 12, weight: .semibold, design: .monospaced))
                    .foregroundStyle(WTheme.Colors.textSecondary)
            }

            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                if loading && hooks.isEmpty {
                    HStack(spacing: WTheme.Spacing.xs) {
                        ProgressView()
                            .controlSize(.small)
                        Text("Loading…")
                            .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                } else if hooks.isEmpty {
                    HStack(spacing: WTheme.Spacing.sm) {
                        Image(systemName: "shield.slash")
                            .font(.wotannScaled(size: 17, weight: .regular))
                            .foregroundStyle(WTheme.Colors.textTertiary)
                            .accessibilityHidden(true)
                        Text(connectionManager.isPaired
                             ? "No hooks registered."
                             : "Pair with the daemon to see hooks.")
                            .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                } else {
                    ForEach(hooks) { hook in
                        hookRow(hook)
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

    private func hookRow(_ hook: HookInfo) -> some View {
        HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
            VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                Text(hook.name)
                    .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                Text("\(hook.event) · \(hook.kind)")
                    .font(.wotannScaled(size: 11, weight: .regular, design: .monospaced))
                    .foregroundStyle(WTheme.Colors.textSecondary)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: WTheme.Spacing.xxs) {
                Text(hook.profile.uppercased())
                    .font(.wotannScaled(size: 10, weight: .semibold))
                    .tracking(WTheme.Tracking.caption)
                    .foregroundStyle(WTheme.Colors.primary)
                    .padding(.horizontal, WTheme.Spacing.xs)
                    .padding(.vertical, 2)
                    .background(WTheme.Colors.primary.opacity(0.15))
                    .clipShape(Capsule())
                Text("priority \(hook.priority)")
                    .font(.wotannScaled(size: 10, weight: .regular, design: .monospaced))
                    .foregroundStyle(WTheme.Colors.textTertiary)
            }
        }
        .padding(WTheme.Spacing.sm)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(hook.name), \(hook.event), \(hook.kind), profile \(hook.profile), priority \(hook.priority)")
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
