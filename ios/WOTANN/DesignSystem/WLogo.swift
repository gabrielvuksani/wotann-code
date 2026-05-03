import SwiftUI

// MARK: - WLogo
//
// Round 63 turn-27 — canonical brand mark unification (Lane P1 follow-up).
//
// This view is the iOS-side render of the SAME mark shipped at:
//   branding/wotann-logo-mark.svg              (SVG source of truth)
//   branding/wotann-logo-{32,64,128,...}.png   (multi-res rasters)
//   ios/WOTANN/Assets.xcassets/AppIcon.appiconset/AppIcon.png  (OS icon)
//   desktop-app/src-tauri/icons/icon.{png,icns,ico}            (Desktop OS icon)
//   desktop-app/src/components/brand/WotannLogo.tsx            (Desktop in-app)
//
// Before this rewrite, WLogo drew an Apple-blue gradient W-zigzag — a
// completely different design from the gold-rune-on-navy WOTANN sigil
// shipped on every other surface, producing cross-surface visual
// inconsistency. We now match the canonical artwork verbatim:
//
//   * Navy (#0b1020) rounded-square backdrop (radius = 22.4% of side
//     — same ratio the SVG uses, mirrors iOS app-icon corner radius).
//   * Gold gradient ring (cx=128, cy=128, r=92, stroke-width=8) on
//     a 256-unit canvas.
//   * Gold W-rune zigzag glyph (M64,92 L96,174 L128,92 L160,174 L192,92,
//     stroke-width=14, round caps & joins).
//
// All sizes are normalised to a 256-unit reference frame and scaled
// linearly to the requested side length. Stroke widths therefore
// preserve their visual ratio at every render size.
//
// `bare: true` skips the navy backdrop so callers placing the mark on
// an existing WOTANN-themed surface (e.g. inside a chip or pill) get
// the gold rune-W on the host's background.

struct WLogo: View {
    let size: CGFloat
    var glowRadius: CGFloat = 0
    var bare: Bool = false

    private static let canvas: CGFloat = 256
    private static let cornerRatio: CGFloat = 56.0 / 256.0
    private static let ringRadiusRatio: CGFloat = 92.0 / 256.0
    private static let ringStrokeRatio: CGFloat = 8.0 / 256.0
    private static let glyphStrokeRatio: CGFloat = 14.0 / 256.0

    private var goldGradient: LinearGradient {
        LinearGradient(
            colors: [
                Color(red: 0.831, green: 0.686, blue: 0.216),  // #d4af37
                Color(red: 0.949, green: 0.812, blue: 0.420),  // #f2cf6b
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    private var navy: Color {
        Color(red: 0.043, green: 0.063, blue: 0.125) // #0b1020
    }

    var body: some View {
        ZStack {
            if !bare {
                RoundedRectangle(cornerRadius: size * Self.cornerRatio, style: .continuous)
                    .fill(navy)
            }
            // Ring inset so its outer edge sits at r=92 in the 256-unit
            // canvas. Inset = 256/2 - 92 = 36 (in canvas units), scaled
            // proportionally to the rendered side.
            Circle()
                .stroke(goldGradient, lineWidth: size * Self.ringStrokeRatio)
                .padding(size * 36.0 / Self.canvas)
            WRuneShape()
                .stroke(
                    goldGradient,
                    style: StrokeStyle(
                        lineWidth: size * Self.glyphStrokeRatio,
                        lineCap: .round,
                        lineJoin: .round
                    )
                )
        }
        .frame(width: size, height: size)
        .modifier(GlowModifier(color: Color(red: 0.949, green: 0.812, blue: 0.420), radius: glowRadius))
    }
}

// MARK: - WRuneShape
//
// Angular zigzag echoing Wotan's runestaff:
//   M64,92 → L96,174 → L128,92 → L160,174 → L192,92
// Coordinates are mapped from the 256-unit canvas to the rendered rect.

private struct WRuneShape: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 256.0
        let dx = rect.minX + (rect.width - 256.0 * s) / 2
        let dy = rect.minY + (rect.height - 256.0 * s) / 2
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: dx + x * s, y: dy + y * s)
        }
        var path = Path()
        path.move(to: p(64, 92))
        path.addLine(to: p(96, 174))
        path.addLine(to: p(128, 92))
        path.addLine(to: p(160, 174))
        path.addLine(to: p(192, 92))
        return path
    }
}

// MARK: - WLogoShape (legacy alias)
//
// Some prior iOS code referenced WLogoShape directly (the bezier-W
// shape) — typically inside Onboarding or splash. We keep the type
// name to avoid breaking those imports, but redirect it to the new
// rune glyph so legacy call sites pick up the canonical artwork
// without modification. Callers that strictly need the old multi-
// stroke W can revive the prior path from git history; the canonical
// product mark is the rune glyph.

struct WLogoShape: Shape {
    func path(in rect: CGRect) -> Path {
        WRuneShape().path(in: rect)
    }
}

// MARK: - Glow Modifier (conditional)

private struct GlowModifier: ViewModifier {
    let color: Color
    let radius: CGFloat

    func body(content: Content) -> some View {
        if radius > 0 {
            content
                .shadow(color: color.opacity(0.5), radius: radius)
                .shadow(color: color.opacity(0.25), radius: radius * 0.5)
        } else {
            content
        }
    }
}

// MARK: - Preview

#Preview("WOTANN Mark sizes") {
    VStack(spacing: 32) {
        HStack(spacing: 32) {
            WLogo(size: 32)
            WLogo(size: 48, glowRadius: 12)
            WLogo(size: 72, glowRadius: 20)
            WLogo(size: 88, glowRadius: 30)
        }
        HStack(spacing: 32) {
            WLogo(size: 32, bare: true)
            WLogo(size: 48, bare: true)
            WLogo(size: 72, bare: true)
        }
    }
    .padding(40)
    .background(Color.black)
    .preferredColorScheme(.dark)
}
