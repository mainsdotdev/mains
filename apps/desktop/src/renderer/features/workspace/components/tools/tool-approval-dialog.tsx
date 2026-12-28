import { createDecisionOwner } from "@mains/contracts/decision-owner";
import type { StructuredQuestionAnswer } from "@mains/contracts/runs";
import { onTransportChange } from "@/lib/transport";
import { useState, useCallback, useMemo, useLayoutEffect, useReducer } from "react";
import { ArrowUp, ChevronLeft, Close, Question } from "@/components/ui/icons";
import { Body, Button, Caption, Checkbox, Input, StatusBadge, Text, type StatusTone } from "@/components/ui";
import {
  ElicitationForm,
  buildElicitationContent,
  getElicitationDefaultValues,
  type ElicitationValues,
} from "./elicitation-form";
import { parseElicitationSchema } from "@mains/backend/shared/mcp-elicitation";
import type { ToolApprovalRequest } from "../../hooks";
import { useShownRequest } from "../../hooks/use-waiting-chats";
import type { ProviderVariant } from "@/lib/provider-variants";
import { ToolInputPreview } from "./tool-input-preview";
import { resolveTool } from "../../lib/resolve-tool";
import { VENDORS } from "../../lib/tool-registry";
import {
  usePluginLogoMap,
  renderPluginIcon,
  normalizeSlug,
  type PluginLogo,
} from "../../hooks";

const VISIBLE_PARAMS_INITIAL = 4;

interface ToolApprovalDialogProps {
  request: ToolApprovalRequest;
  onRespond: (requestId: string, approved: boolean, answer?: string) => void | Promise<void>;
  variant?: ProviderVariant;
  /** Forms keep their actions visible within this height while fields scroll. */
  maxHeight?: string;
  /** Controlled question input for callers that deliver answers themselves. */
  questionControls?: {
    value: string;
    onChange: (value: string) => void;
    submitLabel?: string;
    dismissLabel?: string;
    busy?: boolean;
    readOnly?: boolean;
    error?: string;
    onPrevious?: () => void;
  };
}

// Fields that are either rendered elsewhere (title, browser-open URL) or are
// pure protocol metadata; never shown as a parameter row.
const META_KEYS = new Set([
  "message",
  "mode",
  "requestedSchema",
  "url",
  "serverName",
  "threadId",
  "turnId",
  "elicitationId",
  "_meta",
]);

function titleCase(s: string): string {
  return s
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatParamValue(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

interface ParamRow {
  label: string;
  value: unknown;
}

/**
 * Build display rows for the proposed action. Codex's app-server places the
 * proposed tool args under `_meta` on `mcpServer/elicitation/request`:
 *
 *   - `_meta.tool_params_display`: ordered list with `display_name` /
 *     `value` (preferred — already curated for the UI)
 *   - `_meta.tool_params`: raw key/value object (fallback)
 *
 * For non-elicitation approvals (Bash/Read/etc. routed through the broker
 * with a plain `{ command }` payload), top-level entries are used. The
 * schema-properties fallback only fires when there's nothing else to show.
 */
function buildParamEntries(
  toolInput: Record<string, unknown> | undefined,
  unchecked = false,
): ParamRow[] {
  if (!toolInput) return [];
  // Review the actual arguments, including message and URL, even if a tool
  // supplied its own display labels or metadata.
  if (unchecked) return Object.entries(toolInput).map(([key, value]) => ({ label: titleCase(key), value }));

  const meta = isPlainObject(toolInput._meta) ? toolInput._meta : null;

  if (meta && Array.isArray(meta.tool_params_display)) {
    const rows = meta.tool_params_display
      .filter(isPlainObject)
      .map((p) => ({
        label:
          (typeof p.display_name === "string" && p.display_name) ||
          (typeof p.name === "string" && p.name) ||
          "",
        value: p.value,
      }))
      .filter((r) => r.label);
    if (rows.length > 0) return rows;
  }

  if (meta && isPlainObject(meta.tool_params)) {
    return Object.entries(meta.tool_params).map(([k, v]) => ({
      label: titleCase(k),
      value: v,
    }));
  }

  const top = Object.entries(toolInput).filter(([k]) => !META_KEYS.has(k));
  if (top.length > 0) {
    return top.map(([k, v]) => ({ label: titleCase(k), value: v }));
  }

  if (
    isPlainObject(toolInput.requestedSchema) &&
    isPlainObject(toolInput.requestedSchema.properties)
  ) {
    return Object.keys(toolInput.requestedSchema.properties).map((k) => ({
      label: titleCase(k),
      value: "",
    }));
  }

  return [];
}

/**
 * Resolve a label/icon for the dialog header. Order:
 *   1. `_meta.connector_name` (e.g. "Google Calendar") matched to VENDORS
 *      by label — set on connector elicitations routed through a bridge
 *      server like `codex_apps`.
 *   2. `toolName` matched to VENDORS by id (e.g. "computer-use") — direct
 *      elicitations from a registered vendor server.
 *   3. Generic `resolveTool` fallback (title-cased + Mcp icon).
 */
function resolveHeader(
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
): { label: string; icon: React.ReactNode } {
  const meta = isPlainObject(toolInput?._meta) ? toolInput._meta : null;
  const connectorName =
    (typeof meta?.connector_name === "string" && meta.connector_name) ||
    undefined;

  if (connectorName) {
    const v = VENDORS.find(
      (v) => v.label.toLowerCase() === connectorName.toLowerCase(),
    );
    if (v) return { label: v.label, icon: v.icon };
    return { label: connectorName, icon: resolveTool(toolName).icon };
  }

  const byId = VENDORS.find((v) => v.id === toolName.toLowerCase());
  if (byId) return { label: byId.label, icon: byId.icon };

  const fallback = resolveTool(toolName);
  return { label: fallback.displayName, icon: fallback.icon };
}

/**
 * Find the codex plugin logo for this approval so the header can show the
 * plugin's real brand glyph instead of the generic MCP icon — mirroring
 * `tool-call-item.tsx`. Unlike a tool-call event (full `mcp__<slug>__…` name),
 * an approval carries the connector/server name (`"Netlify"`) plus optional
 * `_meta.connector_name`, so we try several slug spellings, all normalized so
 * separator mismatches still resolve. Returns undefined off codex (empty map)
 * or when nothing matches, letting the caller keep the static icon.
 */
function findPluginLogo(
  pluginLogos: ReadonlyMap<string, PluginLogo>,
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
  vendorId: string | undefined,
): PluginLogo | undefined {
  if (pluginLogos.size === 0) return undefined;
  const meta = isPlainObject(toolInput?._meta) ? toolInput._meta : null;
  const candidates: string[] = [];
  if (typeof meta?.connector_name === "string") candidates.push(meta.connector_name);
  if (vendorId) candidates.push(vendorId);
  if (toolName) {
    candidates.push(toolName);
    // Bridge tool names arrive as `<slug>_<tool>` — index the leading slug too.
    const firstToken = toolName.split(/[\s._-]+/)[0];
    if (firstToken) candidates.push(firstToken);
  }
  for (const c of candidates) {
    const hit = pluginLogos.get(normalizeSlug(c));
    if (hit) return hit;
  }
  return undefined;
}

const RISK_TONES = new Map<string, StatusTone>([
  ["high", "danger"],
  ["medium", "warning"],
  ["low", "success"],
]);

/** The small uppercase line over a request's question. */
function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <Text
      as="div"
      size="xxs"
      tone="subtle"
      weight="semibold"
      className="uppercase tracking-wide"
    >
      {children}
    </Text>
  );
}

function CloseControl({ onClick, disabled, className }: { onClick: () => void; disabled?: boolean; className?: string }) {
  return (
    <Button variant="icon" iconSize="sm" aria-label="Close" className={className} onClick={onClick} disabled={disabled}>
      <Close className="size-3.5" />
    </Button>
  );
}

/** One `label: value` line in the tool's parameter list. */
function ParamRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <Text as="div" size="inherit" tone="subtle" className="w-28 shrink-0">
        {label}
      </Text>
      <Text
        as="div"
        size="inherit"
        className="min-w-0 flex-1 whitespace-pre-wrap wrap-break-word"
      >
        {value}
      </Text>
    </div>
  );
}

export function ToolApprovalDialog(props: ToolApprovalDialogProps) {
  useShownRequest(props.request.runId);
  const [revision, advance] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => onTransportChange(advance), []);
  const identity = `${props.request.requestId}:${props.request.approvalToken ?? ""}:${revision}`;
  const owner = useMemo(() => ({ ...createDecisionOwner(), identity }), [identity]);
  const [sending, setSending] = useState<typeof owner>();
  const [failure, setFailure] = useState<{ owner: typeof owner; message: string }>();
  useLayoutEffect(() => {
    owner.attach(); const off = onTransportChange(() => owner.retire());
    return () => { off(); owner.detach(); };
  }, [owner]);
  const respond = (...args: Parameters<ToolApprovalDialogProps["onRespond"]>) => {
    const lease = owner.begin();
    if (!lease) return;
    setSending(owner); setFailure(undefined);
    let result: void | Promise<void>;
    try { result = props.onRespond(...args); }
    catch (error) { result = Promise.reject(error); }
    void Promise.resolve(result).catch((error) => {
      if (lease.current()) setFailure({ owner, message: error instanceof Error ? error.message : "Could not send the decision. Retry." });
    }).finally(() => { if (lease.current()) setSending(undefined); lease.finish(); });
  };
  return <fieldset className="contents" disabled={sending === owner} aria-busy={sending === owner}>
    <ToolApprovalDialogContents key={identity} {...props} onRespond={respond} sending={sending === owner} />
    {failure?.owner === owner && <Caption role="alert" tone="danger" className="block px-4 py-2">{failure.message}</Caption>}
  </fieldset>;
}

function ToolApprovalDialogContents({
  request,
  onRespond,
  variant,
  maxHeight = "55dvh",
  questionControls,
  sending,
}: ToolApprovalDialogProps & { sending: boolean }) {
  const isCursor = variant === "cursor";
  const isCodex = variant === "codex";
  const structuredQuestion = request.questionAnswerFormat === "structured";
  const canEnterCustomAnswer = !isCursor || structuredQuestion;
  const unchecked = request.autoModeUnchecked === true;
  const canRememberCommand = request.sessionApprovalScope === "command";
  const canAllowForSession = (isCodex || canRememberCommand) && !unchecked && !request.suppressAlwaysAllowRule;
  const pluginLogos = usePluginLogoMap();
  const [selectedOptions, setSelectedOptions] = useState<string[]>([]);
  const [freeText, setFreeText] = useState("");
  const [allowForSession, setAllowForSession] = useState(false);
  const [showAllParams, setShowAllParams] = useState(false);
  const elicitSchema = useMemo(
    () =>
      request.kind === "elicitation" && request.elicitationMode !== "url"
        ? parseElicitationSchema(request.requestedSchema)
        : { fields: [], unsupported: [] },
    [request.kind, request.elicitationMode, request.requestedSchema],
  );
  const elicitFields = elicitSchema.fields;
  const [elicitValues, setElicitValues] = useState<ElicitationValues>(() => getElicitationDefaultValues(elicitFields));
  const [elicitErrors, setElicitErrors] = useState<Record<string, string>>({});

  const handleElicitChange = useCallback((name: string, value: string | boolean | string[]) => {
    setElicitValues((prev) => ({ ...prev, [name]: value }));
    setElicitErrors({});
  }, []);

  /**
   * The URL flow is the whole point of a "url" elicitation: the user has to
   * visit it for the server-side step to complete, so open it as part of
   * accepting rather than leaving them a link to find.
   */
  const handleElicitAcceptUrl = useCallback(() => {
    if (request.url) window.api.shell.openExternal(request.url);
    onRespond(request.requestId, true);
  }, [request.url, request.requestId, onRespond]);

  const handleElicitSubmit = useCallback(() => {
    if (elicitSchema.unsupported.length > 0) return;
    const result = buildElicitationContent(elicitFields, elicitValues);
    if (!result.ok) {
      setElicitErrors(result.errors);
      return;
    }
    // The broker carries a single free-form `answer`; the driver parses it back
    // into the MCP `content` object.
    onRespond(request.requestId, true, JSON.stringify(result.content));
  }, [elicitFields, elicitSchema.unsupported, elicitValues, request.requestId, onRespond]);

  const handleAllow = useCallback(() => {
    onRespond(
      request.requestId,
      true,
      canAllowForSession && allowForSession ? "acceptForSession" : undefined,
    );
  }, [request.requestId, canAllowForSession, allowForSession, onRespond]);

  const handleDeny = useCallback(() => {
    onRespond(request.requestId, false);
  }, [request.requestId, onRespond]);

  // Codex dismisses a question with an empty answer. Cursor has a distinct
  // skipped outcome, which is approval with no answer. Claude
  // dismissals are not skips, and an async question card only closes locally.
  const skipQuestion = request.kind === "ask_user" && !questionControls && (isCodex || isCursor || structuredQuestion);
  const questionDismissLabel = questionControls?.dismissLabel ?? (skipQuestion ? "Skip" : "Dismiss");
  const handleQuestionDismiss = useCallback(() => {
    if (questionControls?.busy) return;
    if ((isCursor || structuredQuestion) && !questionControls) {
      onRespond(request.requestId, true);
      return;
    }
    onRespond(request.requestId, false);
  }, [questionControls, isCursor, structuredQuestion, onRespond, request.requestId]);
  const submitsOnChoose = request.kind === "ask_user" && !questionControls && !request.multiSelect;

  const sendQuestionAnswer = useCallback((choices: string[], customAnswer: string) => {
    const answer = structuredQuestion
      ? JSON.stringify({ type: "mains/question-answer", selectedOptions: choices, customAnswer: customAnswer || undefined } satisfies StructuredQuestionAnswer)
      : choices.length > 0 ? choices.join(", ") : customAnswer;
    onRespond(request.requestId, true, answer);
  }, [structuredQuestion, onRespond, request.requestId]);

  const handleSubmitAnswer = useCallback(() => {
    if (questionControls) {
      if (!questionControls.busy && questionControls.value.trim()) {
        onRespond(request.requestId, true, questionControls.value.trim());
      }
      return;
    }
    const customAnswer = canEnterCustomAnswer ? freeText.trim() : "";
    if (selectedOptions.length > 0 || customAnswer) sendQuestionAnswer(selectedOptions, customAnswer);
  }, [request.requestId, selectedOptions, freeText, canEnterCustomAnswer, onRespond, questionControls, sendQuestionAnswer]);

  const toggleOption = useCallback(
    (label: string) => {
      if (questionControls) {
        questionControls.onChange(questionControls.value === label ? "" : label);
        return;
      }
      if (request.multiSelect) {
        setSelectedOptions((prev) =>
          prev.includes(label)
            ? prev.filter((o) => o !== label)
            : [...prev, label],
        );
      } else {
        setSelectedOptions((prev) => (prev.includes(label) ? [] : [label]));
      }
    },
    [request.multiSelect, questionControls],
  );

  const chooseOption = useCallback((label: string) => {
    if (questionControls?.busy || questionControls?.readOnly) return;
    if (!questionControls && !request.multiSelect) {
      sendQuestionAnswer([label], structuredQuestion ? freeText.trim() : "");
      return;
    }
    toggleOption(label);
  }, [questionControls, request.multiSelect, sendQuestionAnswer, structuredQuestion, freeText, toggleOption]);

  const canSubmit =
    questionControls ? questionControls.value.trim().length > 0
      : selectedOptions.length > 0 || (canEnterCustomAnswer && freeText.trim().length > 0);

  if (request.kind === "elicitation") {
    const isUrlMode = request.elicitationMode === "url" && !!request.url;
    return (
      <div
        className="mx-auto mb-1 flex w-full max-w-210 flex-col overflow-hidden rounded-[28px] glass-surface"
        style={{ maxHeight }}
      >
        <div className="flex shrink-0 gap-3 px-3.5 pb-2 pt-3.5 sm:px-4 sm:pt-4">
          <Question className="mt-0.5 size-4 shrink-0 text-primary-600 dark:text-primary-400" />
          <div className="min-w-0 flex-1 space-y-2">
            <Eyebrow>
              {request.header || `${request.serverName ?? "MCP"} needs input`}
            </Eyebrow>
            <Body weight="medium" className="leading-snug">
              {request.question || "An MCP server is requesting input."}
            </Body>
            {request.description && (
              <Caption tone="faint" className="block">
                {request.description}
              </Caption>
            )}
            {isUrlMode && (
              <Caption tone="faint" className="block truncate font-mono">
                {request.url}
              </Caption>
            )}
          </div>
          <CloseControl className="shrink-0" onClick={() => onRespond(request.requestId, false, "cancel")} />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain noscrollbar">
          {!isUrlMode && (
            <ElicitationForm
              fields={elicitFields}
              values={elicitValues}
              onChange={handleElicitChange}
              errors={elicitErrors}
              disabled={sending}
            />
          )}

          {elicitSchema.unsupported.length > 0 && (
            <Caption role="alert" tone="danger" className="block px-3.5 pb-2 sm:px-4">
              This form contains unsupported fields: {elicitSchema.unsupported.join(", ")}.
            </Caption>
          )}
        </div>

        <div className="shrink-0 border-t border-primary-200/40 px-3.5 py-3 dark:border-primary-700/25 sm:px-4">
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => onRespond(request.requestId, false, "cancel")}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              className="min-w-18"
              onClick={handleDeny}
              autoFocus={request.defaultToNo}
            >
              Decline
            </Button>
            <Button
              variant="primary"
              className="min-w-18 font-semibold shadow-sm disabled:opacity-45"
              onClick={isUrlMode ? handleElicitAcceptUrl : handleElicitSubmit}
              disabled={!isUrlMode && elicitSchema.unsupported.length > 0}
            >
              {isUrlMode ? "Open & continue" : "Submit"}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (request.kind === "ask_user") {
    return (
      <div className="mx-auto mb-1 flex w-full max-w-210 flex-col overflow-hidden rounded-[28px] glass-surface" style={{ maxHeight }}>
          <div className="flex shrink-0 gap-3 px-3.5 pb-2 pt-3.5 sm:px-4 sm:pt-4">
            <Question className="mt-0.5 size-4 shrink-0 text-primary-600 dark:text-primary-400" />
            <div className="min-w-0 flex-1 space-y-2">
              {request.header && (
                <Eyebrow>
                  {request.header}
                </Eyebrow>
              )}
              {request.multiSelect && (
                <div className="flex flex-wrap items-center gap-2">
                  <Text
                    as="span"
                    size="xxs"
                    tone="subtle"
                    weight="medium"
                    className="rounded-lg bg-primary-100/50 px-1.5 py-0.5 dark:bg-primary-900/40"
                  >
                    Multi-select
                  </Text>
                </div>
              )}
              <Body weight="medium" className="leading-snug">
                {request.question || "The agent is asking a question."}
              </Body>
            </div>
            <CloseControl
              className="shrink-0"
              disabled={questionControls?.busy}
              onClick={structuredQuestion ? handleDeny : handleQuestionDismiss}
            />
          </div>

          {request.options && request.options.length > 0 && (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain noscrollbar px-3.5 pb-3 sm:px-4">
              {request.options.map((opt, index) => {
                const isSelected = questionControls ? questionControls.value === opt.label : selectedOptions.includes(opt.label);
                return (
                  <Button
                    key={opt.label}
                    type="button"
                    onClick={() => chooseOption(opt.label)}
                    aria-pressed={submitsOnChoose ? undefined : isSelected}
                    disabled={questionControls?.busy || questionControls?.readOnly}
                    className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-xs transition-colors ${
                      isSelected
                        ? " dark:bg-success/5 bg-success/10"
                        : " bg-primary-100/30 hover:border-primary-300/70 dark:bg-primary/2 dark:hover:border-primary-600/50"
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex size-4 shrink-0 items-center justify-center glass-outline rounded-full ${
                        isSelected
                          ? " bg-success text-primary "
                          : " bg-primary-50 dark:border-primary-600 dark:bg-primary-900/50"
                      }`}
                      aria-hidden
                    >
                      <Text as="span" size="t" tone={isSelected ? "inherit" : "secondary"} weight="bold" className="leading-none">
                        {isSelected ? "✓" : index + 1}
                      </Text>
                    </span>
                    <div className="min-w-0 flex-1">
                      <Text
                        as="span"
                        size="inherit"
                        tone={isSelected ? "success" : "secondary"}
                        weight="semibold"
                      >
                        {opt.label}
                      </Text>
                      {opt.description && (
                        <Text size="xxs" tone="subtle" className="mt-1 leading-relaxed">
                          {opt.description}
                        </Text>
                      )}
                    </div>
                    {submitsOnChoose && (
                      <ChevronLeft aria-hidden className="mt-0.5 size-3.5 shrink-0 rotate-180 text-primary-400" />
                    )}
                  </Button>
                );
              })}
            </div>
          )}

          <div className="shrink-0 px-3.5 py-3 sm:px-4">
            <div
              className={`flex flex-col gap-3 sm:flex-row sm:items-center ${canEnterCustomAnswer ? "" : "sm:justify-end"}`}
            >
              {canEnterCustomAnswer && (
                <label className="min-w-0 flex-1">
                  <span className="sr-only">Custom answer</span>
                  <Input
                    variant="bare"
                    type={request.isSecret ? "password" : "text"}
                    autoComplete={request.isSecret ? "new-password" : undefined}
                    value={questionControls
                      ? request.options?.some((option) => option.label === questionControls.value) ? "" : questionControls.value
                      : freeText}
                    disabled={questionControls?.busy || questionControls?.readOnly}
                    onChange={(e) => questionControls ? questionControls.onChange(e.target.value) : setFreeText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (!request.defaultToNo) handleSubmitAnswer();
                    }}
                    placeholder="Type a custom answer…"
                    className="min-h-11 w-full rounded-xl glass-input px-3 py-2 text-xs text-primary-900 transition-colors placeholder:text-primary-500 focus:outline-none dark:bg-primary-800/50 dark:text-primary-100 dark:placeholder:text-primary-500"
                  />
                </label>
              )}
              <div className="flex shrink-0 items-center justify-end gap-2">
                {questionControls?.onPrevious && (
                  <Button variant="ghost" disabled={questionControls.busy || questionControls.readOnly} onClick={questionControls.onPrevious}>Back</Button>
                )}
                <Button
                  variant="secondary"
                  className="min-w-18"
                  onClick={handleQuestionDismiss}
                  autoFocus={request.defaultToNo}
                  disabled={questionControls?.busy}
                >
                  {questionDismissLabel}
                </Button>
                {(!submitsOnChoose || canEnterCustomAnswer) && (
                  <Button
                    variant="primary"
                    className="min-w-18 font-semibold shadow-sm disabled:opacity-45"
                    onClick={handleSubmitAnswer}
                    disabled={!canSubmit || questionControls?.busy}
                    isLoading={questionControls?.busy}
                  >
                    {questionControls?.submitLabel ?? "Submit"}
                  </Button>
                )}
              </div>
            </div>
            {questionControls?.error && <Caption role="alert" tone="danger" className="mt-2 block">{questionControls.error}</Caption>}
          </div>
      </div>
    );
  }

  // Builtin tools (Bash/Read/Edit/…) have rich specialized renderers in
  // ToolInputPreview (code blocks, diffs, file paths). Elicitations and
  // unknown tools fall back to a generic key-value table.
  const resolved = resolveTool(request.toolName);
  const header = resolveHeader(request.toolName, request.toolInput);
  // Swap the generic header glyph for the codex plugin's real logo when one
  // matches (same treatment tool-call-item gives plugin tool calls).
  const pluginLogo = findPluginLogo(
    pluginLogos,
    request.toolName,
    request.toolInput,
    resolved.vendorId,
  );
  const headerIcon = renderPluginIcon(pluginLogo) ?? header.icon;
  const meta = !unchecked && isPlainObject(request.toolInput?._meta)
    ? request.toolInput._meta
    : null;
  const subtitle =
    typeof meta?.subtitle === "string" ? meta.subtitle : request.description;
  const riskLevel =
    typeof meta?.riskLevel === "string"
      ? meta.riskLevel.toLowerCase()
      : undefined;
  const riskTone = riskLevel ? RISK_TONES.get(riskLevel) : undefined;
  const message =
    request.question ??
    (unchecked ? "Auto mode couldn’t check this action. Allow it once?" : undefined) ??
    (typeof request.toolInput?.message === "string" ? request.toolInput.message : undefined) ??
    `Allow ${header.label}?`;
  // apply_patch / rg aren't in the builtin registry but ToolInputPreview knows
  // how to render them (a diff / a grep-style query), so route them through the
  // rich preview instead of dumping raw args in the generic param table.
  const showRichPreview =
    (resolved.isBuiltin ||
      ["apply_patch", "filechange", "rg"].includes(request.toolName.toLowerCase())) &&
    !!request.toolInput;
  const paramEntries = !showRichPreview
    ? buildParamEntries(request.toolInput, unchecked)
    : [];
  const hiddenCount = Math.max(0, paramEntries.length - VISIBLE_PARAMS_INITIAL);
  const initialParamEntries = paramEntries.slice(0, VISIBLE_PARAMS_INITIAL);
  const extraParamEntries = paramEntries.slice(VISIBLE_PARAMS_INITIAL);
  const hasBody = showRichPreview || paramEntries.length > 0 || !!subtitle;

  return (
    <div className="mx-auto mb-1 flex w-full max-w-210 flex-col overflow-hidden rounded-[28px] glass-surface" style={{ maxHeight }}>
      <div className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-3.5">
        <Text as="span" size="inherit" tone="subtle">
          {headerIcon}
        </Text>
        <Text as="span" tone="muted" weight="medium" className="min-w-0 wrap-anywhere">
          {unchecked ? request.toolName : request.header || header.label}
        </Text>
        {unchecked && <StatusBadge tone="warning" className="ml-auto shrink-0">Manual review</StatusBadge>}
        {riskTone && (
          <StatusBadge tone={riskTone} className="ml-auto capitalize">{riskLevel} risk</StatusBadge>
        )}
        <CloseControl className={riskTone || unchecked ? undefined : "ml-auto"} onClick={handleDeny} />
      </div>

      <div className="shrink-0 px-4 pb-3 pt-0.5">
        <Body weight="medium" className="leading-snug">
          {message}
        </Body>
      </div>

      {hasBody && (
        <div className="min-h-0 overflow-y-auto overscroll-contain noscrollbar px-4 pb-3">
          {subtitle && (
            <Caption className="mb-2 block whitespace-pre-wrap wrap-break-word">
              {subtitle}
            </Caption>
          )}
          {showRichPreview ? (
            <ToolInputPreview
              toolName={request.toolName}
              toolInput={request.toolInput}
            />
          ) : (
            <Text as="div" size="xs" tone="inherit" className="space-y-1.5">
              {initialParamEntries.map((entry, idx) => (
                <ParamRow
                  key={`${entry.label}-${idx}`}
                  label={entry.label}
                  value={formatParamValue(entry.value)}
                />
              ))}
              {extraParamEntries.length > 0 && (
                <div
                  className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
                  style={{
                    gridTemplateRows: showAllParams ? "1fr" : "0fr",
                  }}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="space-y-1.5 pt-0">
                      {extraParamEntries.map((entry, idx) => (
                        <ParamRow
                          key={`${entry.label}-${idx + VISIBLE_PARAMS_INITIAL}`}
                          label={entry.label}
                          value={formatParamValue(entry.value)}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {hiddenCount > 0 && (
                <Button
                  aria-expanded={showAllParams}
                  onClick={() => setShowAllParams((v) => !v)}
                  className="mt-1 inline-flex items-center gap-1 text-xs text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                >
                  <span>
                    {showAllParams
                      ? "Show fewer"
                      : `Show ${hiddenCount} more item${hiddenCount === 1 ? "" : "s"}`}
                  </span>
                  <ArrowUp
                    className={`size-3.5 shrink-0 transition-transform duration-300 ease-out motion-reduce:transition-none ${
                      showAllParams ? "rotate-180" : "rotate-90"
                    }`}
                    aria-hidden
                  />
                </Button>
              )}
            </Text>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-2">
        {canAllowForSession ? (
          <Text
            as="label"
            size="xs"
            tone="subtle"
            className="flex cursor-pointer select-none items-center gap-2 mb-2"
          >
            <Checkbox
              checked={allowForSession}
              onChange={() => setAllowForSession((v) => !v)}
            />
            {canRememberCommand ? "Allow this command in this chat" : "Allow for this run"}
          </Text>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2 mb-2">
          <Button variant="secondary" onClick={handleDeny} autoFocus={unchecked || request.defaultToNo}>
            {unchecked ? "Deny" : "Cancel"}
          </Button>
          <Button variant="primary" onClick={handleAllow}>
            {unchecked ? "Allow once" : "Allow"}
          </Button>
        </div>
      </div>
    </div>
  );
}
