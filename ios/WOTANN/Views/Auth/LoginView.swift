import SwiftUI
import UIKit

// MARK: - LoginView
//
// Cross-surface parity (auth). Two primary buttons drive the
// daemon-side OAuth flows for Anthropic Claude and OpenAI Codex.
// Tapping either button:
//
//   1. Calls the corresponding `auth.*-login` RPC. The daemon
//      shells out to `claude login` / inspects `~/.codex/auth.json`
//      and the OS browser handles the actual OAuth handshake.
//   2. While the daemon is running, the user is free to follow any
//      browser link the daemon prints. We intentionally do NOT
//      embed `ASWebAuthenticationSession` here because the desktop
//      already owns the credential lifecycle — Quality Bar #6
//      (honest stubs) means we mirror the desktop's flow rather
//      than fork a parallel one.
//   3. On completion, the daemon stores credentials in the macOS
//      Keychain and returns a result envelope that we surface in
//      the UI.
//
// `auth.detect-existing` runs onAppear so that returning users see
// "Already signed in" without re-authenticating.
struct LoginView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var viewModel = AuthViewModel()
    @State private var showCodexImport = false
    @State private var codexImportPath: String = ""

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                        header
                        anthropicCard
                        codexCard
                        if let error = viewModel.errorMessage {
                            ErrorBannerView(message: error)
                        }
                        helpFooter
                    }
                    .padding(WTheme.Spacing.lg)
                }
            }
            .navigationTitle("Sign in")
            .navigationBarTitleDisplayMode(.large)
        }
        .task {
            viewModel.configure(rpcClient: connectionManager.rpcClient)
            await viewModel.detectExisting()
        }
        .sheet(isPresented: $showCodexImport) {
            CodexImportSheet(
                path: $codexImportPath,
                onSubmit: { path in
                    Task {
                        await viewModel.importCodex(path: path)
                        showCodexImport = false
                        codexImportPath = ""
                    }
                }
            )
        }
    }

    // MARK: - Sections

    private var header: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("Connect a provider")
                .font(WTheme.Typography.headline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text("WOTANN works with any model. Sign in with the provider that owns your subscription, or use API keys in Settings.")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textSecondary)
        }
    }

    private var anthropicCard: some View {
        ProviderLoginCard(
            providerLabel: "Anthropic Claude",
            tagline: "Sign in with Claude Max / Pro",
            iconSystemName: "brain.head.profile",
            detection: viewModel.anthropicDetected,
            lastResult: viewModel.lastResult["anthropic"],
            isLoading: viewModel.inFlightProvider == "anthropic",
            isDisabled: viewModel.inFlightProvider != nil,
            onPrimary: {
                Task { await viewModel.loginAnthropic() }
            },
            secondaryAction: nil
        )
    }

    private var codexCard: some View {
        ProviderLoginCard(
            providerLabel: "OpenAI Codex",
            tagline: "Reuse your `codex` CLI session",
            iconSystemName: "chevron.left.forwardslash.chevron.right",
            detection: viewModel.codexDetected,
            lastResult: viewModel.lastResult["codex"],
            isLoading: viewModel.inFlightProvider == "codex",
            isDisabled: viewModel.inFlightProvider != nil,
            onPrimary: {
                Task { await viewModel.loginCodex() }
            },
            secondaryAction: SecondaryAction(label: "Import existing", action: {
                showCodexImport = true
            })
        )
    }

    private var helpFooter: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("How sign-in works")
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text("Your desktop daemon performs the OAuth handshake and stores credentials in the macOS Keychain. Phone never sees the token directly.")
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textTertiary)
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }
}

// MARK: - Provider Login Card
//
// Composable card that adapts to whichever provider is presented.
// Renders a primary "Sign in" button, a `detection` badge when
// `auth.detect-existing` reported an existing credential, and an
// optional secondary action (used by Codex for the explicit
// "import existing" entry-point).
private struct ProviderLoginCard: View {
    let providerLabel: String
    let tagline: String
    let iconSystemName: String
    let detection: AuthDetection?
    let lastResult: AuthLoginResult?
    let isLoading: Bool
    let isDisabled: Bool
    let onPrimary: () -> Void
    let secondaryAction: SecondaryAction?

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
            HStack(spacing: WTheme.Spacing.sm) {
                Image(systemName: iconSystemName)
                    .font(.system(size: 22, weight: .medium))
                    .foregroundColor(WTheme.Colors.primary)
                    .frame(width: 36, height: 36)
                    .background(WTheme.Colors.primary.opacity(0.12))
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                VStack(alignment: .leading, spacing: 2) {
                    Text(providerLabel)
                        .font(WTheme.Typography.headline)
                        .foregroundColor(WTheme.Colors.textPrimary)
                    Text(tagline)
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                Spacer()
                detectionBadge
            }

            primaryButton

            if let secondary = secondaryAction {
                Button(action: secondary.action) {
                    Text(secondary.label)
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.primary)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(WTheme.Colors.primary.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                }
                .disabled(isDisabled)
            }

            if let result = lastResult {
                LoginResultBanner(result: result)
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    @ViewBuilder
    private var detectionBadge: some View {
        if let detection, detection.found {
            Text("Found")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(.white)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(WTheme.Colors.success)
                .clipShape(Capsule())
        }
    }

    private var primaryButton: some View {
        Button(action: onPrimary) {
            HStack {
                if isLoading {
                    ProgressView().tint(.white)
                }
                Text(isLoading ? "Signing in..." : "Sign in with \(providerLabel)")
                    .font(WTheme.Typography.subheadline)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(WTheme.Colors.primary)
            .foregroundColor(.white)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
        }
        .disabled(isDisabled || isLoading)
    }
}

private struct SecondaryAction {
    let label: String
    let action: () -> Void
}

private struct LoginResultBanner: View {
    let result: AuthLoginResult

    var body: some View {
        HStack(alignment: .top, spacing: WTheme.Spacing.xs) {
            Image(systemName: result.success ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundColor(result.success ? WTheme.Colors.success : WTheme.Colors.warning)
            VStack(alignment: .leading, spacing: 2) {
                Text(result.success ? "Signed in" : "Sign-in incomplete")
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.textPrimary)
                if let err = result.error {
                    Text(err)
                        .font(WTheme.Typography.caption2)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                if let source = result.tokenSource {
                    Text("Source: \(source)")
                        .font(WTheme.Typography.caption2)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            }
            Spacer()
        }
        .padding(WTheme.Spacing.sm)
        .background(
            (result.success ? WTheme.Colors.success : WTheme.Colors.warning)
                .opacity(0.1)
        )
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }
}

private struct ErrorBannerView: View {
    let message: String

    var body: some View {
        HStack(spacing: WTheme.Spacing.xs) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundColor(WTheme.Colors.error)
            Text(message)
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textPrimary)
            Spacer()
        }
        .padding(WTheme.Spacing.sm)
        .background(WTheme.Colors.error.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }
}

// MARK: - Codex Import Sheet
//
// The daemon's `auth.codex-login` does a detect-and-import path. If
// that fails (file in a non-default location, custom $XDG_CONFIG_HOME,
// etc.) we expose the explicit `auth.import-codex` path so the user
// can paste their token file location.
private struct CodexImportSheet: View {
    @Binding var path: String
    let onSubmit: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("~/.codex/auth.json", text: $path)
                        .font(.system(size: 14, design: .monospaced))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Path on the desktop")
                } footer: {
                    Text("Path is resolved on the desktop, not the phone. Run `codex login` first if you have not yet authenticated locally.")
                        .font(.caption)
                }
            }
            .navigationTitle("Import Codex")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Import") {
                        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmed.isEmpty else { return }
                        onSubmit(trimmed)
                    }
                    .disabled(path.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

#Preview {
    LoginView()
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.dark)
}
