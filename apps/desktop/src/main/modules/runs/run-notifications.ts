import { Notification, type NotificationConstructorOptions } from "electron";
import { registerEventSink } from "@mains/backend/ipc-kit/event-bus";
import { CHANNELS } from "@mains/contracts/channels";
import type { PrWatchEvent } from "@mains/contracts/pull-requests";
import { requestWindow } from "../../windows";
import {
  describeApprovalNotification,
  responseFromNotification,
  runsService,
  formatRunLabel,
  type NotificationInteraction,
  type RunResponse,
  type ToolApprovalRequest,
  type ToolApprovalResponse,
  ApprovalNotificationHandle,
  RunNotificationSink,
} from "@mains/backend/modules/runs";

/**
 * The run's OS notifications: a pending request (answerable from the banner
 * where it can be — see `approval-notification.ts`) and a finished run. A click
 * on either opens that run in the window (`openRunInWindow`, which the menu bar
 * uses too).
 *
 * Electron drops a Notification's listeners once the object is garbage
 * collected, so a notification nobody references stops answering clicks. The
 * approval one is held by its broker entry until the request settles; finished
 * ones are held here, newest few only.
 */

const MAX_RETAINED_NOTIFICATIONS = 20;
const retainedFinished: Notification[] = [];

async function findRun(runId: string): Promise<RunResponse | null> {
  try {
    return await runsService.getRunById(runId);
  } catch {
    return null;
  }
}

/**
 * Bring the window forward on a run — from a notification, or the menu bar.
 * An unknown run still brings the window up; there is just nothing to open.
 */
export async function openRunInWindow(runId: string, options?: { localBackend: true }): Promise<void> {
  const run = await findRun(runId);
  if (!run) {
    requestWindow({ kind: "navigate", path: "/code" });
    return;
  }
  requestWindow({
    kind: "openRun",
    ...options,
    run: {
      runId: run.id,
      workspaceId: run.workspaceId,
      collectionId: run.collectionId,
      spaceId: run.spaceId,
      providerId: run.providerId,
      mode: run.mode,
      assistantId: run.assistantId,
    },
  });
}

/**
 * Show the notification for a pending request. Resolves to null when there is
 * nothing to show — notifications unsupported, or the request was settled
 * while the run was being looked up.
 */
export async function showApprovalNotification(
  req: ToolApprovalRequest,
  handlers: {
    isPending: () => boolean;
    respond: (response: ToolApprovalResponse) => void;
  },
): Promise<ApprovalNotificationHandle | null> {
  if (!Notification.isSupported()) return null;
  const run = await findRun(req.runId);
  if (!handlers.isPending()) return null;

  const spec = describeApprovalNotification(req, run ? formatRunLabel(run) : null);
  const notification = new Notification({
    title: spec.title,
    ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
    body: spec.body,
    ...(process.platform === "darwin" ? {
      actions: spec.actions.map((text) => ({ type: "button" as const, text })),
      hasReply: spec.hasReply,
      ...(spec.hasReply ? { replyPlaceholder: "Type your answer" } : {}),
    } : {}),
  });

  const answer = (interaction: NotificationInteraction) => {
    const response = responseFromNotification(req, interaction);
    if (response) handlers.respond(response);
    else void openRunInWindow(req.runId);
  };
  notification.on("action", (details, legacyIndex) =>
    answer({ type: "action", index: details?.actionIndex ?? legacyIndex }),
  );
  notification.on("reply", (details, legacyReply) =>
    answer({ type: "reply", text: details?.reply ?? legacyReply ?? "" }),
  );
  notification.on("click", () => void openRunInWindow(req.runId));
  notification.on("failed", (_event, error) =>
    console.warn(`[runs] approval notification failed: ${error}`),
  );
  notification.show();
  return { close: () => notification.close() };
}

function showClickableNotification(
  options: NotificationConstructorOptions, retained: Notification[], open: () => void,
): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification(options);
  const release = () => {
    const index = retained.indexOf(notification);
    if (index < 0) return false;
    retained.splice(index, 1);
    return true;
  };
  notification.on("click", () => {
    release();
    open();
  });
  notification.on("close", release);
  notification.on("failed", (_event, error) => {
    if (release()) console.warn("[runs] Native notification failed:", error);
  });
  retained.push(notification);
  if (retained.length > MAX_RETAINED_NOTIFICATIONS) retained.shift();
  notification.show();
}

export function showRunFinishedNotification(runId: string, status: string): void {
  if (status === "canceled") return;
  const succeeded = status === "succeeded";
  showClickableNotification({
    title: succeeded ? "Run Completed" : "Run Failed",
    body: succeeded ? "Run finished successfully" : "Run failed",
  }, retainedFinished, () => void openRunInWindow(runId));
}

export function startPullRequestNotifications(): () => void {
  const retained: Notification[] = [];
  const unregister = registerEventSink({
    kind: "pull-request-notifications",
    send(channel, payload) {
      if (channel !== CHANNELS.pullRequests.watchUpdated) return;
      const notification = (payload as PrWatchEvent).notification;
      if (!notification) return;
      const { runId, title, body } = notification;
      showClickableNotification({ title, body }, retained, () => void openRunInWindow(runId, { localBackend: true }));
    },
  });
  return () => {
    unregister();
    for (const notification of [...retained]) notification.close();
    retained.length = 0;
  };
}

export function createElectronRunNotificationSink(): RunNotificationSink {
  return {
    showApproval: showApprovalNotification,
    showFinished: showRunFinishedNotification,
  };
}
