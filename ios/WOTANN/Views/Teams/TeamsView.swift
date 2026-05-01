import SwiftUI

// MARK: - TeamsView
//
// Multi-agent team templates + inbox transport (ClawTeam port).

struct TeamsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var templates: [TeamTemplateSummary] = []
    @State private var team = "alpha"
    @State private var agent = "builder"
    @State private var body_ = "hello team"
    @State private var board: [TeamBoardEntry] = []
    @State private var received: [InboxMessage] = []
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Multi-agent team templates and inbox transport.")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)

                if let errorMessage {
                    Text(errorMessage)
                        .foregroundColor(WTheme.Colors.warning)
                        .font(.callout)
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.warning.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                }

                Text("Templates").font(.headline)
                if templates.isEmpty {
                    Text("Loading…").font(.callout).foregroundColor(WTheme.Colors.textSecondary)
                } else {
                    ForEach(templates) { tpl in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(tpl.name).font(.headline)
                                Spacer()
                                Text(tpl.source).font(.caption2)
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(WTheme.Colors.surfaceAlt)
                                    .clipShape(RoundedRectangle(cornerRadius: 4))
                            }
                            Text(tpl.description).font(.callout).foregroundColor(WTheme.Colors.textSecondary)

                            // Round 10 — render typed agent badges instead
                            // of comma-joined name list. The
                            // ZOMBIE-TYPED-RECEIVE was: TeamAgent.type was
                            // already typed but the iOS list collapsed
                            // back to `agentNames` (drops type). Now the
                            // user can see "1 synthesizer + 2 reviewers"
                            // at a glance from the picker.
                            HStack(alignment: .center, spacing: 4) {
                                Text("leader:").font(.caption).foregroundColor(WTheme.Colors.textSecondary)
                                AgentChip(agent: tpl.leader, color: agentTypeColor(tpl.leader.type))
                            }
                            if !tpl.agents.isEmpty {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 4) {
                                        Text("agents:").font(.caption).foregroundColor(WTheme.Colors.textSecondary)
                                        ForEach(tpl.agents) { a in
                                            AgentChip(agent: a, color: agentTypeColor(a.type))
                                        }
                                    }
                                }
                            }
                        }
                        .padding(WTheme.Spacing.md)
                        .background(WTheme.Colors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
                    }
                }

                Text("Inbox").font(.headline).padding(.top, 4)
                HStack {
                    TextField("Team", text: $team).textFieldStyle(.roundedBorder)
                    TextField("Agent", text: $agent).textFieldStyle(.roundedBorder)
                }
                TextField("Message body", text: $body_).textFieldStyle(.roundedBorder)
                HStack {
                    Button("Send") { Task { await send() } }.buttonStyle(.bordered)
                    Button("Receive") { Task { await receive() } }.buttonStyle(.bordered)
                    Button("Refresh board") { Task { await refreshBoard() } }.buttonStyle(.bordered)
                }
                if !received.isEmpty {
                    Text("Received").font(.subheadline).padding(.top, 4)
                    ForEach(received) { m in
                        HStack {
                            Text("\(m.from) → \(m.to)").font(.caption.bold())
                            Spacer()
                            Text(m.body).font(.callout).lineLimit(2)
                        }
                    }
                }
                if !board.isEmpty {
                    Text("Board").font(.subheadline).padding(.top, 4)
                    ForEach(board) { entry in
                        HStack {
                            Text(entry.agent).font(.callout.monospaced()).frame(maxWidth: .infinity, alignment: .leading)
                            Text("p:\(entry.pending) c:\(entry.consumed) d:\(entry.done)").font(.caption.monospaced())
                        }
                    }
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Teams")
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    private func refresh() async {
        guard connectionManager.isPaired else { return }
        do {
            templates = try await connectionManager.rpcClient.teamsListTemplates()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func send() async {
        do {
            _ = try await connectionManager.rpcClient.teamsSend(team: team, to: agent, body: body_)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func receive() async {
        do {
            received = try await connectionManager.rpcClient.teamsReceive(team: team, agent: agent)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshBoard() async {
        do {
            board = try await connectionManager.rpcClient.teamsBoard(team: team, agents: ["lead", "builder", "verifier"])
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func agentTypeColor(_ type: String) -> Color {
        // Match the desktop palette's TYPE_COLOR table so the same
        // role gets the same hue across surfaces. Falls back to
        // textSecondary for user-defined role names.
        switch type {
        case "synthesizer": return WTheme.Colors.primary
        case "reviewer", "builder": return WTheme.Colors.success
        case "verifier": return WTheme.Colors.warning
        case "planner": return WTheme.Colors.primary
        default: return WTheme.Colors.textSecondary
        }
    }
}

// MARK: - AgentChip
//
// One typed agent rendered as `<name> [TYPE] <model?>`. The model
// badge shows up in monospace because it's a model identifier (e.g.
// `claude-sonnet-4-6`); the type badge shows up in uppercase
// because it's a role tag.
private struct AgentChip: View {
    let agent: TeamAgent
    let color: Color

    var body: some View {
        HStack(spacing: 3) {
            Text(agent.name).font(.caption.monospaced())
            Text(agent.type.uppercased())
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(color)
                .padding(.horizontal, 4).padding(.vertical, 1)
                .background(color.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 3))
            if let model = agent.model, !model.isEmpty {
                Text(model)
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundColor(WTheme.Colors.textSecondary)
                    .padding(.horizontal, 4).padding(.vertical, 1)
                    .background(WTheme.Colors.surfaceAlt)
                    .clipShape(RoundedRectangle(cornerRadius: 3))
            }
        }
    }
}
