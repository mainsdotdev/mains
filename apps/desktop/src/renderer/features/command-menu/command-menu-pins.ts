import { isStoredProviderId } from "@mains/contracts/provider-ids";
import type { GlobalSearchResult } from "@mains/contracts/search";
import { runsApi } from "@/lib/redux/api/runsApi";
import { workspaceApi } from "@/lib/redux/api/workspaceApi";
import { assistantsApi } from "@/lib/redux/api/assistantsApi";
import { playbooksApi } from "@/lib/redux/api/playbooksApi";
import type { AppDispatch } from "@/lib/redux";
import type { CommandMenuPin } from "@/lib/redux/slices/commandMenuPinsSlice";

type RecordPin = Exclude<CommandMenuPin, { kind: "command" }>;

export function searchRecordPin(id: string, result: GlobalSearchResult): RecordPin | undefined {
  const label = { id, title: result.title.slice(0, 600), subtitle: result.subtitle?.slice(0, 200) };
  if (result.kind === "atlas") {
    return { ...label, kind: "atlas", atlasKind: result.atlasKind, targetId: result.id };
  }
  if (result.kind === "mate" || result.kind === "playbook") {
    return { ...label, kind: result.kind, targetId: result.id };
  }
  if (result.kind === "workspace" && result.workspaceId) {
    return { ...label, kind: "workspace", targetId: result.workspaceId };
  }
  if (result.kind === "run" && result.runId) {
    return { ...label, kind: "run", targetId: result.runId };
  }
  const document = /^document:(\d+)$/.exec(result.id);
  const artifactId = document ? Number(document[1]) : undefined;
  if (result.kind === "document" && result.runId && artifactId !== undefined && Number.isSafeInteger(artifactId)) {
    return { ...label, kind: "document", runId: result.runId, artifactId };
  }
  return undefined;
}

export async function resolvePinnedRecord(
  dispatch: AppDispatch,
  accountId: string,
  pin: RecordPin,
  isCurrent: () => boolean,
): Promise<GlobalSearchResult | null> {
  const options = { subscribe: false, forceRefetch: true };
  const label = { id: pin.id, title: pin.title, subtitle: pin.subtitle ?? null, snippet: null };
  if (pin.kind === "atlas") {
    // Opening an Atlas hit loads and validates the item before displaying it.
    return { ...label, id: pin.targetId, kind: "atlas", atlasKind: pin.atlasKind, updatedAt: 0 };
  }
  if (pin.kind === "mate") {
    const overview = await dispatch(assistantsApi.endpoints.assistantOverview.initiate(accountId, options)).unwrap();
    const mate = overview.assistants.find(item => item.id === pin.targetId && !item.isArchived);
    return mate && isCurrent() ? { ...label, id: mate.id, kind: "mate", title: mate.name, updatedAt: new Date(mate.updatedAt).getTime() } : null;
  }
  if (pin.kind === "playbook") {
    const book = await dispatch(playbooksApi.endpoints.getPlaybook.initiate(pin.targetId, options)).unwrap();
    return book && isCurrent() ? { ...label, id: book.id, kind: "playbook", title: book.title, updatedAt: 0 } : null;
  }
  if (pin.kind === "workspace") {
    const workspace = await dispatch(workspaceApi.endpoints.getWorkspace.initiate(pin.targetId, options)).unwrap();
    if (!workspace || workspace.isArchived || workspace.accountId !== accountId) return null;
    return {
      ...label, kind: "workspace", title: workspace.name, workspaceId: workspace.id,
      updatedAt: Number(workspace.updatedAt), runId: null, collectionId: null, spaceId: null,
      providerId: null, mode: null, path: null,
    };
  }
  const runId = pin.kind === "document" ? pin.runId : pin.targetId;
  const run = await dispatch(runsApi.endpoints.getRunById.initiate(runId, options)).unwrap();
  if (!isCurrent() || !run || run.isArchived || run.accountId !== accountId || !isStoredProviderId(run.providerId)) return null;
  const context = {
    runId, workspaceId: run.workspaceId, collectionId: run.collectionId, spaceId: run.spaceId,
    providerId: run.providerId, mode: run.mode,
  };
  if (pin.kind === "run") {
    return { ...label, ...context, kind: "run", title: run.title?.trim() || pin.title, updatedAt: run.updatedAt, path: null };
  }
  const artifacts = await dispatch(runsApi.endpoints.getRunArtifacts.initiate(runId, options)).unwrap();
  const artifact = artifacts.find(item => item.id === pin.artifactId && item.kind === "document");
  return artifact ? { ...label, ...context, kind: "document", updatedAt: artifact.createdAt, path: artifact.path } : null;
}
