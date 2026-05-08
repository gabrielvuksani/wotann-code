import SwiftUI

// MARK: - MCPSettingsView (cross-surface parity)
//
// V9 cross-surface gap (audit LOW): the existing MCPListView (in
// Services/) already lists+toggles MCP servers, but had no add UI.
// Daemon's mcp.add (kairos-rpc.ts:4725) was unreachable from iOS,
// so phone users had to SSH in and edit wotann.yaml by hand.
//
// This wrapper composes the existing read/toggle list with a
// dedicated "Add server" sheet that calls the new RPCClient.mcpAdd
// wrapper. Keeps MCPListView intact so other call sites (e.g.
// Settings → MCP Servers nav link) keep working unchanged.
//
// QB#3 (honest stub): if mcp.add returns `{ok:false, error:...}`
// we surface the daemon's error verbatim — no fake-success.
//
// Polish notes:
// - FAB "Add Server" is now an icon-only round button so it doesn't
//   collide with any list rows behind it. 56pt diameter, 16pt corner.
// - Add sheet section headers + footers match Settings root rhythm.
// - Status banners use icon + tokenized typography.

struct MCPSettingsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var presentingAddSheet: Bool = false
    @State private var refreshToken = UUID()

    var body: some View {
        // The existing MCPListView already wraps itself in a
        // NavigationStack; rather than nest one, we present it
        // as the body and overlay a floating Add button.
        ZStack(alignment: .bottomTrailing) {
            MCPListView()
                .id(refreshToken)
                .environmentObject(connectionManager)

            Button {
                presentingAddSheet = true
            } label: {
                Image(systemName: "plus")
                    .font(.wotannScaled(size: 22, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 56, height: 56)
                    .background(WTheme.Colors.primary)
                    .clipShape(Circle())
                    .shadow(color: WTheme.Colors.primary.opacity(0.35), radius: 14, x: 0, y: 6)
            }
            .padding(.trailing, WTheme.Spacing.lg)
            .padding(.bottom, WTheme.Spacing.lg)
            .accessibilityLabel("Add MCP server")
        }
        .sheet(isPresented: $presentingAddSheet) {
            MCPAddSheet { name, command, args, transport in
                let savedName = try await connectionManager.rpcClient.mcpAdd(
                    name: name,
                    command: command,
                    args: args,
                    transport: transport
                )
                refreshToken = UUID()
                return savedName
            }
        }
    }
}

// MARK: - Add Sheet

private struct MCPAddSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var name: String = ""
    @State private var command: String = ""
    @State private var argsRaw: String = ""
    @State private var transport: String = "stdio"
    @State private var saving: Bool = false
    @State private var errorMessage: String?
    @State private var successMessage: String?

    let onSave: (_ name: String, _ command: String, _ args: [String], _ transport: String) async throws -> String

    private let validTransports = ["stdio", "http"]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name (e.g. github)", text: $name)
                        .textInputAutocapitalization(.never)
                        .disableAutocorrection(true)
                        .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))
                    TextField("Command (e.g. npx)", text: $command)
                        .textInputAutocapitalization(.never)
                        .disableAutocorrection(true)
                        .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))
                } header: {
                    sectionHeader("IDENTITY")
                }
                .listRowBackground(WTheme.Colors.surface)

                Section {
                    TextField("Args (space-separated)", text: $argsRaw, axis: .vertical)
                        .lineLimit(2...4)
                        .textInputAutocapitalization(.never)
                        .disableAutocorrection(true)
                        .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))
                    Picker("Transport", selection: $transport) {
                        ForEach(validTransports, id: \.self) { t in
                            Text(t.uppercased()).tag(t)
                        }
                    }
                    .pickerStyle(.segmented)
                } header: {
                    sectionHeader("INVOCATION")
                } footer: {
                    Text("Args are passed to the command on launch. Example: 'mcp-server-github --read-only'. Leave blank if the server takes no arguments.")
                        .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textTertiary)
                }
                .listRowBackground(WTheme.Colors.surface)

                if let errorMessage {
                    Section {
                        HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.wotannScaled(size: 14, weight: .semibold))
                                .foregroundStyle(WTheme.Colors.warning)
                            Text(errorMessage)
                                .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                                .foregroundStyle(WTheme.Colors.warning)
                        }
                    }
                    .listRowBackground(WTheme.Colors.surface)
                }
                if let successMessage {
                    Section {
                        HStack(alignment: .top, spacing: WTheme.Spacing.sm) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.wotannScaled(size: 14, weight: .semibold))
                                .foregroundStyle(WTheme.Colors.success)
                            Text(successMessage)
                                .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                                .foregroundStyle(WTheme.Colors.success)
                        }
                    }
                    .listRowBackground(WTheme.Colors.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(WTheme.Colors.background)
            .navigationTitle("Add MCP Server")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await save() }
                    } label: {
                        if saving {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Text("Add")
                                .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                        }
                    }
                    .disabled(saving || !canSave)
                    .accessibilityLabel("Add MCP server")
                }
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }

    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty &&
        !command.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private func save() async {
        saving = true
        errorMessage = nil
        successMessage = nil
        defer { saving = false }
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        let trimmedCmd = command.trimmingCharacters(in: .whitespaces)
        let parsedArgs = argsRaw
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
            .filter { !$0.isEmpty }
        do {
            let savedName = try await onSave(trimmedName, trimmedCmd, parsedArgs, transport)
            successMessage = "Added '\(savedName)' to wotann.yaml on the desktop."
            // Brief delay so the user sees the confirmation, then close.
            try? await Task.sleep(nanoseconds: 700_000_000)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

#if DEBUG
#Preview {
    NavigationStack {
        MCPSettingsView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif
