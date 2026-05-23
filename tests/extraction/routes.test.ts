import { describe, expect, it } from "vitest";

import { extractRoutes } from "../../src/extraction/routes.js";

describe("framework route extraction", () => {
  it("detects representative routes across the 13 supported frameworks", () => {
    const source = [
      "path('admin/', views.admin)",
      "@app.route('/flask', methods=['POST'])",
      "@app.get('/fastapi')",
      "router.post('/express', handler)",
      "Route::get('/laravel', Controller::class)",
      "get '/rails', to: 'home#index'",
      '@GetMapping("/spring")',
      'router.GET("/gin", handler)',
      '.route("/axum", get(handler))',
      '[HttpPost("aspnet")]',
      'app.get("vapor", "health")',
      '<Route path="/react" element={<Home />} />',
      "export async function GET() { return new Response() }",
    ].join("\n");

    const frameworks = new Set(extractRoutes(source).map((route) => route.framework));
    expect(frameworks).toEqual(
      new Set([
        "django",
        "flask",
        "fastapi",
        "express",
        "laravel",
        "rails",
        "spring",
        "gin",
        "axum",
        "aspnet",
        "vapor",
        "react-router",
        "sveltekit",
      ]),
    );
  });
});
