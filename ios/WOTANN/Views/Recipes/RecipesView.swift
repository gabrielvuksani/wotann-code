import SwiftUI

// MARK: - RecipesView (Round 9)
//
// iOS surface for the daemon's recipe.list / recipe.run / recipe.cancel
// RPCs. Previously the only iOS path to a recipe was opening the chat
// and asking the agent to do it — the desktop had a real RecipePanel
// for two months while phone users had nothing.
//
// **Layout**: list of available recipes (pulled from daemon on appear
// and pull-to-refresh). Tap a row to run; output renders inline below
// the row in a `.expanded` style so the user sees real result text
// without leaving the screen.
//
// **Daemon connection**: requires `connectionManager.isPaired`. When
// disconnected we surface a clear "pair with desktop to run recipes"
// message rather than failing silently — the recipe runtime lives
// on the desktop's KAIROS daemon, the phone is only the trigger.
struct RecipesView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var recipes: [RecipeSummary] = []
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var runningRecipe: String?
    @State private var lastRunOutcome: RecipeRunOutcome?

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Recipes")
                .navigationBarTitleDisplayMode(.large)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            refresh()
                        } label: {
                            Image(systemName: "arrow.clockwise")
                                .foregroundColor(WTheme.Colors.primary)
                        }
                        .disabled(isLoading || !connectionManager.isPaired)
                    }
                }
                .refreshable {
                    await refreshAsync()
                }
                .onAppear { refresh() }
        }
    }

    @ViewBuilder
    private var content: some View {
        if !connectionManager.isPaired {
            VStack(spacing: WTheme.Spacing.md) {
                Image(systemName: "link.badge.plus")
                    .font(.wotannScaled(size: 40))
                    .foregroundColor(WTheme.Colors.textTertiary)
                Text("Pair with desktop to run recipes")
                    .font(WTheme.Typography.headline)
                    .foregroundColor(WTheme.Colors.textSecondary)
                Text("Recipes are saved automation pipelines that run on the desktop daemon. Pair this device to dispatch them from your phone.")
                    .font(WTheme.Typography.subheadline)
                    .foregroundColor(WTheme.Colors.textTertiary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(WTheme.Colors.background)
        } else if let errorMessage {
            ErrorState(
                message: errorMessage,
                onRetry: { refresh() }
            )
        } else if isLoading && recipes.isEmpty {
            ProgressView()
                .tint(WTheme.Colors.primary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if recipes.isEmpty {
            VStack(spacing: WTheme.Spacing.md) {
                Image(systemName: "book.closed")
                    .font(.wotannScaled(size: 40))
                    .foregroundColor(WTheme.Colors.textTertiary)
                Text("No recipes yet")
                    .font(WTheme.Typography.headline)
                    .foregroundColor(WTheme.Colors.textSecondary)
                Text("Save a recipe with `wotann recipe save \"name\" \"path/to/recipe.yaml\"` on the desktop, then pull-to-refresh here.")
                    .font(WTheme.Typography.footnote)
                    .foregroundColor(WTheme.Colors.textTertiary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, WTheme.Spacing.xl)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            List {
                ForEach(recipes) { recipe in
                    RecipeRow(
                        recipe: recipe,
                        isRunning: runningRecipe == recipe.name,
                        runOutcome: lastRunOutcome?.recipe == recipe.name ? lastRunOutcome : nil,
                        onRun: { run(recipe) },
                        onCancel: { cancel(recipe) }
                    )
                }
            }
            .listStyle(.plain)
        }
    }

    // MARK: - Actions

    private func refresh() {
        Task { await refreshAsync() }
    }

    private func refreshAsync() async {
        guard connectionManager.isPaired else { return }
        await MainActor.run {
            isLoading = true
            errorMessage = nil
        }
        do {
            let result = try await connectionManager.rpcClient.recipeList()
            await MainActor.run {
                recipes = result
                isLoading = false
            }
        } catch {
            await MainActor.run {
                errorMessage = error.localizedDescription
                isLoading = false
            }
        }
    }

    private func run(_ recipe: RecipeSummary) {
        HapticService.shared.trigger(.buttonTap)
        Task {
            await MainActor.run {
                runningRecipe = recipe.name
                errorMessage = nil
            }
            do {
                let outcome = try await connectionManager.rpcClient.recipeRun(name: recipe.name)
                await MainActor.run {
                    runningRecipe = nil
                    lastRunOutcome = outcome
                    HapticService.shared.trigger(outcome.success ? .responseComplete : .error)
                }
            } catch {
                await MainActor.run {
                    runningRecipe = nil
                    errorMessage = error.localizedDescription
                    HapticService.shared.trigger(.error)
                }
            }
        }
    }

    private func cancel(_ recipe: RecipeSummary) {
        Task {
            do {
                try await connectionManager.rpcClient.recipeCancel(name: recipe.name)
                await MainActor.run {
                    runningRecipe = nil
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }
}

// MARK: - RecipeRow

private struct RecipeRow: View {
    let recipe: RecipeSummary
    let isRunning: Bool
    let runOutcome: RecipeRunOutcome?
    let onRun: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(recipe.name)
                        .font(WTheme.Typography.headline)
                        .foregroundColor(WTheme.Colors.textPrimary)
                    if let description = recipe.description {
                        Text(description)
                            .font(WTheme.Typography.caption)
                            .foregroundColor(WTheme.Colors.textTertiary)
                            .lineLimit(2)
                    }
                }
                Spacer()
                if isRunning {
                    Button("Cancel", action: onCancel)
                        .buttonStyle(.borderless)
                        .foregroundColor(WTheme.Colors.warning)
                } else {
                    Button(action: onRun) {
                        Image(systemName: "play.fill")
                            .foregroundColor(WTheme.Colors.primary)
                            .padding(8)
                            .background(WTheme.Colors.primary.opacity(0.1))
                            .clipShape(Circle())
                    }
                    .buttonStyle(.borderless)
                }
            }
            if let path = recipe.path {
                Text(path)
                    .font(WTheme.Typography.caption2)
                    .foregroundColor(WTheme.Colors.textTertiary)
                    .truncationMode(.middle)
                    .lineLimit(1)
            }
            if isRunning {
                HStack(spacing: WTheme.Spacing.xs) {
                    ProgressView()
                        .scaleEffect(0.8)
                    Text("Running…")
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                .padding(.top, WTheme.Spacing.xs)
            } else if let outcome = runOutcome {
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Image(systemName: outcome.success ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundColor(outcome.success ? WTheme.Colors.success : WTheme.Colors.error)
                        Text(outcome.success ? "Success" : "Failed")
                            .font(WTheme.Typography.caption)
                            .foregroundColor(WTheme.Colors.textSecondary)
                        if let durationMs = outcome.durationMs {
                            Text("· \(durationMs) ms")
                                .font(WTheme.Typography.caption2)
                                .foregroundColor(WTheme.Colors.textTertiary)
                        }
                    }
                    if !outcome.output.isEmpty {
                        ScrollView(.vertical) {
                            Text(outcome.output)
                                .font(.system(size: 11, weight: .regular, design: .monospaced))
                                .foregroundColor(WTheme.Colors.textSecondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                        }
                        .frame(maxHeight: 200)
                        .padding(WTheme.Spacing.xs)
                        .background(WTheme.Colors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                    }
                }
                .padding(.top, WTheme.Spacing.xs)
            }
        }
        .padding(.vertical, WTheme.Spacing.xs)
    }
}

#Preview {
    RecipesView()
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.dark)
}
