import SwiftUI

// MARK: - PairedDevicesView

/// Manage paired desktop devices.
///
/// Polish notes:
/// - Section headers match Settings root.
/// - Empty state uses the shared `EmptyState` component for consistency.
/// - Connection dot has a soft glow that hints at status without being noisy.
struct PairedDevicesView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var showUnpairAlert = false

    var body: some View {
        List {
            if let device = connectionManager.pairedDevice {
                Section {
                    HStack(spacing: WTheme.Spacing.md) {
                        Image(systemName: "desktopcomputer")
                            .font(.wotannScaled(size: 22, weight: .semibold))
                            .foregroundStyle(WTheme.Colors.primary)
                            .frame(width: 44, height: 44)
                            .background(WTheme.Colors.primary.opacity(0.15))
                            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                            Text(device.name)
                                .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textPrimary)

                            Text("\(device.host):\(device.port)")
                                .font(.wotannScaled(size: 12, weight: .regular, design: .monospaced))
                                .foregroundStyle(WTheme.Colors.textSecondary)
                        }

                        Spacer()

                        ZStack {
                            Circle()
                                .fill((connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.error).opacity(0.2))
                                .frame(width: 18, height: 18)
                            Circle()
                                .fill(connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.error)
                                .frame(width: 10, height: 10)
                                .shadow(
                                    color: (connectionManager.isConnected ? WTheme.Colors.success : WTheme.Colors.error).opacity(0.6),
                                    radius: 4, x: 0, y: 0
                                )
                        }
                    }
                    .padding(.vertical, WTheme.Spacing.xxs)
                    .listRowBackground(WTheme.Colors.surface)

                    LabeledContent("Status") {
                        Text(connectionManager.connectionStatus.rawValue)
                            .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                            .foregroundStyle(
                                connectionManager.isConnected
                                    ? WTheme.Colors.success
                                    : WTheme.Colors.error
                            )
                    }
                    .listRowBackground(WTheme.Colors.surface)

                    LabeledContent("Paired On") {
                        Text(device.pairedAt, style: .date)
                            .font(.wotannScaled(size: 14, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    .listRowBackground(WTheme.Colors.surface)
                } header: {
                    sectionHeader("PAIRED DEVICE")
                }

                Section {
                    Button(role: .destructive) {
                        showUnpairAlert = true
                    } label: {
                        HStack(spacing: WTheme.Spacing.sm) {
                            Spacer()
                            Image(systemName: "link.badge.minus")
                                .font(.wotannScaled(size: 15, weight: .semibold))
                            Text("Unpair Device")
                                .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                            Spacer()
                        }
                        .frame(minHeight: 44)
                    }
                    .listRowBackground(WTheme.Colors.error.opacity(0.1))
                    .accessibilityLabel("Unpair this device")
                    .accessibilityHint("Disconnects from your desktop and removes pairing data")
                }
            } else {
                Section {
                    VStack(spacing: WTheme.Spacing.md) {
                        Image(systemName: "link.circle")
                            .font(.wotannScaled(size: 48, weight: .regular))
                            .foregroundStyle(WTheme.Colors.textTertiary)
                            .accessibilityHidden(true)
                        Text("No devices paired")
                            .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textPrimary)
                        Text("Go to the pairing screen to connect your desktop.")
                            .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, WTheme.Spacing.xl)
                }
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Paired Devices")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Unpair Device?", isPresented: $showUnpairAlert) {
            Button("Unpair", role: .destructive) {
                connectionManager.unpair()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This will disconnect and remove all pairing data.")
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }
}
