import Foundation

// MARK: - Recipe Models (Round 9)
//
// iOS-side mirrors of the daemon's recipe.list / recipe.run shapes.
// Kept intentionally small — the desktop RecipePanel.tsx uses a
// richer `RecipeRunResult` envelope with intermediate progress, but
// for iOS v1 we surface name/description/path on the list and
// success/output/durationMs on the run outcome. Live progress
// streaming is a follow-up if users ask for it.

/// One recipe as returned by `recipe.list`. The daemon's recipe-loader
/// (src/recipes/recipe-loader.ts) resolves discoverable recipes from
/// `~/.wotann/recipes/` + the project-local `.wotann/recipes/`. Path
/// is the canonical filesystem location so the UI can show "this
/// runs ~/.wotann/recipes/foo.yaml".
struct RecipeSummary: Identifiable, Equatable, Hashable {
    let name: String
    let description: String?
    let path: String?

    var id: String { path ?? name }
}

/// Result envelope from `recipe.run`. `output` is the captured
/// stdout from the recipe runtime; presented in a scrollable text
/// block so users can read longer outputs.
struct RecipeRunOutcome: Equatable {
    let recipe: String
    let success: Bool
    let output: String
    let durationMs: Int?
}
