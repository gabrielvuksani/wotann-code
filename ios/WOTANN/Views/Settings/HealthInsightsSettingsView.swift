import SwiftUI

// MARK: - HealthInsightsSettingsView

/// Displays HealthKit-derived coding/wellness insights.
/// Accessed from the Health Insights section in SettingsView.
///
/// Polish notes:
/// - Section headers match Settings root pattern.
/// - "Connect HealthKit" CTA standardized to 50pt with the primary
///   gradient and a soft shadow.
/// - Insight rows now have a consistent leading icon tile rhythm.
struct HealthInsightsSettingsView: View {
    let healthKitService: HealthKitService

    var body: some View {
        List {
            authorizationSection

            if healthKitService.isAuthorized {
                insightsSection
            }

            if let error = healthKitService.error {
                errorSection(error)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Health Insights")
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: - Authorization

    private var authorizationSection: some View {
        Section {
            if healthKitService.isAuthorized {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.wotannScaled(size: 17, weight: .semibold))
                        .foregroundStyle(WTheme.Colors.success)
                        .accessibilityHidden(true)
                    Text("HealthKit Connected")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textPrimary)
                }
                .frame(minHeight: 44)
            } else {
                VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                    Text("WOTANN reads step count, sleep analysis, and active energy to correlate your health with coding sessions.")
                        .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)

                    Button {
                        Task {
                            await healthKitService.requestAuthorization()
                            if healthKitService.isAuthorized {
                                await healthKitService.getInsights()
                            }
                        }
                    } label: {
                        HStack(spacing: WTheme.Spacing.xs) {
                            Image(systemName: "heart.fill")
                                .font(.wotannScaled(size: 15, weight: .semibold))
                            Text("Connect HealthKit")
                                .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        }
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .foregroundStyle(.white)
                        .background(WTheme.Gradients.primary)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                        .shadow(color: WTheme.Colors.primary.opacity(0.25), radius: 12, x: 0, y: 4)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Connect HealthKit to enable insights")
                }
                .padding(.vertical, WTheme.Spacing.xs)
            }
        } header: {
            sectionHeader("HEALTHKIT ACCESS")
        } footer: {
            Text("WOTANN only reads health data — it never writes to HealthKit.")
                .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textTertiary)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - Insights

    private var insightsSection: some View {
        Section {
            if healthKitService.isLoading {
                HStack(spacing: WTheme.Spacing.sm) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Analyzing health data…")
                        .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textTertiary)
                }
                .frame(minHeight: 36)
            } else if healthKitService.insights.isEmpty {
                VStack(spacing: WTheme.Spacing.sm) {
                    Text("No insights yet")
                        .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)

                    Button {
                        Task { await healthKitService.getInsights() }
                    } label: {
                        Label("Generate Insights", systemImage: "sparkles")
                            .font(.wotannScaled(size: 13, weight: .semibold, design: .rounded))
                    }
                    .accessibilityLabel("Generate insights from recent health data")
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, WTheme.Spacing.sm)
            } else {
                ForEach(healthKitService.insights) { insight in
                    HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                        Image(systemName: categoryIcon(insight.category))
                            .font(.wotannScaled(size: 16, weight: .semibold))
                            .foregroundStyle(categoryColor(insight.category))
                            .frame(width: 28, height: 28)
                            .background(categoryColor(insight.category).opacity(0.12))
                            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                            Text(insight.title)
                                .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textPrimary)

                            Text(insight.detail)
                                .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.vertical, WTheme.Spacing.xs)
                }

                Button {
                    Task { await healthKitService.getInsights() }
                } label: {
                    HStack {
                        Spacer()
                        Label("Refresh Insights", systemImage: "arrow.clockwise")
                            .font(.wotannScaled(size: 13, weight: .semibold, design: .rounded))
                            .foregroundStyle(WTheme.Colors.primary)
                        Spacer()
                    }
                    .frame(minHeight: 36)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Refresh insights")
            }
        } header: {
            sectionHeader("INSIGHTS · LAST 14 DAYS")
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - Error

    private func errorSection(_ message: String) -> some View {
        Section {
            HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.wotannScaled(size: 15, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.warning)
                    .accessibilityHidden(true)
                Text(message)
                    .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.warning)
            }
            .frame(minHeight: 36)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    // MARK: - Helpers

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }

    private func categoryIcon(_ category: HealthInsight.InsightCategory) -> String {
        switch category {
        case .sleep:    return "moon.zzz.fill"
        case .activity: return "flame.fill"
        case .steps:    return "figure.walk"
        case .general:  return "heart.fill"
        }
    }

    private func categoryColor(_ category: HealthInsight.InsightCategory) -> Color {
        switch category {
        case .sleep:    return WTheme.Colors.info
        case .activity: return WTheme.Colors.warning
        case .steps:    return WTheme.Colors.success
        case .general:  return WTheme.Colors.primary
        }
    }
}
