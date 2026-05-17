import SwiftUI
import Observation

// MARK: - EpisodeDetailView
//
// Drills into a single Episode's full event timeline. Pushed via
// NavigationLink from EpisodesView. Uses `episodes.get` to fetch the
// detail payload on first appearance.
//
// QUALITY BARS
// - #6 (honest stubs): missing episode surfaces "Episode not found"
//   instead of an empty timeline that lies about content.
// - #7 (per-session state): consumes the parent's `EpisodesService` via
//   `@Environment(EpisodesService.self)` — no module-level singleton.

struct EpisodeDetailView: View {
    let episodeId: String

    @Environment(EpisodesService.self) private var service
    @State private var hasLoaded: Bool = false

    var body: some View {
        Group {
            if let episode = service.detail, episode.id == episodeId {
                detailContent(for: episode)
            } else if service.isRefreshing {
                ProgressView()
            } else if hasLoaded {
                notFound
            } else {
                placeholderWhileLoading
            }
        }
        .navigationTitle("Episode")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await service.loadDetail(id: episodeId)
            hasLoaded = true
        }
    }

    // MARK: - States

    private var notFound: some View {
        VStack(spacing: 8) {
            Image(systemName: "questionmark.circle")
                .font(.system(size: 36))
                .foregroundColor(.secondary)
            Text("Episode not found")
                .font(.headline)
            Text(episodeId).font(.caption.monospaced()).foregroundColor(.secondary)
        }
        .padding()
    }

    private var placeholderWhileLoading: some View {
        ProgressView("Loading episode…")
            .padding()
    }

    // MARK: - Content

    @ViewBuilder
    private func detailContent(for ep: EpisodeFull) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                headerCard(for: ep)

                if !ep.strategies.isEmpty {
                    Section(title: "Strategies (\(ep.strategies.count))") {
                        ForEach(ep.strategies, id: \.self) { Text("• \($0)") }
                    }
                }

                if !ep.lessonsLearned.isEmpty {
                    Section(title: "Lessons (\(ep.lessonsLearned.count))") {
                        ForEach(ep.lessonsLearned, id: \.self) { Text("• \($0)") }
                    }
                }

                if !ep.errorsEncountered.isEmpty {
                    Section(title: "Errors (\(ep.errorsEncountered.count))") {
                        ForEach(ep.errorsEncountered, id: \.self) { err in
                            Text("• \(err)")
                                .foregroundColor(.red)
                        }
                    }
                }

                Section(title: "Events (\(ep.events.count))") {
                    ForEach(ep.events) { event in
                        eventRow(event)
                    }
                }
            }
            .padding()
        }
    }

    private func headerCard(for ep: EpisodeFull) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                OutcomeBadge(outcome: ep.outcome)
                Spacer()
                Text(ep.provider + " · " + ep.model)
                    .font(.caption)
                    .foregroundColor(.secondary)
            }
            Text(ep.title)
                .font(.title3.bold())
            if !ep.taskDescription.isEmpty && ep.taskDescription != ep.title {
                Text(ep.taskDescription)
                    .font(.body)
                    .foregroundColor(.secondary)
            }

            Divider()

            HStack {
                Label(String(format: "$%.4f", ep.totalCost), systemImage: "creditcard")
                Spacer()
                Label("\(ep.totalTokensUsed) tok", systemImage: "text.alignleft")
                Spacer()
                Label(String(format: "%ds", Int(durationSeconds(for: ep))), systemImage: "clock")
            }
            .font(.caption)
            .foregroundColor(.secondary)

            if !ep.tags.isEmpty {
                FlowTags(tags: ep.tags)
            }
        }
        .padding()
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private func eventRow(_ event: EpisodeEvent) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Rectangle()
                .fill(eventColor(event.type))
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(event.type)
                        .font(.caption.bold())
                        .foregroundColor(eventColor(event.type))
                    Spacer()
                    Text(event.timestamp.formatted(date: .omitted, time: .standard))
                        .font(.caption2.monospacedDigit())
                        .foregroundColor(.secondary)
                }
                Text(event.description)
                    .font(.callout)
                if let file = event.file {
                    Text(file)
                        .font(.caption.monospaced())
                        .foregroundColor(.secondary)
                }
                HStack(spacing: 8) {
                    if let tokens = event.tokensUsed {
                        Text("\(tokens) tok").font(.caption2).foregroundColor(.secondary)
                    }
                    if let cost = event.cost {
                        Text(String(format: "$%.4f", cost))
                            .font(.caption2).foregroundColor(.secondary)
                    }
                }
            }
        }
        .padding(8)
        .background(Color(.tertiarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }

    // MARK: - Helpers

    private func durationSeconds(for ep: EpisodeFull) -> TimeInterval {
        let end = ep.completedAt ?? Date()
        return end.timeIntervalSince(ep.startedAt)
    }

    private func eventColor(_ type: String) -> Color {
        switch type {
        case "start", "plan", "decision":        return .blue
        case "edit", "fix":                      return .orange
        case "test", "verify", "complete":       return .green
        case "error":                            return .red
        case "abandon":                          return .gray
        case "discovery":                        return .yellow
        default:                                 return .secondary
        }
    }
}

// MARK: - Section

private struct Section<Content: View>: View {
    let title: String
    let content: () -> Content

    init(title: String, @ViewBuilder content: @escaping () -> Content) {
        self.title = title
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.bold())
                .foregroundColor(.secondary)
            content()
        }
    }
}

// MARK: - FlowTags

private struct FlowTags: View {
    let tags: [String]

    var body: some View {
        // Simple wrapping for short tag lists. Use a plain HStack with
        // `flexible()` sizing — production-grade flow layout lives in a
        // dedicated SwiftUI Layout container; for sub-10-tag lists the
        // HStack-with-clipping behavior is acceptable.
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(tags, id: \.self) { tag in
                    Text(tag)
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color(.systemGray5))
                        .clipShape(RoundedRectangle(cornerRadius: 3))
                }
            }
        }
    }
}
