import SwiftUI

// MARK: - HomeView

/// The Home tab. A scroll-driven vertical composition of section views.
/// Replaces the legacy `DashboardView` as the Tab 0 root.
///
/// Sections (from top, in order):
///   1. StatusRibbon           — engine latency + cost + provider chiclet
///   2. HeroAsk                — 120pt rounded-pill CTA
///   3. Where you left off     — first item of `appState.conversations`
///   4. LiveAgentsStrip        — only when `activeAgents.count > 0`
///   5. ProactiveCardDeck      — up to 3 swipeable cards (real-data only)
///   6. AmbientCrossDeviceView — paired-device avatars row
///   7. RecentConversationsStrip — 3 rows + "See all"
struct HomeView: View {
    @EnvironmentObject var appState: AppState
    @EnvironmentObject var connectionManager: ConnectionManager

    @State private var showAskComposer: Bool = false
    @State private var showVoiceSheet: Bool = false
    @State private var showEngineHealth: Bool = false
    @State private var showRemoteDesktop: Bool = false

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                    StatusRibbon(onTap: { showEngineHealth = true })

                    HeroAsk(
                        onTap: { showAskComposer = true },
                        onLongPress: { showVoiceSheet = true }
                    )

                    ComputerUseControlCard {
                        showRemoteDesktop = true
                    }

                    whereYouLeftOffSection

                    if !appState.activeAgents.isEmpty {
                        LiveAgentsStrip()
                    }

                    ProactiveCardDeck()

                    AmbientCrossDeviceView()

                    RecentConversationsStrip()
                }
                .padding(.horizontal, WTheme.Spacing.md)
                .padding(.bottom, 120) // leave space for floating Ask button
            }
            .background(WTheme.Colors.background)
            .navigationBarHidden(true)
            .refreshable {
                Haptics.shared.pullToRefresh()
                await appState.syncFromDesktop(using: connectionManager.rpcClient)
            }
            .sheet(isPresented: $showAskComposer) {
                AskComposer()
                    .environmentObject(appState)
                    .environmentObject(connectionManager)
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
            }
            .fullScreenCover(isPresented: $showVoiceSheet) {
                VoiceInputView(onSend: handleVoiceTranscript)
                    .environmentObject(appState)
            }
            .sheet(isPresented: $showEngineHealth) {
                EngineHealthSheet()
                    .environmentObject(connectionManager)
                    .environmentObject(appState)
                    .presentationDetents([.medium, .large])
            }
            .fullScreenCover(isPresented: $showRemoteDesktop) {
                RemoteDesktopView()
                    .environmentObject(connectionManager)
            }
        }
    }

    // MARK: - Where-you-left-off Section

    @ViewBuilder
    private var whereYouLeftOffSection: some View {
        if let conv = appState.conversations.sorted(by: { $0.updatedAt > $1.updatedAt }).first {
            Button {
                Haptics.shared.buttonTap()
                appState.activeConversationId = conv.id
                appState.activeTab = 1
            } label: {
                WhereYouLeftOffCard(conversation: conv)
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Voice Transcript Handler

    private func handleVoiceTranscript(_ transcript: String) {
        let trimmed = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            showVoiceSheet = false
            return
        }
        _ = appState.stagePromptDispatch(trimmed)
        showVoiceSheet = false
    }
}

// MARK: - ComputerUseControlCard

private struct ComputerUseControlCard: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: WTheme.Spacing.md) {
                Image(systemName: "cursorarrow")
                    .font(.wotannScaled(size: 24, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.primary)
                    .frame(width: 48, height: 48)
                    .background(WTheme.Colors.primary.opacity(0.12))
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                    HStack(spacing: WTheme.Spacing.xs) {
                        Text("COMPUTER USE")
                            .font(.wotannScaled(size: 11, weight: .semibold))
                            .tracking(WTheme.Tracking.wide)
                            .foregroundStyle(WTheme.Colors.textTertiary)
                        Circle()
                            .fill(connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.warning)
                            .frame(width: 6, height: 6)
                    }

                    Text("Desktop Control")
                        .font(WTheme.Typography.roundedHeadline)
                        .tracking(WTheme.Tracking.headline)
                        .foregroundStyle(WTheme.Colors.textPrimary)

                    Text(statusText)
                        .font(WTheme.Typography.footnoteStd)
                        .foregroundStyle(WTheme.Colors.textSecondary)
                        .lineLimit(2)
                }

                Spacer()

                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.wotannScaled(size: 20, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.primary)
                    .frame(width: 36, height: 36)
                    .accessibilityHidden(true)
            }
            .padding(WTheme.Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(WTheme.Colors.surface)
            .wLiquidGlass(
                in: RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open Desktop Control")
        .accessibilityHint(statusText)
    }

    private var statusText: String {
        if connectionManager.isConnected {
            return "Live screen, cursor, keyboard, scroll, drag, and shortcuts."
        }
        if connectionManager.isPaired {
            return "Paired. Reconnect to control your Mac."
        }
        return "Pair your Mac to enable screen, cursor, and keyboard control."
    }
}

// MARK: - WhereYouLeftOffCard

/// A 96pt card showing the last-updated conversation as a quick resume hook.
private struct WhereYouLeftOffCard: View {
    let conversation: Conversation

    var body: some View {
        HStack(spacing: WTheme.Spacing.md) {
            VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                Text("WHERE YOU LEFT OFF")
                    .font(.wotannScaled(size: 11, weight: .semibold))
                    .tracking(WTheme.Tracking.wide)
                    .foregroundStyle(WTheme.Colors.textTertiary)
                Text(conversation.title)
                    .font(WTheme.Typography.roundedHeadline)
                    .tracking(WTheme.Tracking.headline)
                    .foregroundStyle(WTheme.Colors.textPrimary)
                    .lineLimit(1)
                if !conversation.preview.isEmpty {
                    Text(conversation.preview)
                        .font(WTheme.Typography.footnoteStd)
                        .foregroundStyle(WTheme.Colors.textSecondary)
                        .lineLimit(1)
                }
            }
            Spacer()
            Image(systemName: "arrow.forward.circle.fill")
                .font(.wotannScaled(size: 28, weight: .semibold))
                .foregroundStyle(WTheme.Colors.primary)
                .accessibilityHidden(true)
        }
        .padding(WTheme.Spacing.md)
        .frame(height: 96)
        .frame(maxWidth: .infinity, alignment: .leading)
        // T7.3 — Home dashboard "Where you left off" card uses the
        // surface color underneath the glass so the rune background
        // never bleeds through. On iOS 26 the `.wLiquidGlass(in:)`
        // helper layers Liquid Glass on top; on iOS 18 it adds the
        // standard ultra-thin material + hairline ring.
        .background(WTheme.Colors.surface)
        .wLiquidGlass(
            in: RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Resume conversation: \(conversation.title)")
        .accessibilityHint("Opens the last conversation in Chat")
    }
}

// MARK: - Engine Health Sheet

/// A minimal engine-health drill-down. Populated entirely from live values
/// on `connectionManager`; no placeholder data.
private struct EngineHealthSheet: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @EnvironmentObject var appState: AppState
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    row(label: "Status", value: connectionManager.connectionStatus.rawValue)
                    row(label: "Mode", value: connectionManager.connectionMode.rawValue)
                    row(label: "Latency", value: latencyText)
                    row(label: "Encryption", value: connectionManager.connectionSecurity.rawValue)
                } header: {
                    sectionHeader("ENGINE")
                }
                .listRowBackground(WTheme.Colors.surface)

                Section {
                    row(label: "Provider", value: appState.currentProvider.capitalized)
                    row(label: "Model", value: appState.currentModel)
                    row(label: "Reconnects", value: "\(connectionManager.reconnectCount)")
                } header: {
                    sectionHeader("SESSION")
                }
                .listRowBackground(WTheme.Colors.surface)

                if let device = connectionManager.pairedDevice {
                    Section {
                        row(label: "Name", value: device.name)
                        row(label: "Host", value: "\(device.host):\(device.port)")
                    } header: {
                        sectionHeader("PAIRED DESKTOP")
                    }
                    .listRowBackground(WTheme.Colors.surface)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(WTheme.Colors.background)
            .navigationTitle("Engine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }

    private var latencyText: String {
        let ms = connectionManager.latencyMs
        if ms <= 0 { return "—" }
        return "\(Int(ms)) ms"
    }

    private func row(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.wotannScaled(size: 14, weight: .medium, design: .rounded))
                .foregroundStyle(WTheme.Colors.textSecondary)
            Spacer()
            Text(value)
                .font(.wotannScaled(size: 14, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textPrimary)
        }
    }
}
