declare module "@oh-my-pi/pi-coding-agent" {
  export interface ExtensionContext {
    hasUI?: boolean;
    model?: {
      provider?: string;
      id?: string;
    };
    ui: {
      notify(message: string, level?: "info" | "warning" | "error"): void;
    };
  }

  export interface ExtensionAPI {
    setLabel(label: string): void;
    registerProvider(name: string, config: Record<string, unknown>): void;
    on(
      event: string,
      handler: (
        event: { payload?: unknown },
        ctx: ExtensionContext
      ) => unknown
    ): void;
    registerCommand(
      name: string,
      opts: {
        description: string;
        handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
      }
    ): void;
  }
}
