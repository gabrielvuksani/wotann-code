import SwiftUI

// MARK: - PINEntryView

/// 6-character PIN verification display with confirmation buttons.
///
/// Polish notes:
/// - Tokenized typography. Title scales with Dynamic Type now.
/// - PIN slots are larger (50pt-tall) with a subtle filled-shadow rhythm so
///   they read as a confident verification surface, not just text fields.
/// - Buttons standardized to 50pt min height to match Onboarding/Settings.
struct PINEntryView: View {
    let pin: String
    let onConfirm: () -> Void
    let onReject: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var revealed = false

    var body: some View {
        VStack(spacing: WTheme.Spacing.xl) {
            // Icon
            Image(systemName: "lock.shield.fill")
                .font(.wotannScaled(size: 48, weight: .semibold))
                .foregroundStyle(
                    LinearGradient(
                        colors: [WTheme.Colors.primary, .wotannCyan],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .accessibilityHidden(true)

            // Title
            VStack(spacing: WTheme.Spacing.sm) {
                Text("Verify Connection")
                    .font(.wotannScaled(size: 22, weight: .bold, design: .rounded))
                    .tracking(WTheme.Tracking.titleDisplay)
                    .foregroundStyle(WTheme.Colors.textPrimary)

                Text("Does this PIN match the one shown\non your desktop?")
                    .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .multilineTextAlignment(.center)
            }

            // PIN display
            HStack(spacing: WTheme.Spacing.sm) {
                ForEach(Array(pin.enumerated()), id: \.offset) { index, character in
                    Text(String(character))
                        .font(.wotannScaled(size: 32, weight: .bold, design: .monospaced))
                        .foregroundStyle(WTheme.Colors.textPrimary)
                        .frame(width: 44, height: 56)
                        .background(WTheme.Colors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous)
                                .strokeBorder(WTheme.Colors.primary.opacity(0.3), lineWidth: 1)
                        )
                        .scaleEffect(revealed ? 1.0 : 0.8)
                        .opacity(revealed ? 1.0 : 0)
                        .animation(
                            reduceMotion
                            ? .linear(duration: 0)
                            : WTheme.Animation.bouncy.delay(Double(index) * 0.08),
                            value: revealed
                        )
                }
            }
            .padding(.vertical, WTheme.Spacing.md)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("PIN: \(pin.map(String.init).joined(separator: " "))")

            // Buttons
            VStack(spacing: WTheme.Spacing.sm) {
                Button(action: onConfirm) {
                    HStack(spacing: WTheme.Spacing.xs) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.wotannScaled(size: 17, weight: .semibold))
                        Text("Yes, it matches")
                            .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                    }
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.success)
                    .foregroundStyle(.white)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .shadow(color: WTheme.Colors.success.opacity(0.25), radius: 12, x: 0, y: 4)
                }
                .accessibilityLabel("Confirm PIN matches")

                Button(action: onReject) {
                    HStack(spacing: WTheme.Spacing.xs) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.wotannScaled(size: 17, weight: .semibold))
                        Text("No, cancel pairing")
                            .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                    }
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.surface)
                    .foregroundStyle(WTheme.Colors.error)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous)
                            .strokeBorder(WTheme.Colors.error.opacity(0.3), lineWidth: 1)
                    )
                }
                .accessibilityLabel("Reject and cancel pairing")
            }
            .padding(.horizontal, WTheme.Spacing.xl)
        }
        .padding()
        .onAppear {
            withAnimation(reduceMotion ? .linear(duration: 0) : WTheme.Animation.smooth) {
                revealed = true
            }
        }
    }
}

#Preview {
    PINEntryView(pin: "847293", onConfirm: {}, onReject: {})
        .background(WTheme.Colors.background)
        .preferredColorScheme(.dark)
}
