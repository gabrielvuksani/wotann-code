import SwiftUI

// MARK: - AutoDetectedCard

/// 88pt card surfaced at the top of the pairing wizard when Bonjour discovers
/// a WOTANN desktop on the local network. Tapping the CTA triggers a one-tap
/// pair to the discovered host. The amber status dot pulses while pairing is
/// in progress, turning steady once paired or idle.
///
/// Polish: tokenized to `WTheme.Colors.surface` so the card matches the rest
/// of the wizard surfaces in both light and dark mode.
struct AutoDetectedCard: View {
    /// Human-readable Mac name (e.g. "Gabriel's MacBook Pro").
    let deviceName: String
    /// True while the pairing handshake is underway.
    let isPairing: Bool
    /// Tapped when the user accepts the auto-detected connection.
    let onConnect: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        HStack(spacing: WTheme.Spacing.md) {
            // Mac icon tile
            ZStack {
                RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous)
                    .fill(WTheme.Colors.primary.opacity(0.12))

                Image(systemName: "desktopcomputer")
                    .font(.wotannScaled(size: 24, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.primary)
            }
            .frame(width: 56, height: 56)
            .accessibilityHidden(true)

            // Name + status
            VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                HStack(spacing: WTheme.Spacing.xs) {
                    Circle()
                        .fill(isPairing ? WTheme.Colors.warning : WTheme.Colors.success)
                        .frame(width: 8, height: 8)
                        .opacity(pulse && isPairing ? 0.35 : 1.0)
                        .animation(
                            (isPairing && !reduceMotion)
                            ? .easeInOut(duration: 0.9).repeatForever(autoreverses: true)
                            : .linear(duration: 0),
                            value: pulse
                        )

                    Text(isPairing ? "Pairing…" : "Detected on LAN")
                        .font(.wotannScaled(size: 12, weight: .medium, design: .rounded))
                        .tracking(WTheme.Tracking.caption)
                        .foregroundStyle(WTheme.Colors.textSecondary)
                        .lineLimit(1)
                }

                Text(deviceName)
                    .font(.wotannScaled(size: 17, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                    .lineLimit(1)
            }

            Spacer()

            // 44pt one-tap CTA
            Button(action: onConnect) {
                Text("Connect")
                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .padding(.horizontal, WTheme.Spacing.md)
                    .frame(minHeight: 44)
                    .background(
                        isPairing
                        ? WTheme.Colors.primary.opacity(0.4)
                        : WTheme.Colors.primary
                    )
                    .clipShape(Capsule())
            }
            .disabled(isPairing)
            .accessibilityLabel("Connect to \(deviceName)")
        }
        .padding(WTheme.Spacing.md)
        .frame(minHeight: 88)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                .stroke(WTheme.Colors.primary.opacity(0.3), lineWidth: 1)
        )
        .onAppear {
            if !reduceMotion { pulse = true }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Detected on LAN: \(deviceName), \(isPairing ? "pairing" : "ready to connect")")
    }
}

// MARK: - Preview

#Preview("AutoDetectedCard") {
    VStack(spacing: WTheme.Spacing.md) {
        AutoDetectedCard(
            deviceName: "Gabriel's MacBook Pro",
            isPairing: false,
            onConnect: {}
        )
        AutoDetectedCard(
            deviceName: "Studio Mac",
            isPairing: true,
            onConnect: {}
        )
    }
    .padding()
    .background(WTheme.Colors.background)
    .preferredColorScheme(.dark)
}
