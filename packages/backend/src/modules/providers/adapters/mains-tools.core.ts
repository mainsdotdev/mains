// ─────────────────────────────────────────────────────────────
// Mains MCP Tools — Shared handler logic
//
// This module holds the handler implementations and descriptions; each
// adapter wraps them into its SDK-specific format (see the registry's
// renderers). Which drivers and modes see which tool is the registry's call,
// not this file's.
// ─────────────────────────────────────────────────────────────

import {
  workspaceService,
  logWorkspaceActivity,
  emitFindingsChanged,
} from "../../workspace";
import type {
  SaveReviewArgs,
  SaveFindingArgs,
  SaveFindingsArgs,
} from "./mains-tools.schemas";
import type { VoiceTaskTools } from "../../../../shared/voice-task-tools";
import {
  StartVoiceTaskSchema, ListVoiceTasksSchema, ReadVoiceTaskSchema, WaitVoiceTaskSchema,
  SendVoiceTaskMessageSchema, StopVoiceTaskSchema, EndVoiceChatSchema,
  RegisterDeliverableSchema,
  RegisterAppSchema,
} from "./mains-tools.schemas";

/**
 * Context values captured at run start and threaded through every handler.
 */
export interface MainsToolContext {
  workspaceId: string | null;
  rootPath: string | null;
  runId: string | null;
  voiceTools?: VoiceTaskTools;
}

// ─────────────────────────────────────────────────────────────
// Tool descriptions (rendered into every driver's tool definition)
// ─────────────────────────────────────────────────────────────

export const TOOL_DESCRIPTIONS = {
  AtlasReadPage: "Read an Atlas Page's title, canonical BlockNote blocks, Markdown projection and current version. Page IDs are provided by the user or AtlasCreatePage. Markdown is lossy for some block formats. Link to the Page using the returned pageHref as the Markdown destination; never prepend a localhost or web origin.",
  AtlasCreatePage: "Create a permanent Atlas Page in the current account and project. Use for user-requested notes, knowledge pages or checklists. Optionally set a single-emoji icon and a coverPreset (an id from AtlasListCovers) that fit the topic. Returns the Page ID, version and pageHref; Pages survive conversation deletion. Link to the Page using pageHref as the Markdown destination; never prepend a localhost or web origin.",
  AtlasUpdatePage: "Update an Atlas Page after AtlasReadPage. Preserve existing block formatting, IDs and atlas-file:// references. Supply expectedVersion; stale updates fail without overwriting user changes. Creates a Page revision attributed to this conversation. To change only the icon or cover (null removes either), supply icon and/or coverPreset without content; that creates no revision. Link to the Page using the returned pageHref as the Markdown destination; never prepend a localhost or web origin.",
  AtlasListCovers: "List the bundled Atlas Page covers as `id: description` lines. Call it before setting coverPreset on AtlasCreatePage or AtlasUpdatePage, then pick the cover whose mood fits the Page's topic.",
  RegisterDeliverable: "Before your final reply, register each completed document, presentation, spreadsheet or image you are delivering to the user. This makes the file visible even without a Markdown link. Register the actual saved path; do not register project source files merely read or edited. Use working or preview for intermediate files. Final reply links take precedence over registered fallback outputs. The conversation and turn are automatically scoped by Mains; never supply another conversation's files.",
  RegisterApp: "When the user asks for a small standalone app such as a timer, calculator or tracker, build one HTML file with inline CSS and JavaScript that works offline. Call this tool with the finished file and a short name before replying. Mains shows a card where the user can preview the app and choose to install it. For requested desktop notifications, use the browser Notification API in the installed app while its window is open. Check Notification.permission before sending and keep the app usable without permission. The user can enable notifications in the installed app's App settings.",
  SaveReview:
    "Create a new review record. Returns the generated review ID. Workspace and run are automatically set from the current session.",
  SaveFinding:
    "Save a single code review finding. Returns the generated finding ID.",
  SaveFindings:
    "Save multiple code review findings at once. Returns all generated finding IDs.",
  StartVoiceTask: "Delegate user-requested project work or a multi-step task to a separate visible working chat. Inherits this chat's account, workspace, model and permissions. Returns immediately; creation is not completion. Repeated taskKey returns the existing chat without resending the prompt. For follow-ups use SendVoiceTaskMessage. Independent work needs a new taskKey.",
  ListVoiceTasks: "List this voice conversation's linked working chats and their current status. Use before starting work that may already have a chat.",
  ReadVoiceTask: "Read verified progress, latest report, tool activity and pending user action from a linked working chat. Never infer completion from a spoken acknowledgment.",
  WaitVoiceTask: "Wait up to 30 seconds for a linked chat to change, finish or need attention. Pass afterCursor from a prior read. Use sparingly; completion is also delivered automatically to the voice conversation.",
  SendVoiceTaskMessage: "Send an explicitly user-authorized correction, additional instruction or request to resume to the same linked working chat. Steers a running turn, continues an idle chat. Preserve messageId on delivery retries; do not resend with a new ID after an uncertain result.",
  StopVoiceTask: "Stop a linked working chat only when the user explicitly asks to stop that task. Ending the voice conversation does not stop its working chats.",
  EndVoiceChat: "End this voice call only when the user explicitly asks to end or close the voice conversation. Leaves working chats running. Do not end the call just because a task completes.",
} as const;

export async function handleRegisterDeliverable(input: unknown, ctx: MainsToolContext) {
  const args = RegisterDeliverableSchema.parse(input);
  if (!ctx.runId) throw new Error("Deliverables require an active conversation");
  const { runsService } = await import("../../runs");
  const output = await runsService.registerDeliverable(ctx.runId, args.path, args.role ?? "deliverable");
  return { content: [{ type: "text" as const, text: JSON.stringify(output) }] };
}

export async function handleRegisterApp(input: unknown, ctx: MainsToolContext) {
  const { name, entry } = RegisterAppSchema.parse(input);
  if (!ctx.runId) throw new Error("Registering an app requires an active conversation");
  const { runsService } = await import("../../runs");
  const app = await runsService.registerApp(ctx.runId, name, entry);
  return { content: [{ type: "text" as const, text: JSON.stringify(app) }] };
}

async function voiceResult(ctx: MainsToolContext, call: (tools: VoiceTaskTools) => Promise<unknown>) {
  if (!ctx.voiceTools) throw new Error("Voice coordination is unavailable outside the active voice session.");
  return { content: [{ type: "text" as const, text: JSON.stringify(await call(ctx.voiceTools)) }] };
}
export const handleStartVoiceTask = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => t.start(StartVoiceTaskSchema.parse(args)));
export const handleListVoiceTasks = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => { ListVoiceTasksSchema.parse(args); return t.list(); });
export const handleReadVoiceTask = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => t.read(ReadVoiceTaskSchema.parse(args)));
export const handleWaitVoiceTask = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => t.wait(WaitVoiceTaskSchema.parse(args)));
export const handleSendVoiceTaskMessage = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => t.send(SendVoiceTaskMessageSchema.parse(args)));
export const handleStopVoiceTask = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => t.cancel(StopVoiceTaskSchema.parse(args)));
export const handleEndVoiceChat = (args: unknown, ctx: MainsToolContext) => voiceResult(ctx, (t) => { EndVoiceChatSchema.parse(args); return t.end(); });

// ─────────────────────────────────────────────────────────────
// Handler implementations
// ─────────────────────────────────────────────────────────────

export async function handleSaveReview(
  args: SaveReviewArgs,
  ctx: MainsToolContext,
) {
  const reviewId = await workspaceService.createReview({
    workspaceId: ctx.workspaceId ?? undefined,
    title: args.title,
    summary: args.summary,
    status: args.status ?? "open",
    runId: ctx.runId ?? undefined,
    metadata: args.metadata,
  });

  if (ctx.workspaceId) {
    logWorkspaceActivity({
      workspaceId: ctx.workspaceId,
      type: "review",
      title: args.title,
      summary: args.summary,
      refId: reviewId,
    });
  }

  return {
    content: [{ type: "text" as const, text: JSON.stringify({ reviewId }) }],
  };
}

export async function handleSaveFinding(
  args: SaveFindingArgs,
  ctx: MainsToolContext,
) {
  const findingId = await workspaceService.createFinding({
    reviewId: args.reviewId,
    severity: args.severity,
    file: args.file,
    lineStart: args.lineStart,
    lineEnd: args.lineEnd,
    message: args.message,
    reason: args.reason,
    suggestion: args.suggestion,
    metadata: args.metadata,
  });

  if (ctx.workspaceId) {
    logWorkspaceActivity({
      workspaceId: ctx.workspaceId,
      type: "finding",
      title: `Finding in ${args.file}`,
      summary: args.message,
      refId: findingId,
      metadata: {
        severity: args.severity,
        file: args.file,
        reason: args.reason,
        lineStart: args.lineStart,
        lineEnd: args.lineEnd,
        hasSuggestion: !!args.suggestion,
      },
    });
    emitFindingsChanged(ctx.workspaceId);
  }

  return {
    content: [{ type: "text" as const, text: JSON.stringify({ findingId }) }],
  };
}

export async function handleSaveFindings(
  args: SaveFindingsArgs,
  ctx: MainsToolContext,
) {
  const findingIds = await workspaceService.createManyFindings(
    args.findings.map((f) => ({
      reviewId: args.reviewId,
      severity: f.severity,
      file: f.file,
      lineStart: f.lineStart,
      lineEnd: f.lineEnd,
      message: f.message,
      reason: f.reason,
      suggestion: f.suggestion,
      metadata: f.metadata,
    })),
  );

  if (ctx.workspaceId) {
    logWorkspaceActivity({
      workspaceId: ctx.workspaceId,
      type: "finding",
      title: `${args.findings.length} finding${args.findings.length === 1 ? "" : "s"} saved`,
      refId: args.reviewId,
      metadata: {
        count: args.findings.length,
        critical: args.findings.filter((f) => f.severity === "critical")
          .length,
        warning: args.findings.filter((f) => f.severity === "warning")
          .length,
        info: args.findings.filter((f) => f.severity === "info").length,
      },
    });
    emitFindingsChanged(ctx.workspaceId);
  }

  return {
    content: [
      { type: "text" as const, text: JSON.stringify({ findingIds }) },
    ],
  };
}
