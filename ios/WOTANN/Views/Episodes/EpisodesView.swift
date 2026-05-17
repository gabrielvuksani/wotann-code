import SwiftUI
import Observation

// MARK: - EpisodesView
//
// iOS surface for the runtime EpisodicMemory store. Memory #12240 confirmed
// EpisodicMemory was fully implemented but had ZERO user-facing surface;
// this is the iOS half of closing that gap.
//
// Renders a scrollable List of EpisodeSummary rows, each wrapped in a
// NavigationLink that drills into EpisodeDetailView with the full event
// timeline.
//
// QUALITY BARS
// - #6 (honest stubs): RPC failures surface via service.errorMessage.
// - #7 (per-session state): `@State private var service = EpisodesService()`
//   ensures every view mount holds its own instance — no .shared singleton.
// - #11 (sibling-site scan): this file is the SINGLE site subscribing to
//   `episodes.*` on iOS.

struct EpisodesView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var service = EpisodesService()
    @State private var outcomeFilter: EpisodeOutcome?
    @State private var searchKeyword: String = ""

    var body: some View {
        NavigationStack {
            ZStack {
                contentView
                    .navigationTitle("Episodes")
                    .navigationBarTitleDisplayMode(.large)
                    .toolbar {
                        ToolbarItem(placement: .navigationBarTrailing) {
                            outcomeMenu
                        }
                    }
                    .refreshable {
                        await service.refresh(outcome: outcomeFilter)
                    }
                    .task {
                        service.configure(rpcClient: connectionManager.rpcClient)
                        await service.refresh(outcome: outcomeFilter)
                    }
                    .onChange(of: outcomeFilter) { _, newValue in
                        Task { await service.refresh(outcome: newValue) }
                    }

                if let error = service.errorMessage {
                    VStack {
                        Spacer()
                        Text(error)
                            .font(.caption)
                            .foregroundColor(.red)
                            .padding()
                            .background(.red.opacity(0.1))
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                            .padding()
                    }
                }
            }
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private var contentView: some View {
        if service.isRefreshing && service.episodes.isEmpty {
            ProgressView()
        } else if service.episodes.isEmpty {
            emptyState
        } else {
            List {
                ForEach(service.episodes) { episode in
                    NavigationLink(value: episode.id) {
                        EpisodeRow(episode: episode)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationDestination(for: String.self) { episodeId in
                EpisodeDetailView(episodeId: episodeId)
                    .environment(service)
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "books.vertical")
                .font(.system(size: 48))
                .foregroundColor(.secondary)
            Text("No episodes recorded yet.")
                .font(.headline)
            Text("Episodes start automatically when a task begins.")
                .font(.caption)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding()
    }

    private var outcomeMenu: some View {
        Menu {
            Button("All", action: { outcomeFilter = nil })
            Divider()
            ForEach(EpisodeOutcome.allCases, id: \.self) { outcome in
                Button(outcome.label) { outcomeFilter = outcome }
            }
        } label: {
            Image(systemName: "line.3.horizontal.decrease.circle")
        }
        .accessibilityLabel("Filter by outcome")
    }
}

// MARK: - EpisodeRow

private struct EpisodeRow: View {
    let episode: EpisodeSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                OutcomeBadge(outcome: episode.outcome)
                Spacer()
                Text(durationLabel)
                    .font(.caption2)
                    .foregroundColor(.secondary)
            }
            Text(episode.title)
                .font(.body)
                .lineLimit(2)
            HStack {
                if !episode.tags.isEmpty {
                    Text(episode.tags.joined(separator: " · "))
                        .font(.caption2)
                        .foregroundColor(.secondary)
                }
                Spacer()
                Text(String(format: "$%.3f · %d ev", episode.cost, episode.eventCount))
                    .font(.caption2)
                    .foregroundColor(.secondary)
            }
        }
        .padding(.vertical, 4)
    }

    private var durationLabel: String {
        let seconds = episode.durationMs / 1000
        if seconds < 60 { return "\(seconds)s" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        return "\(seconds / 3600)h"
    }
}

// MARK: - OutcomeBadge

struct OutcomeBadge: View {
    let outcome: EpisodeOutcome

    var body: some View {
        Text(outcome.label.uppercased())
            .font(.caption2.bold())
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(backgroundColor.opacity(0.15))
            .foregroundColor(backgroundColor)
            .clipShape(RoundedRectangle(cornerRadius: 3))
    }

    private var backgroundColor: Color {
        switch outcome {
        case .success:    return .green
        case .failure:    return .red
        case .partial:    return .yellow
        case .abandoned:  return .gray
        case .inProgress: return .blue
        }
    }
}
