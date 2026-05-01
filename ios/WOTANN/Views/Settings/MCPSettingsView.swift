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

struct MCPSettingsView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var presentingAddSheet: Bool = false

    var body: some View {
        // The existing MCPListView already wraps itself in a
        // NavigationStack; rather than nest one, we present it
        // as the body and overlay a toolbar Add button via a
        // wrapper.
        ZStack {
            MCPListView()
                .environmentObject(connectionManager)
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    Button {
                        presentingAddSheet = true
                    } label: {
                        Label("Add Server", systemImage: "plus.circle.fill")
                            .font(.headline)
                            .padding(.horizontal, WTheme.Spacing.md)
                            .padding(.vertical, WTheme.Spacing.sm)
                            .background(WTheme.Colors.primary)
                            .foregroundColor(.white)
                            .clipShape(Capsule())
                            .shadow(radius: 4)
                    }
                    .padding(.trailing, WTheme.Spacing.md)
                    .padding(.bottom, WTheme.Spacing.lg)
                    .accessibilityLabel("Add MCP server")
                }
            }
        }
        .sheet(isPresented: $presentingAddSheet) {
            MCPAddSheet { name, command, args, transport in
                try await connectionManager.rpcClient.mcpAdd(
                    name: name,
                    command: command,
                    args: args,
                    transport: transport
                )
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
                Section("Identity") {
                    TextField("Name (e.g. github)", text: $name)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    TextField("Command (e.g. npx)", text: $command)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                }
                Section {
                    TextField("Args (space-separated)", text: $argsRaw, axis: .vertical)
                        .lineLimit(2...4)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    Picker("Transport", selection: $transport) {
                        ForEach(validTransports, id: \.self) { t in
                            Text(t.uppercased()).tag(t)
                        }
                    }
                    .pickerStyle(.segmented)
                } header: {
                    Text("Invocation")
                } footer: {
                    Text("Args are passed to the command on launch. Example: 'mcp-server-github --read-only'. Leave blank if the server takes no arguments.")
                        .font(.caption2)
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.callout)
                            .foregroundColor(WTheme.Colors.warning)
                    }
                }
                if let successMessage {
                    Section {
                        Text(successMessage)
                            .font(.callout)
                            .foregroundColor(WTheme.Colors.success)
                    }
                }
            }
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
                        if saving { ProgressView() } else { Text("Add") }
                    }
                    .disabled(saving || !canSave)
                }
            }
        }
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
