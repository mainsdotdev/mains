import type { PROVIDER_IDS } from "./provider-ids";

export const HTML_APP_ARTIFACT_SOURCE = "mains_app";
export const HTML_APP_MAX_BYTES = 10 * 1024 * 1024;

export type HtmlAppEditorId = (typeof PROVIDER_IDS)["claude" | "codex"];

export interface HtmlAppUpdateTarget {
  appId: string;
  baseRevision: string;
}

export function installedHtmlAppId(value: unknown): string | null {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
    ? value
    : null;
}

export function isHtmlAppRevision(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function htmlAppUpdateTarget(value: unknown): HtmlAppUpdateTarget | null {
  if (!value || typeof value !== "object") return null;
  const { appId, baseRevision } = value as Partial<HtmlAppUpdateTarget>;
  const id = installedHtmlAppId(appId);
  return id && isHtmlAppRevision(baseRevision) ? { appId: id, baseRevision } : null;
}

export interface PreviewHtmlAppPayload {
  runId: string;
  artifactId: number;
}

export interface HtmlAppSetupReview {
  action: "install" | "update";
  name: string;
  fileName: string;
  revision: string;
}
