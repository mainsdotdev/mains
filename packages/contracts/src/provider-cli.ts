export type ProviderCliSource = "bundled" | "configured";

/** Metadata for the executable the provider actually uses. */
export interface ProviderCliInfo {
  version: string | null;
  channel: string | null;
  outdated: boolean;
  compatibility?: "supported" | "newer" | "unsupported" | "unknown";
  minimumVersion?: string;
  testedProtocolVersion?: string;
  source?: ProviderCliSource;
  updateMethod?: "app" | "cli";
  /** Shell-quoted command for signing in through this executable. */
  authLoginCommand?: string;
}

/** Availability on the backend, including Mains' bundled runtimes. */
export interface DetectedClis {
  claude: boolean;
  copilot: boolean;
  codex: boolean;
  cursor: boolean;
  opencode: boolean;
  /** Missing on hosts that predate the provider. */
  antigravity?: boolean;
  claudeSource?: ProviderCliSource;
  copilotSource?: ProviderCliSource;
}
