export interface CodexHook {
  key: string;
  revision: string;
  eventName: string;
  statusMessage: string | null;
  source: string;
  sourcePath: string;
  pluginId: string | null;
  matcher: string | null;
  timeoutSeconds: number | null;
  enabled: boolean;
  managed: boolean;
  trustStatus: string;
  handler: { type: "command"; command: string; background: boolean }
    | { type: "mcpTool"; server: string; tool: string }
    | { type: "prompt" | "agent" };
}

export interface CodexHookCatalog {
  supported: boolean;
  hooks: CodexHook[];
  notices: string[];
}

export interface SetCodexHookEnabledInput {
  workspaceId?: string;
  key: string;
  revision: string;
  enabled: boolean;
}
