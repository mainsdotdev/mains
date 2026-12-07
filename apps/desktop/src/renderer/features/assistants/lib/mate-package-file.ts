import type { AssistantIntegrationId, AssistantProfile } from "@mains/contracts/assistants";
import { MAX_MATE_PACKAGE_BYTES, makeMatePackage, readMatePackage } from "@mains/contracts/mate-packages";
import { downloadText } from "@/lib/download-text";

export const SHOW_MATE_PACKAGE_ACTIONS = false;

export async function readMatePackageFile(file: File) {
  if (file.size > MAX_MATE_PACKAGE_BYTES) throw new Error("Mate packages must be 128 KB or smaller.");
  const text = await file.text();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON in this file.");
  }
  return readMatePackage(value);
}

export function downloadMatePackage(profile: AssistantProfile & { requiredIntegrations?: readonly AssistantIntegrationId[] }) {
  const matePackage = makeMatePackage(profile, profile.requiredIntegrations);
  const name = matePackage.profile.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "mate";
  downloadText(`${name}.mate.json`, `${JSON.stringify(matePackage, null, 2)}\n`, "application/json");
}
