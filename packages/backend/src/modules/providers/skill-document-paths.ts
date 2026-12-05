import { TEXT_PREVIEW_MAX_BYTES } from "@mains/contracts/output-files";
import { promises as fs } from "node:fs";
import path from "node:path";

export const MAX_SKILL_DOCUMENT_BYTES = 64 * 1024;
export const MAX_PLUGIN_SKILL_DOCUMENT_BYTES = TEXT_PREVIEW_MAX_BYTES;

export async function resolveReadableSkillDocument(filePath?: string, maxBytes = MAX_SKILL_DOCUMENT_BYTES): Promise<string | null> {
  if (!filePath || !path.isAbsolute(filePath) || path.basename(filePath).toLowerCase() !== "skill.md") return null;
  const resolved = await fs.realpath(filePath).catch(() => null);
  if (!resolved || path.basename(resolved).toLowerCase() !== "skill.md") return null;
  const info = await fs.stat(resolved).catch(() => null);
  return info?.isFile() && info.size <= maxBytes ? resolved : null;
}

// Provider discovery is the authority for global skill documents. Remember
// exact resolved files, never their parent directories or renderer-supplied paths.
const discoveredDocuments = new Map<string, Set<string>>();

export async function rememberSkillDocuments(
  providerId: string,
  workspacePath: string | undefined,
  skills: readonly { path?: string }[],
): Promise<void> {
  const candidates = skills.flatMap((skill) =>
    skill.path && path.basename(skill.path).toLowerCase() === "skill.md" ? [skill.path] : [],
  );
  const resolved = await Promise.allSettled(candidates.map((filePath) => fs.realpath(filePath)));
  discoveredDocuments.set(
    JSON.stringify([providerId, workspacePath ?? null]),
    new Set(resolved.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])),
  );
}

export function isDiscoveredSkillDocument(realPath: string): boolean {
  for (const documents of discoveredDocuments.values()) {
    if (documents.has(realPath)) return true;
  }
  return false;
}
