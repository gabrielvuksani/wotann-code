import SwiftUI
@preconcurrency import CoreNFC

// MARK: - PairingView

/// Landing screen: scan QR code from desktop to connect.
///
/// Polish notes:
/// - Buttons standardized to 50pt min height and consistent padding so the
///   primary/secondary/tertiary button rhythm matches Onboarding + Settings.
/// - Replaced `.font(.title3)` icon-only fonts with `.wotannScaled(...)`
///   tokens for proper Dynamic Type behavior.
/// - Section eyebrows + step pills now share the same uppercase label
///   typography used across the rest of the app.
struct PairingView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var showScanner = false
    @State private var manualHost = ""
    @State private var manualPort = "3849"
    @State private var errorMessage: String?
    @State private var isPairing = false
    @State private var showManual = false
    @State private var logoScale: CGFloat = 0.8
    @State private var logoOpacity: Double = 0
    @State private var isScanning = false
    @State private var discoveredHost: String?
    @State private var nfcService = NFCPairingService()

    var body: some View {
        NavigationStack {
            ZStack {
                // Background gradient — anchored to tokens so light mode flows naturally.
                LinearGradient(
                    colors: [
                        WTheme.Colors.background,
                        WTheme.Colors.primary.opacity(0.05),
                        WTheme.Colors.background,
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                VStack(spacing: WTheme.Spacing.xl) {
                    Spacer()

                    // Logo
                    VStack(spacing: WTheme.Spacing.md) {
                        WLogo(size: 72, glowRadius: 20)
                            .scaleEffect(logoScale)
                            .opacity(logoOpacity)
                            .accessibilityHidden(true)

                        Text("WOTANN")
                            .font(.wotannScaled(size: 40, weight: .black, design: .rounded))
                            .tracking(WTheme.Tracking.tighter)
                            .foregroundStyle(WTheme.Colors.textPrimary)

                        Text("The All-Father of AI")
                            .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }

                    Spacer()

                    // Step indicator — labels kept short so all three fit
                    // without truncation on the narrow 3-chip row.
                    HStack(spacing: WTheme.Spacing.sm) {
                        StepPill(number: 1, label: "Open Mac", isActive: !isPairing)
                        StepPill(number: 2, label: "Pair", isActive: !isPairing)
                        StepPill(number: 3, label: "Connected", isActive: connectionManager.isPaired)
                    }
                    .padding(.horizontal, WTheme.Spacing.xl)

                    // Scan button cluster
                    VStack(spacing: WTheme.Spacing.sm) {
                        // Primary: Scan QR
                        Button {
                            showScanner = true
                        } label: {
                            HStack(spacing: WTheme.Spacing.sm) {
                                Image(systemName: "qrcode.viewfinder")
                                    .font(.wotannScaled(size: 18, weight: .semibold))
                                Text("Scan QR Code")
                                    .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                            }
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .padding(.vertical, WTheme.Spacing.xs)
                            .background(WTheme.Colors.primary)
                            .foregroundStyle(.white)
                            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                            .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
                        }
                        .disabled(isPairing)
                        .accessibilityLabel("Scan QR code from desktop")

                        // Secondary: Scan local network
                        Button {
                            isScanning = true
                            discoveredHost = nil
                            Task { @MainActor in
                                let discovery = BonjourDiscovery()
                                discovery.startDiscovery()
                                let deadline = Date().addingTimeInterval(10)
                                while Date() < deadline {
                                    try? await Task.sleep(nanoseconds: 500_000_000)
                                    if let found = discovery.discoveredHosts.first {
                                        discoveredHost = found.host
                                        isScanning = false
                                        let info = ConnectionManager.PairingInfo(
                                            id: "bonjour-\(UUID().uuidString.prefix(8))",
                                            pin: "000000",
                                            host: found.host,
                                            port: Int(found.port)
                                        )
                                        isPairing = true
                                        do {
                                            try await connectionManager.pair(with: info)
                                            HapticService.shared.trigger(.pairingSuccess)
                                        } catch {
                                            errorMessage = "Could not connect to \(found.host):\(found.port)"
                                            HapticService.shared.trigger(.pairingFailed)
                                        }
                                        isPairing = false
                                        discovery.stopDiscovery()
                                        return
                                    }
                                }
                                isScanning = false
                                errorMessage = "No WOTANN desktop found on this network. Make sure the desktop app is running."
                                discovery.stopDiscovery()
                            }
                        } label: {
                            HStack(spacing: WTheme.Spacing.sm) {
                                if isScanning {
                                    ProgressView()
                                        .progressViewStyle(.circular)
                                        .controlSize(.small)
                                        .tint(WTheme.Colors.primary)
                                } else {
                                    Image(systemName: "wifi")
                                        .font(.wotannScaled(size: 18, weight: .semibold))
                                }
                                Text(isScanning ? "Scanning…" : "Scan Network")
                                    .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                            }
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .padding(.vertical, WTheme.Spacing.xs)
                            .background(WTheme.Colors.surface)
                            .foregroundStyle(WTheme.Colors.primary)
                            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous)
                                    .stroke(WTheme.Colors.primary.opacity(0.3), lineWidth: 1)
                            )
                        }
                        .disabled(isPairing || isScanning)
                        .accessibilityLabel(isScanning ? "Scanning network" : "Scan local network for WOTANN desktop")

                        if NFCPairingService.isAvailable {
                            Button {
                                handleNFCPairing()
                            } label: {
                                HStack(spacing: WTheme.Spacing.sm) {
                                    Image(systemName: "wave.3.right")
                                        .font(.wotannScaled(size: 18, weight: .semibold))
                                    Text("NFC Tap to Pair")
                                        .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                                }
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .padding(.vertical, WTheme.Spacing.xs)
                                .background(WTheme.Colors.surface)
                                .foregroundStyle(WTheme.Colors.primary)
                                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous)
                                        .stroke(WTheme.Colors.primary.opacity(0.3), lineWidth: 1)
                                )
                            }
                            .disabled(isPairing)
                            .accessibilityLabel("Tap an NFC tag to pair")
                        }

                        Text("Make sure WOTANN is running on your Mac.\nScan the QR code or let the app find it on your network.")
                            .multilineTextAlignment(.center)
                            .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textTertiary)
                            .padding(.top, WTheme.Spacing.xs)
                    }
                    .padding(.horizontal, WTheme.Spacing.xl)

                    // Manual toggle
                    Button {
                        withAnimation(WTheme.Animation.smooth) {
                            showManual.toggle()
                        }
                    } label: {
                        Text(showManual ? "Hide manual connection" : "Or connect manually")
                            .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                            .foregroundStyle(WTheme.Colors.primary)
                    }
                    .accessibilityLabel(showManual ? "Hide manual connection" : "Show manual connection options")

                    // Manual connection
                    if showManual {
                        manualConnectionSection
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    }

                    // V9 T5.13 — "Continue without pairing" escape hatch.
                    continueWithoutPairingButton

                    // Error
                    if let error = errorMessage {
                        HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.wotannScaled(size: 13, weight: .semibold))
                                .foregroundStyle(WTheme.Colors.error)
                            Text(error)
                                .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                                .foregroundStyle(WTheme.Colors.error)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(WTheme.Spacing.md)
                        .background(WTheme.Colors.error.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                        .padding(.horizontal, WTheme.Spacing.xl)
                    }

                    // Loading
                    if isPairing {
                        HStack(spacing: WTheme.Spacing.sm) {
                            ProgressView()
                                .controlSize(.small)
                                .tint(WTheme.Colors.primary)
                            Text("Pairing…")
                                .font(.wotannScaled(size: 14, weight: .medium, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textSecondary)
                        }
                    }

                    Spacer()

                    // Footer
                    Text("Your data stays on your devices.\nAll communication is encrypted with AES-256-GCM.")
                        .multilineTextAlignment(.center)
                        .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textTertiary)
                        .padding(.bottom, WTheme.Spacing.md)
                }
            }
            .navigationTitle("")
            .sheet(isPresented: $showScanner) {
                QRScannerView { code in
                    showScanner = false
                    handleScannedCode(code)
                }
            }
            .onAppear {
                withAnimation(WTheme.Animation.gentle) {
                    logoScale = 1.0
                    logoOpacity = 1.0
                }
                wireRPCSubscriptionsIfPaired()
            }
            .onChange(of: connectionManager.isPaired) { _, paired in
                if paired {
                    wireRPCSubscriptionsIfPaired()
                }
            }
        }
    }

    // MARK: - RPC Subscription Wiring (T5.3 / T5.7)

    /// Attach the singleton RPC-backed services to the active client.
    private func wireRPCSubscriptionsIfPaired() {
        guard connectionManager.isPaired else { return }
        LiveActivityManager.shared.attachRPC(connectionManager.rpcClient)
        NotificationService.shared.attachRPC(connectionManager.rpcClient)
    }

    // MARK: - Continue Without Pairing (T5.13)

    /// Tertiary affordance that lets the user enter the main shell with
    /// no paired desktop.
    @ViewBuilder
    private var continueWithoutPairingButton: some View {
        Button {
            HapticService.shared.trigger(.buttonTap)
            connectionManager.isPaired = true
        } label: {
            Text("Continue without pairing")
                .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textTertiary)
                .underline()
                .padding(.vertical, WTheme.Spacing.xs)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Continue without pairing")
        .accessibilityHint("Enter the app without a paired desktop. Some features will require pairing.")
    }

    // MARK: - Manual Connection

    private var manualConnectionSection: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("MANUAL CONNECTION")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)
                .padding(.horizontal, WTheme.Spacing.xs)

            HStack(spacing: WTheme.Spacing.sm) {
                TextField("Host (e.g. 192.168.1.5)", text: $manualHost)
                    .textFieldStyle(.roundedBorder)
                    .font(.wotannScaled(size: 13, weight: .regular, design: .monospaced))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)

                TextField("Port", text: $manualPort)
                    .textFieldStyle(.roundedBorder)
                    .font(.wotannScaled(size: 13, weight: .regular, design: .monospaced))
                    .frame(width: 70)
                    .keyboardType(.numberPad)

                Button("Connect") {
                    Task { await connectManually() }
                }
                .font(.wotannScaled(size: 13, weight: .semibold, design: .rounded))
                .foregroundStyle(WTheme.Colors.primary)
                .disabled(manualHost.isEmpty || isPairing)
            }
        }
        .padding(.horizontal, WTheme.Spacing.xl)
    }

    // MARK: - Actions

    private func handleScannedCode(_ code: String) {
        guard let info = connectionManager.parsePairingQR(code) else {
            errorMessage = "Invalid QR code. Please scan the code shown by `wotann link`."
            return
        }

        isPairing = true
        errorMessage = nil

        Task {
            do {
                try await connectionManager.pair(with: info)
            } catch {
                errorMessage = "Pairing failed: \(error.localizedDescription)"
            }
            isPairing = false
        }
    }

    private func handleNFCPairing() {
        isPairing = false
        errorMessage = nil

        nfcService.onPairingDataRead = { pairingData in
            let info = ConnectionManager.PairingInfo(
                id: pairingData.deviceId ?? UUID().uuidString,
                pin: pairingData.publicKey,
                host: pairingData.host,
                port: pairingData.port
            )

            isPairing = true
            Task {
                do {
                    try await connectionManager.pair(with: info)
                } catch {
                    errorMessage = "NFC pairing failed: \(error.localizedDescription)"
                }
                isPairing = false
            }
        }

        nfcService.startScanning()
    }

    private func connectManually() async {
        guard let port = Int(manualPort) else {
            errorMessage = "Invalid port number"
            return
        }

        isPairing = true
        errorMessage = nil

        let info = ConnectionManager.PairingInfo(
            id: "manual-\(UUID().uuidString.prefix(8))",
            pin: "000000",
            host: manualHost,
            port: port
        )

        do {
            try await connectionManager.pair(with: info)
        } catch {
            errorMessage = "Connection failed: \(error.localizedDescription)"
        }

        isPairing = false
    }
}

// MARK: - StepPill

/// A compact step indicator pill for the pairing flow.
private struct StepPill: View {
    let number: Int
    let label: String
    let isActive: Bool

    var body: some View {
        HStack(spacing: WTheme.Spacing.xs) {
            Text("\(number)")
                .font(.wotannScaled(size: 11, weight: .bold, design: .rounded))
                .foregroundStyle(isActive ? .white : WTheme.Colors.textTertiary)
                .frame(width: 18, height: 18)
                .background(isActive ? WTheme.Colors.primary : WTheme.Colors.surfaceAlt)
                .clipShape(Circle())

            Text(label)
                .font(.wotannScaled(size: 11, weight: .medium, design: .rounded))
                .foregroundStyle(isActive ? WTheme.Colors.textPrimary : WTheme.Colors.textTertiary)
                .lineLimit(1)
        }
        .padding(.horizontal, WTheme.Spacing.sm)
        .padding(.vertical, WTheme.Spacing.xs)
        .background(WTheme.Colors.surface)
        .clipShape(Capsule())
        .overlay(
            Capsule()
                .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
        )
        .animation(WTheme.Animation.smooth, value: isActive)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Step \(number): \(label)\(isActive ? ", active" : "")")
    }
}
