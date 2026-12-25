export const CODEX_CONNECTION_STEPS = ["cli", "appServer", "account", "models"] as const;
export const CODEX_CONNECTION_CHECK_TIMEOUT_MS = 65_000;

export type CodexConnectionStep = (typeof CODEX_CONNECTION_STEPS)[number];

export interface CodexConnectionResult {
  steps: Array<{
    step: CodexConnectionStep;
    status: "passed" | "failed";
    detail: string;
  }>;
}
