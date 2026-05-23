import SwiftUI
@preconcurrency import AVFoundation
@preconcurrency import Speech
import UserNotifications
import UIKit

// MARK: - OnboardingView

/// Phase E redesign: exactly 3 screens. Welcome -> Permissions -> First Pairing.
/// Pure background canvas, Apple blue primary accent, glowing runic "W".
/// Persists completion to `@AppStorage("hasCompletedOnboarding")`.
///
/// Polish notes:
/// - Tokenized everything to `WTheme.Spacing/Radius/Animation` so the
///   onboarding rhythm matches the rest of the app (Settings/Home/Pairing).
/// - Replaced bare `.foregroundStyle(.white)` with `WTheme.Colors.textPrimary`
///   so light mode looks correct (the spec called out Obsidian Precision but
///   Settings appearance toggle still flips to light).
/// - Buttons stay 50pt tall on the welcome/permission/pairing screens for a
///   confident bottom-anchored CTA, matching Settings' destructive button rhythm.
struct OnboardingView: View {
    @AppStorage("hasCompletedOnboarding") private var hasCompletedOnboarding = false
    @State private var currentPage = 0

    private let totalPages = 4

    var body: some View {
        ZStack {
            WTheme.Colors.background.ignoresSafeArea()

            VStack(spacing: 0) {
                // Page content
                TabView(selection: $currentPage) {
                    WelcomeScreen(onContinue: advance)
                        .tag(0)

                    PermissionsScreen(
                        onContinue: advance,
                        onSkip: advance
                    )
                    .tag(1)

                    RemoteAccessScreen(onContinue: advance)
                        .tag(2)

                    FirstPairingScreen(onComplete: finish)
                        .tag(3)
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .animation(WTheme.Animation.smooth, value: currentPage)

                // Page indicator
                PageDots(currentPage: currentPage, totalPages: totalPages)
                    .padding(.bottom, WTheme.Spacing.xl)
            }
        }
    }

    // MARK: - Navigation

    private func advance() {
        withAnimation(WTheme.Animation.smooth) {
            if currentPage < totalPages - 1 {
                currentPage += 1
            }
        }
    }

    private func finish() {
        withAnimation(WTheme.Animation.smooth) {
            hasCompletedOnboarding = true
        }
    }
}

// MARK: - PageDots

private struct PageDots: View {
    let currentPage: Int
    let totalPages: Int

    var body: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            ForEach(0..<totalPages, id: \.self) { index in
                Capsule()
                    .fill(
                        index == currentPage
                        ? WTheme.Colors.primary
                        : WTheme.Colors.textTertiary.opacity(0.3)
                    )
                    .frame(
                        width: index == currentPage ? 24 : 8,
                        height: 8
                    )
                    .animation(WTheme.Animation.bouncy, value: currentPage)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Step \(currentPage + 1) of \(totalPages)")
    }
}

// MARK: - Screen 1: Welcome

private struct WelcomeScreen: View {
    let onContinue: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        VStack(spacing: WTheme.Spacing.xl) {
            Spacer()

            // 96pt runic "W" glowing glyph
            Image(systemName: "w.square.fill")
                .font(.wotannScaled(size: 96, weight: .bold))
                .foregroundStyle(WTheme.Colors.primary)
                .shadow(color: WTheme.Colors.primary.opacity(0.7), radius: 30)
                .shadow(color: WTheme.Colors.primary.opacity(0.4), radius: 60)
                .scaleEffect(pulse ? 1.04 : 1.0)
                .animation(
                    reduceMotion
                    ? .linear(duration: 0)
                    : .easeInOut(duration: 1.8).repeatForever(autoreverses: true),
                    value: pulse
                )
                .accessibilityHidden(true)

            VStack(spacing: WTheme.Spacing.md) {
                // Title: 34pt rounded bold
                Text("WOTANN")
                    .font(.wotannScaled(size: 34, weight: .bold, design: .rounded))
                    .tracking(WTheme.Tracking.displayLarge)
                    .foregroundStyle(WTheme.Colors.textPrimary)

                // Tagline
                Text("The All-Father's companion for every model.")
                    .font(.wotannScaled(size: 17, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }

            Spacer()

            // Continue button — 50pt primary blue with subtle shadow
            Button(action: onContinue) {
                Text("Continue")
                    .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.primary)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
            }
            .padding(.horizontal, WTheme.Spacing.xl)
            .padding(.bottom, WTheme.Spacing.lg)
            .accessibilityLabel("Continue to permissions")
        }
        .onAppear {
            if !reduceMotion { pulse = true }
        }
    }
}

// MARK: - Screen 2: Permissions

private struct PermissionsScreen: View {
    let onContinue: () -> Void
    let onSkip: () -> Void

    @State private var notificationsGranted: Bool?
    @State private var microphoneGranted: Bool?
    @State private var localNetworkGranted: Bool?
    @State private var localNetworkProbing = false

    var body: some View {
        VStack(spacing: WTheme.Spacing.lg) {
            Spacer()
                .frame(height: WTheme.Spacing.xl)

            VStack(spacing: WTheme.Spacing.sm) {
                Text("Quick Setup")
                    .font(.wotannScaled(size: 28, weight: .bold, design: .rounded))
                    .tracking(WTheme.Tracking.displaySmall)
                    .foregroundStyle(WTheme.Colors.textPrimary)

                Text("Grant access to unlock WOTANN's features.")
                    .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }

            Spacer()

            VStack(spacing: WTheme.Spacing.sm) {
                PermissionRow(
                    icon: "bell.badge.fill",
                    title: "Notifications",
                    subtitle: "Task completions & approvals",
                    isGranted: notificationsGranted,
                    deniedTitle: "Off in Settings",
                    onEnable: requestNotifications,
                    onDeniedAction: openSettings
                )

                PermissionRow(
                    icon: "mic.fill",
                    title: "Voice Input",
                    subtitle: "Microphone + speech recognition",
                    isGranted: microphoneGranted,
                    deniedTitle: "Denied in Settings",
                    onEnable: requestMicrophone,
                    onDeniedAction: openSettings
                )

                PermissionRow(
                    icon: "network",
                    title: "Local Network",
                    subtitle: "Discover your Mac automatically",
                    isGranted: localNetworkGranted,
                    deniedTitle: "Off in Settings",
                    onEnable: triggerLocalNetwork,
                    onDeniedAction: openSettings
                )
            }
            .padding(.horizontal, WTheme.Spacing.lg)

            Spacer()

            VStack(spacing: WTheme.Spacing.sm) {
                Button(action: onContinue) {
                    Text("Continue")
                        .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(WTheme.Colors.primary)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                        .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
                }
                .accessibilityLabel("Continue to pairing")

                Button(action: onSkip) {
                    Text("Skip for now")
                        .font(.wotannScaled(size: 15, weight: .medium, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textTertiary)
                        .frame(minHeight: 44)
                }
                .accessibilityLabel("Skip permission setup")
            }
            .padding(.horizontal, WTheme.Spacing.xl)
            .padding(.bottom, WTheme.Spacing.lg)
        }
        .onAppear(perform: refreshStatuses)
        .onReceive(
            NotificationCenter.default.publisher(
                for: UIApplication.willEnterForegroundNotification,
            ),
        ) { _ in
            // The user may have gone to Settings, toggled Local Network ON
            // or OFF, and returned. Re-probe so the row's status reflects
            // the new system answer rather than the stale cached state.
            refreshStatuses()
        }
    }

    // MARK: - Permission Requests

    private func requestNotifications() {
        Task {
            let granted = await NotificationService.shared.requestPermission()
            await MainActor.run {
                withAnimation(WTheme.Animation.bouncy) {
                    notificationsGranted = granted
                }
            }
        }
    }

    private func requestMicrophone() {
        Task {
            let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
            let micGranted: Bool
            switch micStatus {
            case .authorized:
                micGranted = true
            case .notDetermined:
                micGranted = await AVCaptureDevice.requestAccess(for: .audio)
            default:
                micGranted = false
            }

            let speechStatus = SFSpeechRecognizer.authorizationStatus()
            let speechGranted: Bool
            switch speechStatus {
            case .authorized:
                speechGranted = true
            case .notDetermined:
                speechGranted = await withCheckedContinuation { continuation in
                    SFSpeechRecognizer.requestAuthorization { status in
                        continuation.resume(returning: status == .authorized)
                    }
                }
            default:
                speechGranted = false
            }

            await MainActor.run {
                withAnimation(WTheme.Animation.bouncy) {
                    microphoneGranted = micGranted && speechGranted
                }
            }
        }
    }

    private func openSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    /// Local Network has no explicit request API — a Bonjour browse triggers
    /// the system prompt the first time, and on subsequent calls we infer
    /// the user's answer by watching `NWBrowser.state` (`.waiting` → denied,
    /// `.ready` w/o failure → granted). The probe is idempotent: re-running
    /// it never reshows the system sheet once it's been answered.
    private func triggerLocalNetwork() {
        guard !localNetworkProbing else { return }
        localNetworkProbing = true

        Task { @MainActor in
            // Kick a short-lived Bonjour browse to surface the prompt on
            // first call. On subsequent calls this is a no-op as far as the
            // user is concerned (no prompt) but still primes the OS.
            let discovery = BonjourDiscovery()
            discovery.startDiscovery()
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            discovery.stopDiscovery()

            // Then probe the answer.
            let status = await LocalNetworkPermission.probe()
            withAnimation(WTheme.Animation.bouncy) {
                switch status {
                case .granted: localNetworkGranted = true
                case .denied:  localNetworkGranted = false
                case .unknown: localNetworkGranted = nil
                }
            }
            localNetworkProbing = false
        }
    }

    private func refreshStatuses() {
        // Notifications
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            DispatchQueue.main.async {
                switch settings.authorizationStatus {
                case .authorized, .provisional, .ephemeral:
                    notificationsGranted = true
                case .denied:
                    notificationsGranted = false
                default:
                    notificationsGranted = nil
                }
            }
        }

        // Voice input requires both microphone capture and Speech framework transcription.
        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        let speechStatus = SFSpeechRecognizer.authorizationStatus()
        if micStatus == .authorized && speechStatus == .authorized {
            microphoneGranted = true
        } else if micStatus == .denied || micStatus == .restricted || speechStatus == .denied || speechStatus == .restricted {
            microphoneGranted = false
        } else {
            microphoneGranted = nil
        }

        // Local Network — Apple doesn't expose a sync API, so we probe
        // asynchronously. The probe is safe to call repeatedly; it won't
        // reshow the system sheet once the user has answered it.
        guard !localNetworkProbing else { return }
        localNetworkProbing = true
        Task { @MainActor in
            let status = await LocalNetworkPermission.probe()
            withAnimation(WTheme.Animation.bouncy) {
                switch status {
                case .granted: localNetworkGranted = true
                case .denied:  localNetworkGranted = false
                case .unknown:
                    // Only fall back to nil if we still haven't seen any
                    // answer — preserves a previously-known good state
                    // across transient probe failures.
                    if localNetworkGranted == nil {
                        localNetworkGranted = nil
                    }
                }
            }
            localNetworkProbing = false
        }
    }
}

// MARK: - PermissionRow

private struct PermissionRow: View {
    let icon: String
    let title: String
    let subtitle: String
    let isGranted: Bool?
    let deniedTitle: String
    let onEnable: () -> Void
    let onDeniedAction: (() -> Void)?

    init(
        icon: String,
        title: String,
        subtitle: String,
        isGranted: Bool?,
        deniedTitle: String = "Denied",
        onEnable: @escaping () -> Void,
        onDeniedAction: (() -> Void)? = nil
    ) {
        self.icon = icon
        self.title = title
        self.subtitle = subtitle
        self.isGranted = isGranted
        self.deniedTitle = deniedTitle
        self.onEnable = onEnable
        self.onDeniedAction = onDeniedAction
    }

    var body: some View {
        HStack(spacing: WTheme.Spacing.md) {
            Image(systemName: icon)
                .font(.wotannScaled(size: 20, weight: .semibold))
                .foregroundStyle(WTheme.Colors.primary)
                .frame(width: 44, height: 44)
                .background(WTheme.Colors.primary.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)

                Text(subtitle)
                    .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .lineLimit(1)
            }

            Spacer()

            enableBadge
        }
        .padding(WTheme.Spacing.md)
        .frame(minHeight: 76)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title), \(subtitle), \(accessibilityStatusLabel)")
    }

    private var accessibilityStatusLabel: String {
        switch isGranted {
        case .some(true):  return "granted"
        case .some(false): return deniedTitle
        case .none:        return "tap Enable to grant"
        }
    }

    @ViewBuilder
    private var enableBadge: some View {
        switch isGranted {
        case .some(true):
            Image(systemName: "checkmark.circle.fill")
                .font(.wotannScaled(size: 22, weight: .semibold))
                .foregroundStyle(WTheme.Colors.success)
                .frame(minHeight: 44)
                .transition(.scale.combined(with: .opacity))
        case .some(false):
            if let onDeniedAction {
                Button(action: onDeniedAction) {
                    Text("Settings")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white)
                        .padding(.horizontal, WTheme.Spacing.md)
                        .frame(minHeight: 36)
                        .background(WTheme.Colors.primary)
                        .clipShape(Capsule())
                }
                .accessibilityLabel("Open Settings for \(title)")
            } else {
                Text(deniedTitle)
                    .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .frame(minHeight: 44)
            }
        case .none:
            Button(action: onEnable) {
                Text("Enable")
                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .padding(.horizontal, WTheme.Spacing.md)
                    .frame(minHeight: 36)
                    .background(WTheme.Colors.primary)
                    .clipShape(Capsule())
            }
            .accessibilityLabel("Enable \(title)")
        }
    }
}

// MARK: - Screen 3: Remote Access

private struct RemoteAccessScreen: View {
    let onContinue: () -> Void

    var body: some View {
        VStack(spacing: WTheme.Spacing.lg) {
            Spacer()
                .frame(height: WTheme.Spacing.xl)

            VStack(spacing: WTheme.Spacing.sm) {
                Image(systemName: "lock.shield.fill")
                    .font(.wotannScaled(size: 72, weight: .semibold))
                    .foregroundStyle(WTheme.Gradients.primary)
                    .accessibilityHidden(true)

                Text("Connect Anywhere")
                    .font(.wotannScaled(size: 28, weight: .bold, design: .rounded))
                    .tracking(WTheme.Tracking.displaySmall)
                    .foregroundStyle(WTheme.Colors.textPrimary)

                Text("Same Wi-Fi works automatically. Away from Wi-Fi, WOTANN uses a private Tailscale address, Cloudflare Tunnel, or a remote URL your daemon advertises.")
                    .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }

            Spacer()

            VStack(spacing: WTheme.Spacing.sm) {
                RemoteSetupRow(
                    icon: "checkmark.shield.fill",
                    title: "Recommended",
                    detail: "Install Tailscale on your Mac and iPhone, sign into the same tailnet, then WOTANN discovers the 100.x address."
                )

                RemoteSetupRow(
                    icon: "terminal.fill",
                    title: "Advanced",
                    detail: "Save a Cloudflare Tunnel or trusted reverse-proxy URL to ~/.wotann/remote-access.json on the Mac."
                )
            }
            .padding(.horizontal, WTheme.Spacing.lg)

            Spacer()

            Button(action: onContinue) {
                Text("Continue")
                    .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.primary)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
            }
            .padding(.horizontal, WTheme.Spacing.xl)
            .padding(.bottom, WTheme.Spacing.lg)
            .accessibilityLabel("Continue to pairing")
        }
    }
}

private struct RemoteSetupRow: View {
    let icon: String
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .top, spacing: WTheme.Spacing.md) {
            Image(systemName: icon)
                .font(.wotannScaled(size: 18, weight: .semibold))
                .foregroundStyle(WTheme.Colors.primary)
                .frame(width: 44, height: 44)
                .background(WTheme.Colors.primary.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                Text(detail)
                    .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(WTheme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
        )
    }
}

// MARK: - Screen 4: First Pairing

private struct FirstPairingScreen: View {
    let onComplete: () -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var connectionManager: ConnectionManager
    @State private var showWizard = false

    var body: some View {
        VStack(spacing: WTheme.Spacing.xl) {
            Spacer()

            Image(systemName: "link.circle.fill")
                .font(.wotannScaled(size: 80, weight: .regular))
                .foregroundStyle(WTheme.Colors.primary)
                .shadow(color: WTheme.Colors.primary.opacity(0.5), radius: 24)
                .accessibilityHidden(true)

            VStack(spacing: WTheme.Spacing.md) {
                Text("Link your Mac")
                    .font(.wotannScaled(size: 28, weight: .bold, design: .rounded))
                    .tracking(WTheme.Tracking.displaySmall)
                    .foregroundStyle(WTheme.Colors.textPrimary)

                Text("Pair WOTANN on your Mac to start commanding your AI agents.")
                    .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }

            Spacer()

            Button {
                showWizard = true
            } label: {
                Text("Start Pairing")
                    .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.primary)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
            }
            .padding(.horizontal, WTheme.Spacing.xl)
            .padding(.bottom, WTheme.Spacing.lg)
            .accessibilityLabel("Start pairing with desktop")
        }
        .fullScreenCover(isPresented: $showWizard) {
            PairingWizardView(onComplete: {
                showWizard = false
                onComplete()
            })
            .environmentObject(appState)
            .environmentObject(connectionManager)
        }
    }
}

// MARK: - Previews

#Preview("Onboarding - Dark") {
    OnboardingView()
        .environmentObject(AppState())
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.dark)
}

#Preview("Onboarding - Light") {
    OnboardingView()
        .environmentObject(AppState())
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.light)
}
