import type { ProviderName, ToolDefinition } from "../core/types.js";

export interface RuntimeToolPluginContext {
  readonly responseProvider: ProviderName;
  readonly responseModel: string;
  readonly webFetch?: {
    readonly fetch: (url: string) => Promise<{
      readonly title?: string | null;
      readonly status: number;
      readonly markdown: string;
    }>;
  };
}

export interface RuntimeToolPluginDispatchResult {
  readonly content: string;
}

export interface RuntimeToolPlugin {
  readonly name: string;
  readonly definition: ToolDefinition;
  readonly isAvailable?: () => boolean;
  readonly dispatch: (
    input: Record<string, unknown>,
    context: RuntimeToolPluginContext,
  ) => Promise<RuntimeToolPluginDispatchResult>;
}

export class RuntimeToolPluginRegistry {
  private readonly plugins = new Map<string, RuntimeToolPlugin>();

  register(plugin: RuntimeToolPlugin): void {
    if (!plugin.name.trim()) throw new Error("RuntimeToolPlugin name is required");
    if (plugin.definition.name !== plugin.name) {
      throw new Error(
        `RuntimeToolPlugin "${plugin.name}" definition name mismatch: ${plugin.definition.name}`,
      );
    }
    this.plugins.set(plugin.name, plugin);
  }

  get(name: string): RuntimeToolPlugin | undefined {
    return this.plugins.get(name);
  }

  availableDefinitions(): readonly ToolDefinition[] {
    return Object.freeze(
      [...this.plugins.values()]
        .filter((plugin) => plugin.isAvailable?.() ?? true)
        .map((plugin) => plugin.definition),
    );
  }

  async dispatch(
    name: string,
    input: Record<string, unknown>,
    context: RuntimeToolPluginContext,
  ): Promise<RuntimeToolPluginDispatchResult | null> {
    const plugin = this.plugins.get(name);
    if (!plugin) return null;
    if (plugin.isAvailable && !plugin.isAvailable()) {
      return {
        content: JSON.stringify({
          success: false,
          tool: name,
          error: `Runtime tool plugin "${name}" is not configured on this machine.`,
          errorType: "NotConfigured",
        }),
      };
    }
    return plugin.dispatch(input, context);
  }
}

export const runtimeToolPluginRegistry = new RuntimeToolPluginRegistry();
