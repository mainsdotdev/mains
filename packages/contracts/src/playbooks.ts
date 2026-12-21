import type { PulseFrequency, RoutineSchedule } from "./routine-schedule";


export interface PlaybookTiming {
  frequency: PulseFrequency;
  dayOfWeek: number | null;
  hour: number;
  minute: number;
  timezone: string;
  schedule?: RoutineSchedule | null;
}

export type PlaybookLink = { port: string; to: string };
export type ConditionExit = { id: string; label: string; end?: boolean };
export const ruleOperators = ["equals", "contains", "exists", "gt", "lt", "gte", "lte"] as const;
export type PlaybookModel = { providerId: string; model: string };
export const PLAYBOOK_FILE_LIMIT = 20 * 1024 * 1024;
export type PlaybookFile = {
  kind: "image" | "document";
  fileId: string;
  name: string;
  byteSize: number;
};
export type PlaybookUpload = { name: string; data: string };

const fileTypes = new Map(Object.entries({
  png: "image/png", apng: "image/apng", jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg",
  webp: "image/webp", gif: "image/gif", bmp: "image/bmp", avif: "image/avif", svg: "image/svg+xml",
  tif: "image/tiff", tiff: "image/tiff", heic: "image/heic", heif: "image/heif", ico: "image/x-icon",
  pdf: "application/pdf", doc: "application/msword", txt: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}));

export function playbookFileType(name: string) {
  const mimeType = fileTypes.get(/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "");
  if (!mimeType) throw new Error("Choose an image or a PDF, DOC, DOCX or TXT document");
  const kind: PlaybookFile["kind"] = mimeType.startsWith("image/") ? "image" : "document";
  return { kind, mimeType };
}

export type PlaybookAction =
  // A blank Entry has no automatic trigger. It can still be run manually.
  | { kind: "entry"; timing: PlaybookTiming | null; webhook?: never }
  | { kind: "entry"; webhook: true; timing?: never }
  | { kind: "prompt"; text: string }
  | PlaybookFile
  | { kind: "run"; providerId: string | null; model: string | null; effortLevel?: string | null;
      workspaceId: string | null; instructions: string; retries?: number; fallback?: boolean }
  | { kind: "mate"; assistantId: string | null; workspaceId: string | null; instructions: string; retries?: number; fallback?: boolean }
  | { kind: "condition"; mode: "rule" | "ai"; field: string; operator: (typeof ruleOperators)[number];
      value: string; criteria: string; exits: ConditionExit[] }
  | { kind: "parallel"; mergeId: string; branches: string[]; limit: number | "all" }
  | { kind: "merge"; threshold: number | null; format: "sections" | "text" | "json"; failure: "stop" | "continue" | "retry" }
  | { kind: "approval"; question: string }
  | { kind: "output"; destination: "notification" | "atlas"; title: string };

export type PlaybookStep = PlaybookAction & {
  id: string;
  /** Ordered outgoing links. The source is this step, never a canvas position. */
  links: readonly PlaybookLink[];
  x: number;
  y: number;
};

export type PlaybookTaskStep = Extract<PlaybookStep, { kind: "mate" | "run" }>;

export function isPlaybookTask(step: PlaybookStep | undefined): step is PlaybookTaskStep {
  return step?.kind === "mate" || step?.kind === "run";
}

export const PLAYBOOK_MAX_ANNOTATIONS = 100;
export const PLAYBOOK_ANNOTATION_LENGTH = 6000;
export const PLAYBOOK_MAX_STROKE_POINTS = 2048;
export const playbookStrokeSizes = ["thin", "medium", "thick"] as const;
export const playbookAnnotationColors = ["default", "yellow", "orange", "pink", "blue", "green"] as const;
export const playbookAnnotationSizes = ["small", "medium", "large", "title"] as const;
export const playbookAnnotationBounds = {
  text: { minWidth: 80, minHeight: 36 },
  sticky: { minWidth: 128, minHeight: 100 },
  maxWidth: 1600, maxHeight: 1600,
};

interface AnnotationBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: (typeof playbookAnnotationColors)[number];
}

export interface PlaybookNote extends AnnotationBase {
  kind: "text" | "sticky";
  text: string;
  size: (typeof playbookAnnotationSizes)[number];
  bold: boolean;
  strike: boolean;
}

export interface PlaybookDrawing extends AnnotationBase {
  kind: "drawing";
  brush: "pen" | "highlighter";
  size: (typeof playbookStrokeSizes)[number];
  /** Coordinates relative to the drawing origin, optionally including stylus pressure. */
  points: ([number, number] | [number, number, number])[];
}

/** Annotations belong to the draft canvas only. They have no ports or execution semantics. */
export type PlaybookAnnotation = PlaybookNote | PlaybookDrawing;

export const playbookGroupColors = [...playbookAnnotationColors, "purple"] as const;
export type PlaybookGroupColor = (typeof playbookGroupColors)[number];

/** Canvas organization only. Members keep their own coordinates and connections. */
export interface PlaybookGroup {
  id: string;
  name: string;
  color?: PlaybookGroupColor;
  itemIds: string[];
}

export const PLAYBOOK_GROUP_NAME_LENGTH = 80;

/** Removing an item (including a paired card or erased stroke) can dissolve a group. */
export function retainPlaybookGroups(groups: PlaybookGroup[], remaining: Set<string>): PlaybookGroup[] {
  return groups.flatMap(group => {
    const itemIds = group.itemIds.filter(id => remaining.has(id));
    if (itemIds.length < 2) return [];
    return itemIds.length === group.itemIds.length ? group : { ...group, itemIds };
  });
}

export interface PlaybookDraft {
  title: string;
  steps: PlaybookStep[];
  annotations?: PlaybookAnnotation[];
  groups?: PlaybookGroup[];
  /** Layout locks on draft cards and annotations. A locked group includes all of its members. */
  lockedIds?: string[];
}

export interface PlaybookVersion extends Pick<PlaybookDraft, "title" | "steps"> {
  sourceStepId?: string;
  revision: number;
}

export const PLAYBOOK_MAX_STEPS = 64;
export const PLAYBOOK_EDIT_LIMIT = 50;
export const PLAYBOOK_STATUSES = ["running", "blocked", "waiting", "completed", "failed", "canceled", "rejected", "skipped", "partial"] as const;
export type PlaybookStatus = (typeof PLAYBOOK_STATUSES)[number];
export const PLAYBOOK_SOURCES = ["manual", "schedule", "webhook", "test"] as const;
export type PlaybookSource = (typeof PLAYBOOK_SOURCES)[number];

export function playbookInProgress(status: PlaybookStatus) {
  return status === "running" || status === "blocked" || status === "waiting";
}

export interface PlaybookRunSummary {
  id: string;
  playbookId: string;
  revision: number;
  source: PlaybookSource;
  status: PlaybookStatus;
  startedAt: number;
  finishedAt: number | null;
}

export interface PlaybookListOptions {
  includePreview?: boolean;
}

export interface PlaybookSummary {
  id: string;
  title: string;
  revision: number;
  stepCount: number;
  nextRunAt: number | null;
  scheduledRevision: number | null;
  scheduleError: string | null;
  latest: PlaybookRunSummary | null;
  /** Only the grid requests diagram geometry. Never include instructions or file data here. */
  preview?: Pick<PlaybookStep, "id" | "kind" | "x" | "y" | "links">[];
}

export interface Playbook extends PlaybookSummary, PlaybookDraft {
  history: PlaybookRunSummary[];
  /** The draft can have a newer revision just because a card moved. */
  hasUnpublishedChanges: boolean;
  /** Only IDs are exposed on the canvas. Credentials are read separately. */
  webhookEntryIds: string[];
  liveWebhookEntryIds: string[];
}

export interface PlaybookWebhook { playbookId: string; entryId: string }
export interface PlaybookTrace {
  /** Only steps that contributed to the current input, frozen at each fan-in. */
  path: string[];
  port?: string;
  group?: string;
  branch?: string;
  note?: string;
  retryAt?: number;
  automatic?: number;
  invalidInput?: boolean;
  merged?: string[];
  late?: boolean;
}
export interface PlaybookAttempt {
  trace?: PlaybookTrace | null;
  id: string;
  stepId: string;
  attempt: number;
  status: PlaybookStatus;
  input: string;
  result: string | null;
  evidence: string[];
  error: string | null;
  assignmentId: string | null;
  workerRunId: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface PlaybookRun extends PlaybookRunSummary {
  snapshot: PlaybookVersion;
  attempts: PlaybookAttempt[];
  pageId: string | null;
  deliveries?: { stepId: string; pageId: string | null }[];
}

export interface PlaybookIdentity { id: string; revision: number }
export type SavePlaybook = PlaybookIdentity & PlaybookDraft;
export type StartPlaybook = PlaybookIdentity & {
  requestId: string;
  /** Selects an Entry, Run, Mate, or Parallel card with no preceding execution step. */
  entryId?: string;
  test?: { stepId: string; input: string };
};
export interface PlaybookDecision { runId: string; attemptId: string; note?: string }
export interface PlaybookChange {
  playbookId: string;
  runId?: string;
  notice?: { kind: "result"; title: string; stepId?: string; pageId?: string; update?: boolean } | { kind: "run"; title: string; body: string };
}

export function isPlaybookFile(step: PlaybookAction): step is PlaybookFile {
  return step.kind === "image" || step.kind === "document";
}

export function isTaskInput(kind: PlaybookStep["kind"]) {
  return kind === "prompt" || kind === "image" || kind === "document";
}

export function acceptsPlaybookInput(kind: PlaybookStep["kind"]) {
  return kind !== "entry" && !isTaskInput(kind);
}

export function link(to?: string | null, port = "next"): PlaybookLink[] {
  return to ? [{ port, to }] : [];
}

export function stepPorts(step: PlaybookStep) {
  switch (step.kind) {
    case "output": return [];
    case "parallel": return step.branches;
    case "condition": return step.exits.map(exit => exit.id);
    case "approval": return ["next", "reject"];
    case "run":
    case "mate": return step.fallback ? ["next", "fallback"] : ["next"];
    default: return ["next"];
  }
}

function canStartPlaybook(step: PlaybookStep) {
  return step.kind === "entry" || isPlaybookTask(step) || step.kind === "parallel";
}

export function playbookSources(steps: PlaybookStep[]) {
  const downstream = new Set(steps.flatMap(step => isTaskInput(step.kind) ? [] : step.links.map(edge => edge.to)));
  return steps.filter(step => canStartPlaybook(step) && step.links.length && !downstream.has(step.id));
}

export function missingPlaybookSourceMessage(steps: PlaybookStep[]) {
  return steps.some(canStartPlaybook)
    ? "Connect Entry, Run, Mate, or Parallel to the next step"
    : "Add an Entry, Run, Mate, or Parallel card to start";
}

export function taskPromptText(steps: PlaybookStep[], taskId: string) {
  return steps.flatMap(step => step.kind === "prompt" && step.links[0]?.to === taskId ? [step.text.trim()] : [])
    .filter(Boolean).join("\n\n");
}

/** Collect each reachable card once, even for a diamond with a shared tail. */
export function reachable(steps: PlaybookStep[], start: PlaybookStep) {
  const seen = new Set([start]);
  for (const step of seen) for (const edge of step.links) {
    const target = steps.find(item => item.id === edge.to);
    if (target) seen.add(target);
  }
  return [...seen];
}

export function upstream(steps: PlaybookStep[], id: string) {
  const ids = new Set([id]);
  for (const target of ids) for (const step of steps) {
    if (step.links.some(edge => edge.to === target)) ids.add(step.id);
  }
  return steps.filter(step => step.id !== id && ids.has(step.id));
}

export function checkPlaybookLinks(steps: PlaybookStep[]) {
  const byId = new Map(steps.map(step => [step.id, step]));
  if (byId.size !== steps.length) throw new Error("Each step needs its own ID");
  const incoming = new Set<string>();
  const paired = new Set<string>();
  const attachmentBytes = new Map<string, number>();
  for (const step of steps) {
    if (step.kind === "parallel") {
      if (paired.has(step.mergeId) || byId.get(step.mergeId)?.kind !== "merge") throw new Error("Pair each Parallel with its own Merge");
      paired.add(step.mergeId);
    }
    if (step.kind === "output" && step.links.length) throw new Error("Output must be the last step");
    const ports = stepPorts(step);
    const used = new Set<string>();
    for (const { port, to } of step.links) {
      const next = byId.get(to);
      if (!next) throw new Error("Choose an existing step to connect");
      if (!ports.includes(port) || used.has(`${port}:${to}`)) throw new Error("Choose a valid unused connection");
      used.add(`${port}:${to}`);
      if (isPlaybookFile(next)) throw new Error("Files cannot receive connections");
      if (!acceptsPlaybookInput(next.kind)) throw new Error(next.kind === "entry" ?
        "An Entry must be the first step" : "A Prompt cannot receive connections");
      if (step.kind === "prompt" && !isPlaybookTask(next)) throw new Error("Connect a Prompt directly to a Mate or Run");
      if (isPlaybookFile(step)) {
        if (!isPlaybookTask(next)) throw new Error("Connect files directly to a Mate or Run");
        const total = (attachmentBytes.get(to) ?? 0) + step.byteSize;
        if (total > PLAYBOOK_FILE_LIMIT) throw new Error("Each Mate or Run can receive up to 20 MB of files");
        attachmentBytes.set(to, total);
      }
      if (step.kind === "parallel" && !isPlaybookTask(next)) throw new Error("Start each parallel branch with a Mate or Run");
      if (step.kind === "condition" && step.exits.find(e => e.id === port)?.end) throw new Error("This exit ends the run");
      if (!isPlaybookFile(step) && next.kind !== "output" && step.links.filter(e => e.port === port).length > 1) {
        throw new Error("Use Parallel to connect multiple tasks");
      }
      incoming.add(next.id);
    }
  }
  const visiting = new Set<string>(), done = new Set<string>();
  function visit(step: PlaybookStep) {
    if (visiting.has(step.id)) throw new Error("Playbooks cannot loop back to an earlier step");
    if (done.has(step.id)) return;
    visiting.add(step.id);
    for (const edge of step.links) visit(byId.get(edge.to)!);
    visiting.delete(step.id);
    done.add(step.id);
  }
  steps.forEach(visit);
  return steps.filter(step => !incoming.has(step.id)).map(start => reachable(steps, start));
}

/** Shared files may also target tasks outside the published or running path. */
export function taskInputs(steps: PlaybookStep[], targets: Set<string>): PlaybookStep[] {
  return steps.flatMap(step => {
    if (!isTaskInput(step.kind)) return [];
    const links = step.links.filter(edge => targets.has(edge.to));
    return links.length ? [{ ...step, links }] : [];
  });
}

export function automaticSteps(steps: PlaybookStep[]) {
  const paths = checkPlaybookLinks(steps).filter(([first]) => first.kind === "entry" && (first.timing || first.webhook));
  const ids = new Set(paths.flat().map(step => step.id));
  return [...steps.filter(step => ids.has(step.id)), ...taskInputs(steps, ids)];
}

function stepDefinition({ x: _x, y: _y, ...definition }: PlaybookStep) {
  return JSON.stringify(definition, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export function samePlaybookAutomation(a: PlaybookDraft, b: PlaybookDraft) {
  if (a.title.trim() !== b.title.trim()) return false;
  const left = automaticSteps(a.steps);
  const right = automaticSteps(b.steps);
  return left.length === right.length && left.every((step, i) =>
    step === right[i] || stepDefinition(step) === stepDefinition(right[i]));
}

export function checkPlaybookStep(step: PlaybookStep, steps: PlaybookStep[]) {
  if (isPlaybookTask(step)) {
    if (step.kind === "mate" && !step.assistantId) throw new Error("Choose a Mate for each task");
    if (step.kind === "run" && (!step.providerId || !step.model)) throw new Error("Choose a provider and model for the Run");
    if (!step.instructions.trim() && !taskPromptText(steps, step.id)) {
      throw new Error(`Add instructions or connect a Prompt to the ${step.kind === "run" ? "Run" : "Mate"}`);
    }
  }
  if (step.kind === "prompt" && !step.text.trim()) throw new Error("Enter the prompt text");
  if (step.kind === "approval" && !step.question.trim()) throw new Error("Enter an approval question");
  if (step.kind === "condition" && step.mode === "ai") {
    if (!step.criteria.trim()) throw new Error("Add decision instructions");
    const labels = step.exits.map(exit => exit.label.trim().toLowerCase());
    if (labels.includes("") || new Set(labels).size !== labels.length) throw new Error("Give each exit a distinct name");
  }
}

export function branchSteps(steps: PlaybookStep[], fork: Extract<PlaybookStep, {kind: "parallel"}>, branch: string) {
  const path: PlaybookTaskStep[] = [];
  let target = fork.links.find(edge => edge.port === branch)?.to;
  while (target && target !== fork.mergeId && path.length < steps.length) {
    const step = steps.find(item => item.id === target);
    if (!step || !isPlaybookTask(step) || step.links.length !== 1 || step.links[0].port !== "next") {
      throw new Error("Connect each parallel branch through Mates or Runs to its Merge");
    }
    path.push(step);
    target = step.links[0].to;
  }
  if (!path.length || target !== fork.mergeId) throw new Error("Connect each parallel branch to its Merge");
  return path;
}

/** Validate only the selected source. Unconnected drafts elsewhere stay editable. */
export function playbookPath(steps: PlaybookStep[], entryId?: string) {
  checkPlaybookLinks(steps);
  const sources = playbookSources(steps);
  if (!sources.length) throw new Error(missingPlaybookSourceMessage(steps));
  if (entryId === undefined && sources.length > 1) throw new Error("Choose an Entry, Run, Mate, or Parallel card to run");
  const start = entryId === undefined ? sources[0] : sources.find(step => step.id === entryId);
  if (!start) throw new Error("Choose an Entry, Run, Mate, or Parallel card at the start of the flow");
  const path = reachable(steps, start);
  const grouped = new Set<string>();
  for (const step of path) {
    checkPlaybookStep(step, steps);
    if (step.kind === "parallel") {
      for (const branch of step.branches) {
        for (const member of branchSteps(steps, step, branch)) {
          if (grouped.has(member.id) || steps.filter(s => !isTaskInput(s.kind)).flatMap(s => s.links).filter(e => e.to === member.id).length !== 1) {
            throw new Error("Use a separate Mate or Run card for each parallel branch");
          }
          grouped.add(member.id);
        }
      }
      const merge = path.find(s => s.id === step.mergeId);
      if (merge?.kind !== "merge" || (merge.threshold ?? 1) > step.branches.length ||
          steps.flatMap(s => s.links).filter(e => e.to === step.mergeId).length !== step.branches.length) {
        throw new Error("Check the parallel branch count and Merge inputs");
      }
    }
    if (step.kind === "merge" && !path.some(s => s.kind === "parallel" && s.mergeId === step.id)) {
      throw new Error("Merge requires a Parallel group");
    }
    if (step.kind === "condition") {
      if (step.exits.some(exit => !exit.end && !step.links.some(e => e.port === exit.id))) throw new Error("Connect each Condition exit or mark it as an end");
    } else if (step.kind !== "output" && !step.links.some(e => e.port === "next") && step.kind !== "parallel") {
      throw new Error("Finish the playbook with an output");
    }
  }
  // A manual/scheduled Entry has no result to approve or deliver.
  const empty = new Set<PlaybookStep>(start.kind === "entry" && !start.webhook ? [start] : []);
  for (const step of empty) {
    if (isPlaybookTask(step)) continue;
    if (step.kind === "approval" || step.kind === "output") throw new Error("Add a Mate or Run before reviewing or delivering a result");
    for (const edge of step.links) empty.add(path.find(item => item.id === edge.to)!);
  }
  return path;
}

export function readDataField(input: string, field: string) {
  if (!field.trim()) return input;
  let value: unknown;
  try { value = JSON.parse(input); } catch { return undefined; }
  for (const part of field.trim().split(".")) {
    if (!value || typeof value !== "object" || !Object.prototype.hasOwnProperty.call(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

export function evaluateRule(step: Extract<PlaybookStep, { kind: "condition" }>, input: string) {
  const actual = readDataField(input, step.field);
  if (step.operator === "exists") return actual != null && actual !== "";
  if (actual == null) throw new Error(`Missing field: ${step.field || "input"}`);
  if (step.operator === "equals") {
    if (typeof actual === "object") throw new Error("Choose a text, number or boolean field");
    return String(actual) === step.value;
  }
  if (step.operator === "contains") {
    if (typeof actual !== "string") throw new Error("Choose a text field");
    return actual.includes(step.value);
  }
  const n = Number(step.value);
  if (typeof actual !== "number" || !step.value.trim() || !Number.isFinite(n)) throw new Error("Choose a numeric field and comparison value");
  return step.operator === "gt" ? actual > n : step.operator === "gte" ? actual >= n : step.operator === "lt" ? actual < n : actual <= n;
}

export const variablePattern = /\{\{([\w-]+)\.(result|sources|payload)(?:\.([\w.-]+))?\}\}/g;
