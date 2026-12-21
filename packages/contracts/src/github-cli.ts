export interface GitHubCliProfile {
  displayName: string;
  avatarUrl: string;
}

export interface ImportGitHubProfileRequest extends GitHubCliProfile {
  /** Base64 bytes of a user-selected image. */
  avatarImage?: string;
}

export type GitHubCliStatus =
  | { status: "ready"; login: string; profile?: GitHubCliProfile }
  | { status: "missing" | "signed-out" | "unavailable" };
