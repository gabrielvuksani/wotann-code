import SwiftUI

// MARK: - SettingsView

/// All app settings panels.
struct SettingsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @EnvironmentObject var appState: AppState
    @AppStorage("biometricLockEnabled") private var biometricLock = false
    @AppStorage("autoConnectEnabled") private var autoConnect = true
    @AppStorage("notificationsEnabled") private var notifications = true
    @AppStorage("hapticFeedback") private var hapticFeedback = true
    // V9 T14.4 — opt-in barge-in voice mode. When ON the voice surface
    // activates `DuplexVoiceSession` in parallel with the regular recording
    // path so the user can interrupt the assistant.
    @AppStorage("voiceBargeInEnabled") private var voiceBargeIn = false
    @State private var showUnpairAlert = false
    @State private var showDispatchFromDeepLink = false
    @State private var healthKitService = HealthKitService()
    @State private var localSendService = LocalSendService()
    // PHASE C — GDPR + Trust UI state
    @State private var gdprExportMessage: String?
    @State private var gdprDeleteConfirmShowing = false
    @State private var remoteEndpointDraft = ""
    @State private var remoteEndpointMessage: String?
    @State private var remoteEndpointBusy = false
    // Cross-surface parity (HIGH): the small-model amplifier badge that
    // already exists on the TUI status bar (src/ui/components/v3/ModelTierBadge.tsx)
    // is mounted into the active iOS Settings tab here so users see the
    // same "running on a 4B model — t" / "running on a 70B model — L"
    // signal across surfaces. Reads AppState.currentModel as the active-
    // model source; falls back gracefully when no model is selected yet.
    @State private var modelAmplifierService: ModelAmplifierService?

    var body: some View {
        NavigationStack {
            List {
                connectionSection
                remoteAccessSection
                modelIntelligenceSection
                toolsSection
                healthInsightsSection
                fileSharingSection
                appearanceSection
                voiceSection
                privacySection
                notificationSection
                dataSection
                aboutSection
                unpairSection
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(WTheme.Colors.background)
            .navigationTitle("Settings")
            .navigationDestination(isPresented: $showDispatchFromDeepLink) {
                DispatchView()
            }
            .onAppear {
                if appState.deepLinkDestination == "dispatch" {
                    appState.deepLinkDestination = nil
                    showDispatchFromDeepLink = true
                }
            }
            .alert("Unpair Device?", isPresented: $showUnpairAlert) {
                Button("Unpair", role: .destructive) {
                    connectionManager.unpair()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This will disconnect from your desktop and remove all pairing data.")
            }
        }
    }

    // MARK: - Sections

    private var connectionSection: some View {
        Section {
            HStack(spacing: WTheme.Spacing.sm) {
                Image(systemName: connectionManager.isConnected ? "wifi" : "wifi.slash")
                    .foregroundColor(connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.error)
                    .frame(width: WTheme.IconSize.md)
                Text(connectionManager.connectionStatus.rawValue)
                    .foregroundColor(WTheme.Colors.textPrimary)
                Spacer()
                // Status glow dot
                Circle()
                    .fill(connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.error)
                    .frame(width: 8, height: 8)
                    .shadow(
                        color: connectionManager.isConnected
                            ? WTheme.Colors.success.opacity(0.5)
                            : WTheme.Colors.error.opacity(0.5),
                        radius: 4, x: 0, y: 0
                    )
                    .animation(WTheme.Animation.smooth, value: connectionManager.isConnected)
            }

            if let device = connectionManager.pairedDevice {
                LabeledContent("Desktop") {
                    Text(device.name)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                LabeledContent("Host") {
                    Text("\(device.host):\(device.port)")
                        .font(WTheme.Typography.code)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                LabeledContent("Paired") {
                    Text(device.pairedAt, style: .date)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                HStack {
                    Label("Security", systemImage: connectionManager.isEncrypted ? "lock.fill" : "lock.open.fill")
                    Spacer()
                    Text(connectionManager.connectionSecurity.rawValue)
                        .foregroundColor(connectionManager.isEncrypted ? WTheme.Colors.success : WTheme.Colors.warning)
                        .font(WTheme.Typography.caption)
                }

                if let warning = connectionManager.encryptionWarning {
                    HStack(spacing: WTheme.Spacing.sm) {
                        Image(systemName: "exclamationmark.shield.fill")
                            .foregroundColor(WTheme.Colors.warning)
                        Text(warning)
                            .font(WTheme.Typography.caption)
                            .foregroundColor(WTheme.Colors.warning)
                    }
                    .padding(.vertical, WTheme.Spacing.xs)
                }
            }

            Toggle("Auto-connect when nearby", isOn: $autoConnect)
                .tint(WTheme.Colors.primary)
                .accessibilityLabel("Auto-connect when nearby")
                .accessibilityHint("Automatically connect to your desktop when on the same network")
        } header: {
            Text("Connection")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - Remote Access

    private var remoteAccessSection: some View {
        Section {
            let access = connectionManager.remoteAccess
            let endpoints = access.endpoints.isEmpty
                ? (connectionManager.pairedDevice?.remoteEndpoints ?? [])
                : access.endpoints

            LabeledContent("Status") {
                Label(
                    access.displayStatus,
                    systemImage: access.isReady ? "checkmark.circle.fill" : "network.slash"
                )
                .font(.wotannScaled(size: 13, weight: .semibold, design: .rounded))
                .foregroundStyle(access.isReady ? WTheme.Colors.success : WTheme.Colors.warning)
            }

            Text(access.message)
                .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textSecondary)

            if !endpoints.isEmpty {
                ForEach(endpoints) { endpoint in
                    LabeledContent(endpoint.displayName) {
                        Text("\(endpoint.scheme)://\(endpoint.host):\(endpoint.port)")
                            .font(WTheme.Typography.code)
                            .foregroundColor(WTheme.Colors.textSecondary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.72)
                    }
                }
            } else {
                ForEach(access.setupOptions) { option in
                    VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
                        HStack(spacing: WTheme.Spacing.xs) {
                            Image(systemName: option.recommended ? "sparkles" : "link")
                                .font(.wotannScaled(size: 12, weight: .semibold))
                                .foregroundStyle(option.recommended ? WTheme.Colors.primary : WTheme.Colors.textTertiary)
                            Text(option.label)
                                .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textPrimary)
                        }
                        Text(option.detail)
                            .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)

                        if let command = option.command {
                            Text(command)
                                .font(WTheme.Typography.code)
                                .foregroundStyle(WTheme.Colors.textTertiary)
                                .lineLimit(2)
                                .minimumScaleFactor(0.72)
                        }

                        if let urlString = option.url, let url = URL(string: urlString) {
                            Link(destination: url) {
                                Label("Open setup", systemImage: "arrow.up.right")
                                    .font(.wotannScaled(size: 12, weight: .semibold, design: .rounded))
                            }
                        }
                    }
                    .padding(.vertical, WTheme.Spacing.xxs)
                }
            }

            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                Text("Configure Remote URL")
                    .font(.wotannScaled(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)

                TextField("wss://your-host.example", text: $remoteEndpointDraft)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .font(WTheme.Typography.code)
                    .disabled(remoteEndpointBusy)

                HStack(spacing: WTheme.Spacing.sm) {
                    Button {
                        saveRemoteEndpoint()
                    } label: {
                        Label("Save", systemImage: "checkmark.circle.fill")
                    }
                    .disabled(remoteEndpointBusy || remoteEndpointDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    Button(role: .destructive) {
                        clearRemoteEndpoint()
                    } label: {
                        Label("Clear", systemImage: "trash")
                    }
                    .disabled(remoteEndpointBusy)
                }
                .buttonStyle(.plain)

                if !connectionManager.isConnected {
                    Text("Not connected right now. Save will stage this URL on iPhone and sync it to the daemon on the next connection.")
                        .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.warning)
                }

                if let message = remoteEndpointMessage {
                    Text(message)
                        .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)
                }
            }
            .padding(.vertical, WTheme.Spacing.xxs)

            Button {
                HapticService.shared.trigger(.buttonTap)
                Task {
                    await connectionManager.syncConfigFromDesktop()
                }
            } label: {
                Label("Refresh", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.plain)
        } header: {
            Text("Remote Access")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private func saveRemoteEndpoint() {
        let url = remoteEndpointDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty else { return }
        remoteEndpointBusy = true
        remoteEndpointMessage = "Saving remote endpoint..."
        HapticService.shared.trigger(.buttonTap)

        Task { @MainActor in
            do {
                if connectionManager.isConnected {
                    let access = try await connectionManager.configureRemoteAccess(url: url)
                    remoteEndpointMessage = access.isReady
                        ? "Remote endpoint saved. iOS will use it when local Wi-Fi is unavailable."
                        : access.message
                } else {
                    connectionManager.stageRemoteAccessURL(url)
                    remoteEndpointMessage = "Remote endpoint staged on iPhone. It will sync automatically the next time this app reaches the daemon."
                }
                remoteEndpointDraft = ""
                HapticService.shared.trigger(.success)
            } catch {
                remoteEndpointMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
            remoteEndpointBusy = false
        }
    }

    private func clearRemoteEndpoint() {
        remoteEndpointBusy = true
        remoteEndpointMessage = "Clearing remote endpoint..."
        HapticService.shared.trigger(.buttonTap)

        Task { @MainActor in
            do {
                if connectionManager.isConnected {
                    let access = try await connectionManager.clearRemoteAccessEndpoint()
                    remoteEndpointMessage = access.message
                } else {
                    connectionManager.stageRemoteAccessURL("")
                    remoteEndpointMessage = "Staged remote endpoint cleared on this iPhone. Connect to the daemon to clear a URL already saved on the Mac."
                }
                remoteEndpointDraft = ""
                HapticService.shared.trigger(.success)
            } catch {
                remoteEndpointMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
            remoteEndpointBusy = false
        }
    }

    // MARK: - Model Intelligence (small-model amplifier badge + profile)

    private var modelIntelligenceSection: some View {
        Section {
            if appState.currentModel.isEmpty {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "questionmark.circle")
                        .foregroundColor(WTheme.Colors.textTertiary)
                        .frame(width: WTheme.IconSize.md)
                    Text("No model selected yet — pick one in Providers")
                        .font(WTheme.Typography.subheadline)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            } else if let service = modelAmplifierService {
                if #available(iOS 16.0, *) {
                    ModelTierBadgeView(
                        service: service,
                        modelId: appState.currentModel
                    )
                } else {
                    Text("Model tier badge requires iOS 16+")
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            } else {
                HStack(spacing: WTheme.Spacing.sm) {
                    ProgressView()
                        .scaleEffect(0.7)
                    Text("Loading amplifier profile…")
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
                .task {
                    if modelAmplifierService == nil {
                        modelAmplifierService = ModelAmplifierService(
                            rpc: connectionManager.rpcClient
                        )
                    }
                }
            }
        } header: {
            Text("Model Intelligence")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        } footer: {
            Text("Shows the current model's size tier and the active small-model amplifier configuration. Tap the badge to inspect the full profile.")
                .font(WTheme.Typography.caption2)
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .listRowBackground(WTheme.Colors.surface)
        .onAppear {
            if modelAmplifierService == nil && !appState.currentModel.isEmpty {
                modelAmplifierService = ModelAmplifierService(
                    rpc: connectionManager.rpcClient
                )
            }
        }
    }

    private var toolsSection: some View {
        Section {
            NavigationLink {
                IntelligenceDashboardView()
            } label: {
                Label("Intelligence", systemImage: "brain.head.profile.fill")
            }

            NavigationLink {
                MemoryBrowserView()
            } label: {
                Label("Memory", systemImage: "brain.head.profile")
            }

            NavigationLink {
                BlocksView()
            } label: {
                Label("Memory Blocks", systemImage: "rectangle.stack.fill")
            }

            NavigationLink {
                OperationsView()
            } label: {
                Label("Operations", systemImage: "gearshape.fill")
            }

            // V9 cross-surface parity (MEDIUM): Desktop has BuildPanel
            // driving build.run/status/cancel; iOS now exposes the same
            // flow via BuildView so phone users can dispatch a `wotann
            // build` run from the field.
            NavigationLink {
                BuildView()
            } label: {
                Label("Build", systemImage: "hammer.fill")
            }

            NavigationLink {
                TeamsView()
            } label: {
                Label("Teams", systemImage: "person.3.fill")
            }

            NavigationLink {
                SkillsBrowserView()
            } label: {
                Label("Skills", systemImage: "sparkles")
            }

            NavigationLink {
                ChannelStatusView()
            } label: {
                Label("Channels", systemImage: "bubble.left.and.bubble.right")
            }

            NavigationLink {
                PairedDevicesView()
            } label: {
                Label("Paired Devices", systemImage: "desktopcomputer")
            }

            // Round 18 — cross-device clipboard + file inbox
            NavigationLink {
                ClipboardSyncView()
            } label: {
                Label("Clipboard Sync", systemImage: "doc.on.clipboard")
            }

            NavigationLink {
                InboxView()
            } label: {
                Label("Inbox", systemImage: "tray.fill")
            }

            NavigationLink {
                ProviderSettings()
            } label: {
                Label("Providers", systemImage: "server.rack")
            }

            NavigationLink {
                DispatchView()
            } label: {
                Label("Dispatch Inbox", systemImage: "paperplane.fill")
            }

            NavigationLink {
                CostDashboardView()
            } label: {
                Label("Cost Dashboard", systemImage: "chart.bar.fill")
            }

            NavigationLink {
                AutopilotView()
            } label: {
                Label("Autopilot", systemImage: "bolt.circle.fill")
            }

            NavigationLink {
                WorkflowsView()
            } label: {
                Label("Workflows", systemImage: "arrow.triangle.branch")
            }

            NavigationLink {
                FileSearchView()
            } label: {
                Label("File Search", systemImage: "doc.text.magnifyingglass")
            }

            NavigationLink {
                DocReaderView()
            } label: {
                Label("Doc Reader", systemImage: "doc.richtext")
            }

            NavigationLink {
                DiagnosticsView()
            } label: {
                Label("Diagnostics", systemImage: "stethoscope")
            }

            // Audit H2 fix (2026-05-02): VerifierBadgeView was a zombie —
            // mounted only inside its own `#if DEBUG #Preview`, never in
            // production navigation. Surfaced here as a NavigationLink in
            // the Tools section so users can inspect verifier state on the
            // device (counterpart to desktop VerifierPanel.tsx). The view
            // reads `connectionManager.rpcClient` via @EnvironmentObject
            // and calls `viewModel.configure(rpcClient:)` in its own
            // `.task`, so no extra wiring is needed at this site.
            NavigationLink {
                VerifierBadgeView()
            } label: {
                Label("Verifier", systemImage: "checkmark.shield")
            }

            NavigationLink {
                OnDeviceAIView()
            } label: {
                Label("On-Device AI", systemImage: "cpu.fill")
            }
        } header: {
            Text("Tools & Services")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - Health Insights

    private var healthInsightsSection: some View {
        Section {
            NavigationLink {
                HealthInsightsSettingsView(healthKitService: healthKitService)
            } label: {
                HStack(spacing: WTheme.Spacing.sm) {
                    Label("Health Insights", systemImage: "heart.text.square.fill")
                    Spacer()
                    if healthKitService.isAuthorized {
                        Text("\(healthKitService.insights.count) insights")
                            .font(WTheme.Typography.subheadline)
                            .foregroundColor(WTheme.Colors.textTertiary)
                    } else {
                        Text("Not Connected")
                            .font(WTheme.Typography.subheadline)
                            .foregroundColor(WTheme.Colors.textTertiary)
                    }
                }
            }
        } header: {
            Text("Health Insights")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        } footer: {
            Text("Correlate HealthKit data with coding sessions for productivity insights.")
                .font(WTheme.Typography.caption2)
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - File Sharing (LocalSend)

    private var fileSharingSection: some View {
        Section {
            Toggle(isOn: Binding(
                get: { localSendService.isDiscovering },
                set: { newValue in
                    if newValue {
                        localSendService.startDiscovery()
                    } else {
                        localSendService.stopDiscovery()
                    }
                }
            )) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "antenna.radiowaves.left.and.right")
                        .foregroundColor(WTheme.Colors.primary)
                        .frame(width: WTheme.IconSize.md)
                    Text("LocalSend Discovery")
                }
            }
            .tint(WTheme.Colors.primary)
            .accessibilityLabel("LocalSend Discovery")
            .accessibilityHint("Enable local network file sharing via LocalSend protocol")

            if localSendService.isDiscovering {
                if localSendService.discoveredPeers.isEmpty {
                    HStack(spacing: WTheme.Spacing.sm) {
                        ProgressView()
                            .scaleEffect(0.8)
                        Text("Scanning for nearby devices...")
                            .font(WTheme.Typography.caption)
                            .foregroundColor(WTheme.Colors.textTertiary)
                    }
                } else {
                    ForEach(localSendService.discoveredPeers) { peer in
                        HStack(spacing: WTheme.Spacing.sm) {
                            Image(systemName: peerIcon(for: peer.deviceType))
                                .foregroundColor(WTheme.Colors.primary)
                                .frame(width: WTheme.IconSize.md)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(peer.name)
                                    .font(WTheme.Typography.subheadline)
                                    .foregroundColor(WTheme.Colors.textPrimary)
                                Text("\(peer.host):\(peer.port)")
                                    .font(WTheme.Typography.caption2)
                                    .foregroundColor(WTheme.Colors.textTertiary)
                            }
                            Spacer()
                            Circle()
                                .fill(WTheme.Colors.success)
                                .frame(width: 8, height: 8)
                                .shadow(
                                    color: WTheme.Colors.success.opacity(0.5),
                                    radius: 4, x: 0, y: 0
                                )
                        }
                    }
                }
            }

            if let error = localSendService.error {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundColor(WTheme.Colors.warning)
                    Text(error.localizedDescription)
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.warning)
                }
            }
        } header: {
            Text("File Sharing")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        } footer: {
            Text("Share files with nearby devices using the LocalSend protocol. Received files are injected into the active conversation.")
                .font(WTheme.Typography.caption2)
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private func peerIcon(for deviceType: String) -> String {
        switch deviceType {
        case "phone":   return "iphone"
        case "tablet":  return "ipad"
        case "desktop": return "desktopcomputer"
        case "laptop":  return "laptopcomputer"
        default:        return "externaldrive.connected.to.line.below"
        }
    }

    @AppStorage("colorScheme") private var colorSchemePreference = "dark"

    private var appearanceSection: some View {
        Section {
            NavigationLink {
                AppearanceSettings()
            } label: {
                HStack {
                    Label("Theme & Display", systemImage: "paintbrush.fill")
                    Spacer()
                    Text(colorSchemePreference.capitalized)
                        .font(WTheme.Typography.subheadline)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            }
        } header: {
            Text("Appearance")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var voiceSection: some View {
        // V9 T14.4 — Voice settings. Currently exposes the opt-in barge-in
        // toggle. Off by default — duplex audio uses the heavier
        // `.playAndRecord` AV session category which ducks other audio,
        // so users who want it enable it explicitly.
        Section {
            Toggle(isOn: $voiceBargeIn) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "waveform.and.mic")
                        .foregroundColor(WTheme.Colors.primary)
                        .frame(width: WTheme.IconSize.md)
                    VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                        Text("Enable barge-in")
                        Text("Let WOTANN listen while it speaks so you can interrupt mid-reply.")
                            .font(WTheme.Typography.caption)
                            .foregroundColor(WTheme.Colors.textTertiary)
                    }
                }
            }
            .tint(WTheme.Colors.primary)
            .accessibilityLabel("Enable barge-in voice mode")
            .accessibilityHint("When on, the voice input session keeps listening while the assistant speaks so you can interrupt it.")
        } header: {
            Text("Voice")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var privacySection: some View {
        Section {
            Toggle(isOn: $biometricLock) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "faceid")
                        .foregroundColor(WTheme.Colors.primary)
                        .frame(width: WTheme.IconSize.md)
                    Text("Face ID / Touch ID Lock")
                }
            }
            .tint(WTheme.Colors.primary)
            .accessibilityLabel("Face ID or Touch ID Lock")
            .accessibilityHint("Require biometric authentication to open the app")

            Toggle(isOn: $hapticFeedback) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "hand.tap.fill")
                        .foregroundColor(WTheme.Colors.primary)
                        .frame(width: WTheme.IconSize.md)
                    Text("Haptic Feedback")
                }
            }
            .tint(WTheme.Colors.primary)
            .accessibilityLabel("Haptic Feedback")
            .accessibilityHint("Enable or disable vibration feedback for interactions")

            // Cross-surface parity (HIGH — privacy): dedicated GDPR
            // export + delete entry. The inline "Data" section still
            // wires the same RPCs for backward compat; this entry is
            // the privacy-shaped doorway with share-sheet support.
            NavigationLink {
                PrivacySettingsView()
                    .environmentObject(connectionManager)
            } label: {
                Label("Privacy & Data", systemImage: "lock.shield")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }

            // Cross-surface parity (MEDIUM): TUI/CLI/macOS expose hook
            // profile management; iOS now lists registered hooks and
            // lets the user switch the active profile (minimal /
            // standard / strict) via hooks.setProfile.
            NavigationLink {
                HooksSettingsView()
                    .environmentObject(connectionManager)
            } label: {
                Label("Hooks & Guardrails", systemImage: "shield.lefthalf.filled")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }
        } header: {
            Text("Privacy & Security")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var notificationSection: some View {
        Section {
            NavigationLink {
                NotificationSettings()
            } label: {
                HStack {
                    Label("Notification Preferences", systemImage: "bell.fill")
                    Spacer()
                    Text(notifications ? "On" : "Off")
                        .font(WTheme.Typography.subheadline)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            }
        } header: {
            Text("Notifications")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var dataSection: some View {
        Section {
            Button {
                ConversationStore.shared.clearAll()
                HapticService.shared.trigger(.buttonTap)
            } label: {
                Label("Clear Conversation Cache", systemImage: "trash")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }
            .accessibilityLabel("Clear Conversation Cache")
            .accessibilityHint("Delete all cached conversation data from this device")

            LabeledContent("Cache Size") {
                Text(cacheSize)
                    .font(.wotannScaled(size: 14, design: .monospaced))
                    .foregroundColor(WTheme.Colors.textSecondary)
            }

            // PHASE C — GDPR Article 20 (Data Portability) — calls daemon
            // gdpr.export RPC which bundles ~/.wotann into a tar.gz on the
            // paired desktop and reports the artifact path. App Store
            // expects this entry to be reachable from inside the app.
            Button {
                Task { @MainActor in
                    do {
                        let response = try await connectionManager.rpcClient.send(
                            "gdpr.export", params: [:]
                        )
                        if let path = response.result?.objectValue?["path"]?.stringValue {
                            gdprExportMessage = "Exported to: \(path)"
                        } else {
                            gdprExportMessage = "Export failed — check daemon logs"
                        }
                    } catch {
                        gdprExportMessage = "Error: \(error.localizedDescription)"
                    }
                }
                HapticService.shared.trigger(.buttonTap)
            } label: {
                Label("Export My Data (GDPR Article 20)", systemImage: "square.and.arrow.up.on.square")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }
            if let msg = gdprExportMessage {
                Text(msg)
                    .font(.wotannScaled(size: 12))
                    .foregroundColor(WTheme.Colors.textSecondary)
            }

            // PHASE C — GDPR Article 17 (Right to Erasure) — destructive.
            Button(role: .destructive) {
                gdprDeleteConfirmShowing = true
            } label: {
                Label("Delete Everything (GDPR Article 17)", systemImage: "trash.slash")
                    .frame(minHeight: 44)
            }
            .alert("Delete all WOTANN data?", isPresented: $gdprDeleteConfirmShowing) {
                Button("Cancel", role: .cancel) {}
                Button("Delete", role: .destructive) {
                    Task { @MainActor in
                        do {
                            let response = try await connectionManager.rpcClient.send(
                                "gdpr.delete", params: ["confirm": .bool(true)]
                            )
                            if response.result?.objectValue?["ok"]?.boolValue == true {
                                gdprExportMessage = "Deleted: ~/.wotann"
                                ConversationStore.shared.clearAll()
                            } else {
                                gdprExportMessage = "Delete failed — check daemon logs"
                            }
                        } catch {
                            gdprExportMessage = "Error: \(error.localizedDescription)"
                        }
                    }
                }
            } message: {
                Text("Removes ~/.wotann (memory, cache, credentials) on the paired desktop. No recovery. Run Export first if you want a backup.")
            }

            // PHASE C — Workspace Trust (SB-N1 lift to UI surface).
            NavigationLink {
                WorkspaceTrustView()
                    .environmentObject(connectionManager)
            } label: {
                Label("Trusted Workspaces", systemImage: "checkmark.shield")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }

            // v9 cross-surface parity: TUI/CLI/macOS all have MCP server
            // management; iOS now uses MCPSettingsView, which extends the
            // existing list+toggle MCPListView with a dedicated add UI
            // (mcp.add) so phone users no longer need to SSH in to edit
            // wotann.yaml by hand.
            NavigationLink {
                MCPSettingsView()
                    .environmentObject(connectionManager)
            } label: {
                Label("MCP Servers", systemImage: "server.rack")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }

            // Cron + Schedule cross-surface parity (TUI /schedule + CLI
            // wotann cron/schedule). Combined view with tab switcher.
            NavigationLink {
                ScheduleView()
                    .environmentObject(connectionManager)
            } label: {
                Label("Scheduled Tasks", systemImage: "clock.badge")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }

            // H-E15: dead-letter queue surface so users can inspect
            // tasks that exhausted their retry budget. Without this UI
            // the DLQ accumulated silently on disk.
            NavigationLink {
                OfflineQueueDLQView()
            } label: {
                Label("Dead Letter Queue", systemImage: "tray.full")
                    .foregroundColor(WTheme.Colors.textPrimary)
                    .frame(minHeight: 44)
            }
        } header: {
            Text("Data")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var aboutSection: some View {
        Section {
            NavigationLink {
                AboutView()
            } label: {
                Label("About WOTANN", systemImage: "info.circle")
            }

            LabeledContent("Version") {
                Text(appVersionString)
                    .font(.wotannScaled(size: 14, design: .monospaced))
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
        } header: {
            Text("About")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .textCase(.uppercase)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private var unpairSection: some View {
        Section {
            Button(role: .destructive) {
                showUnpairAlert = true
            } label: {
                HStack(spacing: WTheme.Spacing.sm) {
                    Spacer()
                    Image(systemName: "link.badge.minus")
                        .font(.wotannScaled(size: 15, weight: .semibold))
                    Text("Unpair This Device")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    Spacer()
                }
                .frame(minHeight: 44)
            }
            .accessibilityLabel("Unpair This Device")
            .accessibilityHint("Disconnect from your desktop and remove all pairing data")
        }
        .listRowBackground(WTheme.Colors.error.opacity(0.1))
    }

    private var appVersionString: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(version) (\(build))"
    }

    private var cacheSize: String {
        let bytes = ConversationStore.shared.approximateSize()
        return ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }
}
