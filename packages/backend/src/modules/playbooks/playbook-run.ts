import { providerSupportsMode } from "@mains/contracts/modes";
import type { PlaybookStep } from "@mains/contracts/playbooks";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { ACCOUNT_ID } from "../account";
import { appSettingsService } from "../appSettings";
import { providersService } from "../providers";
import { runsService } from "../runs/runs.service";
import { runSessionRegistry } from "../runs/run-session-registry";
import { listPendingApprovals } from "../runs/user-input-broker";
import { spaceService } from "../space";
import { automationSpace } from "../space/automation-space";
import { inputHistory } from "./playbook-branches";
import { taskPrompt } from "./playbook-data";
import { taskAttachments } from "./playbook-files";
import type { AttemptRow, RunRow } from "./playbooks.dto";
import { playbooksRepo as repo } from "./playbooks.repo";

type RunStep = Extract<PlaybookStep, { kind: "run" }>;
type Progress = { status: "succeeded"; reply: string } | { status: "running" | "canceled"; message: string | null };

// A cancel while executeRun is preparing the session must wait until it can actually be aborted.
const starting = new Set<string>();

export async function cancelDirectRun(id: string) {
  if (starting.has(id)) return;
  const chat = await runsService.getRunById(id);
  if (chat && chat.accountId === ACCOUNT_ID && (chat.status === "running" || chat.status === "queued")) {
    await runsService.abortRun(id);
  }
}

async function launch(run: RunRow, attempt: AttemptRow, step: RunStep, current: () => boolean) {
  const { providerId, model, workspaceId, effortLevel } = step;
  const mode = workspaceId ? "developer" : "work";
  if (!providerId || !model || !providerSupportsMode(providerId, mode)) throw new Error("Choose a provider and model available in this mode");
  const goal = taskPrompt(run.snapshot.steps, step, attempt.input, inputHistory(attempt));
  const [models, settings, spaces] = await Promise.all([
    providersService.getModels(providerId), appSettingsService.getSettings(), spaceService.getAll(),
  ]);
  if (!current()) return;
  const selected = models.find(item => item.id === model);
  if (!selected) throw new Error("Choose an available model for the Run");
  if (effortLevel && !selected.supportedEffortLevels?.includes(effortLevel)) throw new Error("This model does not support the selected effort");
  const space = automationSpace(spaces, settings.activeSpaceId, { accountId: ACCOUNT_ID, providerId, mode });
  const configSnapshot = !effortLevel ? undefined : providerId === PROVIDER_IDS.codex
    ? { modelReasoningEffort: effortLevel } : { effortLevel, thinkingMode: true };
  const attachments = taskAttachments(run.snapshot.steps, step.id);

  // The backend-generated attempt UUID is also the chat reservation. After a restart
  // observe that exact chat, even if the process stopped before executeRun returned.
  const id = attempt.id;
  repo.patchAttempt(id, { workerRunId: id, trace: { ...attempt.trace!, retryAt: undefined } });
  attempt.workerRunId = id;
  starting.add(id);
  try {
    await runsService.executeRun({
      accountId: ACCOUNT_ID, reservedRunId: id, spaceId: space.id, providerId, mode, model,
      workspaceId: workspaceId ?? undefined, configSnapshot, goal, attachments,
    });
  } catch (error) {
    // Only errors before admission are safe to retry automatically.
    if (!await runsService.getRunById(id)) {
      attempt.workerRunId = null;
      repo.patchAttempt(id, { workerRunId: null });
      throw error;
    }
  } finally {
    starting.delete(id);
  }
  if (!current()) {
    const owner = repo.run(run.id);
    if (!owner || owner.status === "canceled") await cancelDirectRun(id);
  }
}

export async function directRun(run: RunRow, attempt: AttemptRow, step: RunStep, current: () => boolean): Promise<Progress | undefined> {
  if (!attempt.workerRunId) await launch(run, attempt, step, current);
  if (!current() || !attempt.workerRunId) return undefined;
  const id = attempt.workerRunId;
  const chat = await runsService.getRunById(id);
  if (!chat || chat.accountId !== ACCOUNT_ID) throw new Error("Run not found. Check its history before retrying.");
  // The row can become terminal just before the last turn and reply are committed.
  if (chat.status === "running" || chat.status === "queued" || runSessionRegistry.get(id)) {
    return { status: "running", message: listPendingApprovals(id).length ? "Open the Run to respond to the request" : null };
  }
  if (chat.status === "canceled") return { status: "canceled", message: null };
  if (chat.status === "failed") throw new Error(chat.lastError || "Run failed");
  const reply = await runsService.getInitialReply(id);
  if (!reply) throw new Error("The Run finished without a final reply");
  return { status: "succeeded", reply };
}
