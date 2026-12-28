/**
 * Everything the composer can attach to the next message, as one tagged union.
 *
 * Files, issues, skills, browser selections, Appshots, code selections,
 * and MCP app context are one concept ("what this message carries
 * besides its text"), but they used to be separate state fields and props.
 * Nothing forced them to stay in step, so
 * they drifted: the browser-selection type existed in two copies and the second
 * one had already lost `scroll`, `viewport`, and `devicePixelRatio`.
 *
 * The `kind` tag is intersected onto each payload rather than wrapping it, so an
 * item still reads as the thing it is (`item.title`, `item.fullPath`) and a
 * `ContextIssueItem` stays assignable to `ContextIssue`.
 *
 * React-free on purpose: the slice, the run payload builder, and the composer
 * hook all read the same identity rules from here.
 */

import type { ReviewComment } from "@mains/contracts/review-comments";
import type { TerminalSelection } from "@mains/contracts/terminal";
import type { PresentationAnnotation } from "@mains/contracts/presentation-annotations";
import type { DocumentAnnotation } from "@mains/contracts/document-annotations";
import type { AtlasPageMention } from "@mains/contracts/atlas";
import type { ChatMention, ChatSelection } from "@mains/contracts/chat-mentions";
import type { FileNode } from "@/features/workspace/types/file-explorer";
import type { AppshotCapture } from "../../../../shared/appshots";
import type { BrowserSelectionElement } from "../../../../shared/browser-annotation";
import type { McpAppContextBlock } from "./mcp-app-context";

export interface ContextIssue {
  entityId: string;
  title: string;
  body: string | null;
  provider: string;
  number: number | null;
  labels: string | null;
}

export interface ContextSkill {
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
}

export interface ContextCodeSelection {
  id: string;
  /** Absolute path of the file the selection was made in. */
  filePath: string;
  /** Basename shown on the chip. */
  fileName: string;
  /** 1-based inclusive line range. */
  startLine: number;
  endLine: number;
  text: string;
}

export interface ContextBrowserSelection extends BrowserSelectionElement {
  id: string;
  url: string;
  title: string;
  timestamp: string;
  /** One annotation groups its selected elements under a shared comment. */
  elements?: BrowserSelectionElement[];
  comment?: string;
  /** Absolute path to the PNG on disk (main-process userData/browser-captures). */
  screenshotPath?: string;
  /** Basename used for `mains-capture://<name>` in `<img src>`. */
  screenshotCaptureName?: string;
  screenshotMimeType: string;
}

export type ContextFileItem = { kind: "file" } & FileNode;
export type ContextIssueItem = { kind: "issue" } & ContextIssue;
export type ContextSkillItem = { kind: "skill" } & ContextSkill;
export type ContextBrowserItem = { kind: "browser" } & ContextBrowserSelection;
export type ContextAppshotItem = { kind: "appshot" } & AppshotCapture;
export type ContextReviewItem = { kind: "review" } & ReviewComment;
/** Compatibility for unsent items created before the shared document format. */
export type ContextPresentationItem = { kind: "presentation"; screenshotData: string } & PresentationAnnotation;
export type ContextDocumentItem = { kind: "document"; screenshotData: string } & DocumentAnnotation;
export type ContextCodeItem = { kind: "code" } & ContextCodeSelection;
export type ContextChatSelection = { kind: "chat-selection" } & ChatSelection;
export type ContextTerminalItem = { kind: "terminal" } & TerminalSelection;
export interface ContextMcpAppItem {
  kind: "mcp-app";
  id: string;
  sessionId: string;
  appName: string;
  updateId: string;
  label: string;
  hidden: boolean;
  block?: McpAppContextBlock;
  structuredContent?: Record<string, unknown>;
}

export type ContextAssistantItem = { kind: "assistant"; id: string; assistantId: string; name: string; token: string };
export type ContextAtlasPageItem = { kind: "atlas-page" } & AtlasPageMention;
export type ContextChatItem = { kind: "chat" } & ChatMention;

export type ContextItem =
  | ContextFileItem
  | ContextAssistantItem
  | ContextAtlasPageItem
  | ContextChatItem
  | ContextIssueItem
  | ContextSkillItem
  | ContextBrowserItem
  | ContextAppshotItem
  | ContextCodeItem
  | ContextChatSelection
  | ContextTerminalItem
  | ContextReviewItem
  | ContextPresentationItem
  | ContextDocumentItem
  | ContextMcpAppItem;

export type ContextKind = ContextItem["kind"];

/**
 * The handle an item is removed by. It differs per kind because each kind
 * arrives from somewhere different: a file from the explorer is its path, a
 * tracker issue is its entity id, a skill is its name, and capture/selection
 * kinds carry a uuid minted where they were created.
 */
export function contextItemKey(item: ContextItem): string {
  switch (item.kind) {
    case "file":
      return item.fullPath;
    case "issue":
      return item.entityId;
    case "skill":
      return item.name;
    case "atlas-page":
      return item.pageId;
    case "chat":
      return item.runId;
    case "browser":
    case "appshot":
    case "code":
    case "chat-selection":
    case "terminal":
    case "review":
    case "presentation":
    case "document":
    case "mcp-app":
    case "assistant":
      return item.id;
  }
}

/**
 * Selections receive a fresh id on each capture, so compare their content
 * and source when deciding whether to add a second copy.
 */
export function isSameContextItem(a: ContextItem, b: ContextItem): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "assistant" && b.kind === "assistant") return a.assistantId === b.assistantId;
  if (a.kind === "chat-selection" && b.kind === "chat-selection") return a.text === b.text;
  if (a.kind === "terminal" && b.kind === "terminal") return a.title === b.title && a.text === b.text;
  if (a.kind === "code" && b.kind === "code") {
    return (
      a.filePath === b.filePath &&
      a.startLine === b.startLine &&
      a.endLine === b.endLine &&
      a.text === b.text
    );
  }
  return contextItemKey(a) === contextItemKey(b);
}

/** Consume the accepted snapshot by identity and editable version, including
 * IPC-cloned items. Context added or edited during the send stays attached. */
export function withoutSubmittedContext(current: readonly ContextItem[], submitted: readonly ContextItem[]): ContextItem[] {
  return current.filter((item) => !submitted.some((sent) =>
    item.kind === sent.kind && contextItemKey(item) === contextItemKey(sent) &&
    (item.kind !== "mcp-app" || sent.kind !== "mcp-app" || item.updateId === sent.updateId) &&
    (item.kind !== "browser" || sent.kind !== "browser" || item.comment === sent.comment) &&
    (item.kind !== "chat-selection" || sent.kind !== "chat-selection" || item.text === sent.text) &&
    (item.kind !== "terminal" || sent.kind !== "terminal" || item.text === sent.text) &&
    (item.kind !== "review" || sent.kind !== "review" || item.comment === sent.comment) &&
    (item.kind !== "presentation" || sent.kind !== "presentation" || item.comment === sent.comment) &&
    (item.kind !== "document" || sent.kind !== "document" || item.comment === sent.comment)));
}

/** Read-only by contract: these are views onto store state, never buffers. */
export interface GroupedContext {
  readonly assistants: readonly ContextAssistantItem[];
  readonly atlasPages: readonly ContextAtlasPageItem[];
  readonly chats: readonly ContextChatItem[];
  readonly files: readonly ContextFileItem[];
  readonly issues: readonly ContextIssueItem[];
  readonly skills: readonly ContextSkillItem[];
  readonly browserSelections: readonly ContextBrowserItem[];
  readonly appshots: readonly ContextAppshotItem[];
  readonly codeSelections: readonly ContextCodeItem[];
  readonly chatSelections: readonly ContextChatSelection[];
  readonly terminalSelections: readonly ContextTerminalItem[];
  readonly reviewComments: readonly ContextReviewItem[];
  readonly documentAnnotations: readonly (ContextDocumentItem | ContextPresentationItem)[];
  readonly mcpApps: readonly ContextMcpAppItem[];
}

type MutableGroupedContext = {
  -readonly [K in keyof GroupedContext]: Array<GroupedContext[K][number]>;
};

/**
 * The steady state is "nothing attached", and returning fresh empty arrays for
 * it would invalidate every memo downstream on each unrelated change. One
 * shared instance keeps that case identity-stable.
 */
const EMPTY_GROUPED: GroupedContext = Object.freeze({
  assistants: [],
  atlasPages: [],
  chats: [],
  files: [],
  issues: [],
  skills: [],
  browserSelections: [],
  appshots: [],
  codeSelections: [],
  chatSelections: [],
  terminalSelections: [],
  reviewComments: [],
  documentAnnotations: [],
  mcpApps: [],
});

/**
 * Split the flat list into per-kind views. The composer needs them separated —
 * a skill chip, a file chip, and a code chip are different UI — while the run
 * payload and the slice work off the flat list. Insertion order is preserved
 * within each kind.
 */
export function groupContextItems(items: readonly ContextItem[]): GroupedContext {
  if (items.length === 0) return EMPTY_GROUPED;
  const grouped: MutableGroupedContext = {
    assistants: [],
    atlasPages: [],
    chats: [],
    files: [],
    issues: [],
    skills: [],
    browserSelections: [],
    appshots: [],
    codeSelections: [],
    chatSelections: [],
    terminalSelections: [],
    reviewComments: [],
    documentAnnotations: [],
  mcpApps: [],
  };
  for (const item of items) {
    switch (item.kind) {
      case "assistant":
        grouped.assistants.push(item);
        break;
      case "atlas-page":
        grouped.atlasPages.push(item);
        break;
      case "chat":
        grouped.chats.push(item);
        break;
      case "file":
        grouped.files.push(item);
        break;
      case "issue":
        grouped.issues.push(item);
        break;
      case "skill":
        grouped.skills.push(item);
        break;
      case "browser":
        grouped.browserSelections.push(item);
        break;
      case "appshot":
        grouped.appshots.push(item);
        break;
      case "code":
        grouped.codeSelections.push(item);
        break;
      case "chat-selection":
        grouped.chatSelections.push(item);
        break;
      case "terminal":
        grouped.terminalSelections.push(item);
        break;
      case "review":
        grouped.reviewComments.push(item);
        break;
      case "presentation":
      case "document":
        grouped.documentAnnotations.push(item);
        break;
      case "mcp-app":
        grouped.mcpApps.push(item);
        break;
    }
  }
  return grouped;
}
