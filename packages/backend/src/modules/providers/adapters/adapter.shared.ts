import { readReviewComments } from "@mains/contracts/review-comments";
import { readTerminalSelections } from "@mains/contracts/terminal";
import { readAtlasPageMentions } from "@mains/contracts/atlas";
import { CHAT_MENTION_SOURCE, readChatMentions, readChatSelections } from "@mains/contracts/chat-mentions";
import { presentationAnnotationAttachmentName, readPresentationAnnotations } from "@mains/contracts/presentation-annotations";
import { documentAnnotationAttachmentName, readDocumentAnnotations } from "@mains/contracts/document-annotations";
import type { ProviderTurnLineage } from "@mains/contracts/realtime";
import type { AsyncQuestionReply } from "@mains/contracts/async-questions";
import { providerTurnLineageMetadata } from "../../../../shared/provider-turn-lineage";
// ─────────────────────────────────────────────────────────────
// Shared utilities for work run adapters
// Pure functions with no SDK-specific dependencies.
// ─────────────────────────────────────────────────────────────

import fs from "node:fs";
import path from "node:path";
import { browserAnnotationAttachmentName, type BrowserAnnotation } from "@mains/contracts/browser-annotations";
import type {
  WorkRunEvent,
  WorkRunEventHandler,
  WorkRunContextItem,
  FileAttachment,
} from "../../../../shared/adapter.types";

// ─────────────────────────────────────────────────────────────
// Logging
// ─────────────────────────────────────────────────────────────

export interface AdapterLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export function createLogger(prefix: string): AdapterLogger {
  return {
    info: (...args: unknown[]) => console.log(prefix, ...args),
    warn: (...args: unknown[]) => console.warn(prefix, ...args),
    error: (...args: unknown[]) => console.error(prefix, ...args),
  };
}

// ─────────────────────────────────────────────────────────────
// Pre-approved tools (auto-allow without user dialog)
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// Tool classification — tools that could plausibly modify files on disk.
// Used to trigger incremental workspace diff recomputation during a run.
// Bash is included because shell commands can touch arbitrary files.
// ─────────────────────────────────────────────────────────────

export const FILE_MODIFYING_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "write_file",
  "edit_file",
  "create_file",
  "str_replace_editor",
  "apply_patch",
  "apply_diff",
  "patch",
  // Codex and Cursor report file deletions as their own tool.
  "Delete",
  "Bash",
  "bash",
  "shell",
]);

export function couldModifyFiles(toolName: string): boolean {
  return FILE_MODIFYING_TOOLS.has(toolName);
}

// ─────────────────────────────────────────────────────────────
// Tool writes — which files a tool call says it wrote. Turn changes use it to
// keep a parallel run's edits in the same worktree off this run's card (see
// CONTEXT.md "turn changes"). Names are matched lowercased: providers disagree
// on case (`Edit` vs `edit`).
// ─────────────────────────────────────────────────────────────

/** Tools whose input names the one file they write. */
const PATH_WRITING_TOOLS = new Set([
  "write",
  "edit",
  "multiedit",
  "notebookedit",
  "writeifempty",
  "replace",
  "write_file",
  "edit_file",
  "create_file",
  "create",
  "str_replace",
  "str_replace_editor",
  "delete",
  "delete_file",
]);
/** Tools that write whatever their patch lists. */
const PATCH_TOOLS = new Set(["apply_patch", "apply_diff", "patch"]);
/** Tools that can write any file without naming it. */
const SHELL_TOOLS = new Set(["bash", "shell"]);
const PATH_INPUT_KEYS = ["file_path", "path", "notebook_path", "filePath"];
/** `*** Add File: x` / `*** Update File: x` / `*** Delete File: x` / `*** Move to: x`. */
const PATCH_ENVELOPE_PATH = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;

export interface ToolWrites {
  /** Files the call names, as the tool gave them: absolute or cwd-relative. */
  paths: string[];
  /** The call could have written files it does not name — a shell command. */
  unnamed: boolean;
}

function namedInputPath(input: Record<string, unknown> | undefined): string | null {
  for (const key of PATH_INPUT_KEYS) {
    const value = input?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function toolWrites(toolName: string, input: unknown): ToolWrites {
  const name = toolName.toLowerCase();
  if (SHELL_TOOLS.has(name)) return { paths: [], unnamed: true };
  const record =
    input && typeof input === "object" ? (input as Record<string, unknown>) : undefined;

  let paths: string[];
  if (PATH_WRITING_TOOLS.has(name)) {
    // str_replace_editor also reads.
    if (record?.command === "view") return { paths: [], unnamed: false };
    const named = namedInputPath(record);
    paths = named ? [named] : [];
  } else if (PATCH_TOOLS.has(name)) {
    // apply_patch may use a bare `*** Begin Patch` envelope.
    const envelope =
      typeof input === "string"
        ? input
        : typeof record?.patch === "string"
          ? record.patch
          : "";
    paths = [...envelope.matchAll(PATCH_ENVELOPE_PATH)].map((m) => m[1].trim());
    const named = namedInputPath(record);
    if (named) paths.push(named);
  } else {
    return { paths: [], unnamed: false };
  }
  // A writing tool that names nothing is as opaque as a shell.
  return paths.length > 0 ? { paths, unnamed: false } : { paths: [], unnamed: true };
}

export const DEFAULT_ALLOWED_TOOLS = [
  "Bash",
  "Read",
  "Glob",
  "Grep",
  "LSP",
  "Task",
  "TaskCreate",
  "TaskList",
  "TaskGet",
  "TaskUpdate",
  "EnterPlanMode",
  "ListMcpResources",
  "ReadMcpResource",
  "WebFetch",
  "WebSearch",
  "ToolSearch",
  "Workflow",
  "StructuredOutput",
  "NotebookEdit",
  "Skill",
  "Agent",
];

export const ALLOWED_TOOLS_SET = new Set(DEFAULT_ALLOWED_TOOLS);

/**
 * The tool set a run actually allows: the policy's allowlist (or the default
 * above) minus its hard-denied tools. The one place the mode harness's
 * abstract tool policy meets the adapter's default list — claude feeds the
 * result to `allowedTools`/`settings.permissions.allow` and its permission
 * bridge.
 */
export function resolveEffectiveAllowedTools(
  policy?: {
    allowedTools: readonly string[] | null;
    disallowedTools: readonly string[];
  } | null,
): string[] {
  const base = policy?.allowedTools ?? DEFAULT_ALLOWED_TOOLS;
  const disallowed = new Set(policy?.disallowedTools ?? []);
  return base.filter((tool) => !disallowed.has(tool));
}

// ─────────────────────────────────────────────────────────────
// Default-model resolution
// ─────────────────────────────────────────────────────────────

/**
 * Decide which entry of a live model catalog to mark `isDefault`.
 *
 * `providers.defaultModel` is a *user preference*, not a catalog fact: agent
 * CLIs rotate their models every few months and a configured id silently stops
 * matching. So a configured id only wins while it is still offered; otherwise
 * the driver's own preference (e.g. Cursor's plan-agnostic "auto")
 * applies, and failing that the catalog's first entry — the CLIs list models in
 * preference order.
 *
 * @param ids catalog ids, in the order the CLI advertises them
 * @param configured `providers.defaultModel`, if the user pinned one
 * @param preferred driver-preferred fallbacks, most-preferred first
 */
export function resolveCatalogDefaultId(
  ids: readonly string[],
  configured: string | null | undefined,
  preferred: readonly string[] = [],
): string | undefined {
  const offered = new Set(ids);
  if (configured && offered.has(configured)) return configured;
  for (const id of preferred) {
    if (id && offered.has(id)) return id;
  }
  return ids[0];
}

// ─────────────────────────────────────────────────────────────
// Config refresh
// ─────────────────────────────────────────────────────────────

/**
 * Overwrite a driver's captured config *in place* — the backing implementation
 * of `ProviderDriver.updateConfig`.
 *
 * Every driver closes over the config object it was constructed with, and hands
 * that same reference to collaborators (Codex's session acquisition, Cursor's
 * selection resolver). Reassigning the local binding would leave those holding
 * the stale object, so we clear and refill the original: one object, every
 * reader current. Keys absent from `next` are dropped, so unsetting a setting
 * unsets it here too.
 */
export function adoptConfig<T extends object>(target: T, next: T): void {
  const current = target as Record<string, unknown>;
  for (const key of Object.keys(current)) delete current[key];
  Object.assign(current, next);
}

// ─────────────────────────────────────────────────────────────
// JSON helper
// ─────────────────────────────────────────────────────────────

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ─────────────────────────────────────────────────────────────
// File attachments
// ─────────────────────────────────────────────────────────────

/** Original paths were prepared by runs.service before any provider starts. */
export function attachmentPromptParts(
  attachments: FileAttachment[],
): { savedPaths: string[]; inlineTexts: string[] } {
  const savedPaths: string[] = [];
  const inlineTexts: string[] = [];
  for (const attachment of attachments) {
    if (!attachment.attachmentId || !attachment.sourcePath) throw new Error("Attachment was not prepared");
    if (attachment.type === "document" && path.extname(attachment.name).toLowerCase() === ".txt") {
      inlineTexts.push(`[Attached document: ${attachment.name}]\n${fs.readFileSync(attachment.sourcePath, "utf8")}`);
    } else {
      savedPaths.push(attachment.sourcePath);
    }
  }
  return { savedPaths, inlineTexts };
}

function buildAttachmentPrompt(
  attachments: FileAttachment[],
): string {
  if (!attachments || attachments.length === 0) return "";

  const { savedPaths, inlineTexts } = attachmentPromptParts(attachments);
  const parts: string[] = [];

  for (const filePath of savedPaths) {
    const ext = path.extname(filePath).toLowerCase();
    const isImage = [
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".webp",
      ".bmp",
      ".svg",
    ].includes(ext);
    if (isImage) {
      parts.push(
        `I've attached an image: ${filePath}`,
      );
    } else {
      parts.push(
        `I've attached a file: ${filePath}`,
      );
    }
  }

  for (const text of inlineTexts) {
    parts.push(text);
  }

  return parts.join("\n\n");
}

// ─────────────────────────────────────────────────────────────
// Artifact extraction from tool output
// ─────────────────────────────────────────────────────────────

export function extractArtifactsFromToolOutput(
  toolName: string,
  output: unknown,
): WorkRunEvent[] {
  const artifacts: WorkRunEvent[] = [];

  if (
    toolName === "Write" ||
    toolName === "Edit" ||
    toolName === "write_file" ||
    toolName === "edit_file" ||
    toolName === "create_file" ||
    toolName === "str_replace_editor"
  ) {
    const out = output as Record<string, unknown> | undefined;
    if (out?.path && typeof out.path === "string") {
      artifacts.push({
        type: "artifact",
        kind: "file",
        path: out.path,
        content: typeof out.content === "string" ? out.content : undefined,
        metadata: { toolName },
      });
    } else if (out?.file_path && typeof out.file_path === "string") {
      artifacts.push({
        type: "artifact",
        kind: "file",
        path: out.file_path,
        content: typeof out.content === "string" ? out.content : undefined,
        metadata: { toolName },
      });
    }
  }

  if (
    toolName === "apply_patch" ||
    toolName === "apply_diff" ||
    toolName === "patch"
  ) {
    const out = output as Record<string, unknown> | undefined;
    const patch = (out as any)?.patch ?? (out as any)?.diff;
    if (patch) {
      artifacts.push({
        type: "artifact",
        kind: "patch",
        path:
          typeof (out as any)?.path === "string"
            ? String((out as any).path)
            : undefined,
        content: typeof patch === "string" ? patch : safeJson(patch),
        metadata: { toolName },
      });
    }
  }

  return artifacts;
}

// ─────────────────────────────────────────────────────────────
// Prompt building
// ─────────────────────────────────────────────────────────────

/**
 * Format context items into a section string.
 */
export function formatContextSection(
  context: WorkRunContextItem[],
): string {
  return context
    .map((ctx) => {
      const header = ctx.ref
        ? `[${ctx.kind}: ${ctx.ref}]`
        : `[${ctx.kind}]`;
      return `${header}\n${ctx.content || "(no content)"}`;
    })
    .join("\n\n---\n\n");
}

/**
 * Format context issues into a section string.
 */
export function formatIssuesSection(
  issues: Array<{
    provider: string;
    number?: number | null;
    title: string;
    body?: string | null;
  }>,
  includeBody = true,
): string {
  return issues
    .map((i) => {
      const label = `[${i.provider.toUpperCase()}${i.number ? ` #${i.number}` : ""}] ${i.title}`;
      return includeBody && i.body ? `${label}\n${i.body}` : label;
    })
    .join("\n\n---\n\n");
}

/**
 * Format context signals into a section string.
 */
export function formatSignalsSection(
  signals: Array<{
    source: string;
    level: string;
    category: string;
    title: string;
    body?: string | null;
    stackTrace?: string | null;
    eventCount?: number;
  }>,
  includeBody = true,
): string {
  return signals
    .map((s) => {
      const label = `[${s.source.toUpperCase()} ${s.level.toUpperCase()}] ${s.title}${s.eventCount && s.eventCount > 1 ? ` (${s.eventCount}x)` : ""}`;
      const parts = [label];
      if (includeBody && s.body) parts.push(s.body);
      if (includeBody && s.stackTrace) parts.push(`Stack trace:\n${s.stackTrace}`);
      return parts.join("\n");
    })
    .join("\n\n---\n\n");
}

/**
 * Format context files into a section string.
 */
export function formatFilesSection(
  files: Array<{ path: string; type?: "file" | "directory" }>,
): string {
  return files.map((f) => `- ${f.path}`).join("\n");
}

/**
 * Append optional sections (issues, files, attachments) to a base prompt.
 */
export function appendPromptSections(
  prompt: string,
  options: {
    contextIssues?: Array<{
      provider: string;
      number?: number | null;
      title: string;
      body?: string | null;
    }>;
    contextSignals?: Array<{
      source: string;
      level: string;
      category: string;
      title: string;
      body?: string | null;
      stackTrace?: string | null;
      eventCount?: number;
    }>;
    contextFiles?: Array<{ path: string; type?: "file" | "directory" }>;
    attachments?: FileAttachment[];
    runId?: string;
    includeIssueBody?: boolean;
  },
): string {
  let result = prompt;

  if (options.contextIssues && options.contextIssues.length > 0) {
    const issuesList = formatIssuesSection(
      options.contextIssues,
      options.includeIssueBody ?? true,
    );
    result = `${result}\n\n---\n\nContext issues:\n${issuesList}`;
  }

  if (options.contextSignals && options.contextSignals.length > 0) {
    const signalsList = formatSignalsSection(
      options.contextSignals,
      options.includeIssueBody ?? true,
    );
    result = `${result}\n\n---\n\nContext signals:\n${signalsList}`;
  }

  // Context files are no longer appended as a block — every file the user attaches arrives in
  // `prompt` as an inline `@<path>` mention (file explorer's "Add to context" auto-appends one
  // via WorkspaceInput's reactive sync). `contextFiles` stays on the options shape so the
  // user-prompt artifact metadata still carries structured file info for the UI.

  if (
    options.attachments &&
    options.attachments.length > 0 &&
    options.runId
  ) {
    const attachmentSection = buildAttachmentPrompt(
      options.attachments,
    );
    if (attachmentSection) {
      result = `${result}\n\n---\n\nAttached files:\n${attachmentSection}`;
    }
  }

  return result;
}

// ─────────────────────────────────────────────────────────────
// User prompt artifact emission
// ─────────────────────────────────────────────────────────────

export async function emitUserPromptArtifact(
  onEvent: WorkRunEventHandler,
  content: string,
  options?: {
    asyncQuestionReply?: AsyncQuestionReply;
    providerTurnLineage?: ProviderTurnLineage;
    attachments?: FileAttachment[];
    context?: WorkRunContextItem[];
    contextIssues?: Array<{
      provider: string;
      number?: number | null;
      title: string;
      body?: string | null;
    }>;
    contextSignals?: Array<{
      source: string;
      level: string;
      category: string;
      title: string;
      body?: string | null;
      stackTrace?: string | null;
      eventCount?: number;
    }>;
    contextFiles?: Array<{ path: string; type?: "file" | "directory" }>;
    contextSkills?: Array<{
      name: string;
      path?: string;
      mentionPath?: string;
      description?: string;
      displayName?: string;
      shortDescription?: string;
      iconSmall?: string;
      iconLarge?: string;
      brandColor?: string;
      scope?: string;
    }>;
    /** The run the attachments were saved under — locates their on-disk copies. */
    runId?: string;
    clientUserMessageId?: string;
    clientPromptId?: string;
    providerTurnId?: string;
    delivery?: "queue" | "steer";
    /** Resolved model for the turn this prompt starts. */
    model?: string;
  },
): Promise<void> {
  const assistantMentions = options?.context?.flatMap(item => item.metadata?.source === "assistant_mention" ? [{ id: item.metadata.assistantId, name: item.metadata.name, token: item.metadata.token }] : []) ?? [];
  const atlasPageMentions = readAtlasPageMentions(
    options?.context?.flatMap(({ metadata }) => metadata?.source === "atlas_page_mention" ? [metadata] : []),
  );
  const chatMentions = readChatMentions(
    options?.context?.flatMap(({ metadata }) => metadata?.source === CHAT_MENTION_SOURCE ? [metadata] : []),
  );
  const reviewComments = readReviewComments((options?.context ?? []).flatMap(({ metadata }) => metadata?.source === "review" ? [metadata] : []));
  const chatSelections = readChatSelections(options?.context?.flatMap(({ kind, metadata, content }) =>
    kind === "selection" && metadata?.source === "chat-selection" ? [{ id: metadata.id, text: content }] : [],
  ));
  const terminalSelections = readTerminalSelections(options?.context?.flatMap(({ kind, metadata, content }) =>
    kind === "selection" && metadata?.source === "terminal" ? [{ id: metadata.id, title: metadata.title, text: content }] : [],
  ));
  const documentAnnotations = readDocumentAnnotations((options?.context ?? []).flatMap(({ metadata }) => metadata?.source === "document" ? [metadata] : []))
    .map((annotation) => {
      const name = documentAnnotationAttachmentName(annotation);
      const legacyName = annotation.documentType === "pptx" ? presentationAnnotationAttachmentName({ id: annotation.id, slideNumber: annotation.pageNumber }) : null;
      const screenshot = [...options?.attachments ?? []].reverse().find((file) => file.type === "image" && (file.name === name || file.name === legacyName));
      return { ...annotation, ...(screenshot?.attachmentId ? { screenshotAttachmentId: screenshot.attachmentId } : {}) };
    });
  const presentationAnnotations = readPresentationAnnotations((options?.context ?? []).flatMap(({ metadata }) => metadata?.source === "presentation" ? [metadata] : []))
    .map((annotation) => {
      const screenshot = [...options?.attachments ?? []].reverse().find((file) => file.type === "image" && file.name === presentationAnnotationAttachmentName(annotation));
      return { ...annotation, ...(screenshot?.attachmentId ? { screenshotAttachmentId: screenshot.attachmentId } : {}) };
    });
  const browserAnnotations: BrowserAnnotation[] = (options?.context ?? []).flatMap(({ metadata, ref }, index) => {
    if (metadata?.source !== "browser" || !Array.isArray(metadata.elements)) return [];
    const elements = metadata.elements.flatMap((element) => {
      if (!element || typeof element.tagName !== "string" || typeof element.selector !== "string") return [];
      return [{
        tagName: element.tagName as string,
        selector: element.selector as string,
        ...(typeof element.text === "string" ? { text: element.text } : {}),
        ...(typeof element.componentName === "string" ? { componentName: element.componentName } : {}),
      }];
    });
    if (!elements.length) return [];
    const id = typeof metadata.id === "string" ? metadata.id : `browser-${index}`;
    const url = typeof metadata.url === "string" ? metadata.url : ref ?? "";
    // Captures are appended after explicit uploads. Prefer that final match
    // when a user-supplied file happens to have the same name.
    const screenshot = [...options?.attachments ?? []].reverse().find((file) =>
      file.type === "image" && file.name === browserAnnotationAttachmentName({ id, url }));
    return [{
      id, url,
      ...(screenshot?.attachmentId ? { screenshotAttachmentId: screenshot.attachmentId } : {}),
      ...(typeof metadata.title === "string" ? { title: metadata.title } : {}),
      ...(typeof metadata.comment === "string" ? { comment: metadata.comment } : {}),
      elements,
    }];
  });
  await onEvent({
    type: "artifact",
    kind: "user-prompt",
    content,
    metadata: {
      source: "user",
      ...(options?.asyncQuestionReply ? { asyncQuestionReply: options.asyncQuestionReply } : {}),
      ...providerTurnLineageMetadata(options?.providerTurnLineage),
      ...(options?.context?.find((item) => item.metadata?.voiceDelegation)?.metadata?.voiceDelegation
        ? { voiceDelegation: options.context.find((item) => item.metadata?.voiceDelegation)!.metadata!.voiceDelegation }
        : {}),
      ...(options?.clientUserMessageId ? { clientUserMessageId: options.clientUserMessageId } : {}),
      ...(options?.clientPromptId ? { clientPromptId: options.clientPromptId } : {}),
      ...(options?.providerTurnId ? { providerTurnId: options.providerTurnId } : {}),
      ...(options?.delivery ? { delivery: options.delivery } : {}),
      ...(browserAnnotations.length ? { browserAnnotations } : {}),
      ...(reviewComments.length ? { reviewComments } : {}),
      ...(chatSelections.length ? { chatSelections } : {}),
      ...(terminalSelections.length ? { terminalSelections } : {}),
      ...(presentationAnnotations.length ? { presentationAnnotations } : {}),
      ...(documentAnnotations.length ? { documentAnnotations } : {}),
      attachments: options?.attachments?.map(({ attachmentId, name, type, mimeType, byteSize }) => ({
        attachmentId, name, type, mimeType, byteSize,
      })),
      ...(assistantMentions.length ? { assistantMentions } : {}),
      ...(atlasPageMentions.length ? { atlasPageMentions } : {}),
      ...(chatMentions.length ? { chatMentions } : {}),
      issues: options?.contextIssues,
      signals: options?.contextSignals,
      files: options?.contextFiles,
      skills: options?.contextSkills,
      ...(options?.model ? { model: options.model } : {}),
    },
  });
}
