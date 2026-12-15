import type { PulseFrequency, RoutineSchedule } from "./routine-schedule";

/** V1 uses one outgoing link per step. Canvas coordinates never determine execution order. */
export interface PlaybookTiming {
  frequency: PulseFrequency;
  dayOfWeek: number | null;
  hour: number;
  minute: number;
  timezone: string;
  schedule?: RoutineSchedule | null;
}

export type PlaybookAction =
  // A blank Entry has no automatic trigger. It can still be run manually.
  | { kind: "entry"; timing: PlaybookTiming | null; webhook?: never }
  | { kind: "entry"; webhook: true; timing?: never }
  | { kind: "prompt"; text: string }
  | { kind: "mate"; assistantId: string | null; workspaceId: string | null; instructions: string }
  | { kind: "approval"; question: string }
  | { kind: "output"; destination: "notification" | "atlas"; title: string };

export type PlaybookStep = PlaybookAction & {
  id: string;
  nextId: string | null;
  x: number;
  y: number;
};

export interface PlaybookDraft {
  title: string;
  steps: PlaybookStep[];
}

export interface PlaybookVersion extends PlaybookDraft {
  revision: number;
}

export const PLAYBOOK_MAX_STEPS = 32;
export const PLAYBOOK_STATUSES = ["running", "blocked", "waiting", "completed", "failed", "canceled", "rejected"] as const;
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

export interface PlaybookSummary {
  id: string;
  title: string;
  revision: number;
  stepCount: number;
  nextRunAt: number | null;
  scheduledRevision: number | null;
  scheduleError: string | null;
  latest: PlaybookRunSummary | null;
}

export interface Playbook extends PlaybookSummary {
  steps: PlaybookStep[];
  history: PlaybookRunSummary[];
  /** The draft can have a newer revision just because a card moved. */
  hasUnpublishedChanges: boolean;
  /** Only IDs are exposed on the canvas. Credentials are read separately. */
  webhookEntryIds: string[];
  liveWebhookEntryIds: string[];
}

export interface PlaybookWebhook { playbookId: string; entryId: string }
export interface PlaybookAttempt {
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
}

export interface PlaybookIdentity { id: string; revision: number }
export type SavePlaybook = PlaybookIdentity & PlaybookDraft;
export type StartPlaybook = PlaybookIdentity & {
  requestId: string;
  /** Selects an Entry or a Mate with no preceding execution step. */
  entryId?: string;
  test?: { stepId: string; input: string };
};
export interface PlaybookDecision { runId: string; attemptId: string }
export interface PlaybookChange {
  playbookId: string;
  runId?: string;
  notice?: { kind: "result"; title: string } | { kind: "run"; title: string; body: string };
}

export function acceptsPlaybookInput(kind: PlaybookStep["kind"]) {
  return kind !== "entry" && kind !== "prompt";
}

/** Prompts add text to a Mate without making it a downstream task. */
export function playbookSources(steps: PlaybookStep[]) {
  const downstream = new Set(steps.filter(step => step.kind !== "prompt").map(step => step.nextId));
  return steps.filter(step => (step.kind === "entry" || step.kind === "mate")
    && step.nextId !== null && !downstream.has(step.id));
}

/** Draft order is stable when users move cards. Scope by card ID, even if two tasks use the same Mate. */
export function matePromptText(steps: PlaybookStep[], mateId: string) {
  return steps.flatMap(step => step.kind === "prompt" && step.nextId === mateId ? [step.text.trim()] : [])
    .filter(Boolean).join("\n\n");
}

/** A card can be shared by several paths. A single run follows only one of them. */
export function checkPlaybookLinks(steps: PlaybookStep[]) {
  const byId = new Map(steps.map(step => [step.id, step]));
  if (byId.size !== steps.length) throw new Error("Each step needs its own ID");
  const incoming = new Set<string>();
  for (const step of steps) {
    if (step.nextId === null) continue;
    const next = byId.get(step.nextId);
    if (!next) throw new Error("Choose an existing step to connect");
    if (step.kind === "output") throw new Error("Output must be the last step");
    if (!acceptsPlaybookInput(next.kind)) {
      throw new Error(next.kind === "entry" ? "An Entry must be the first step" : "A Prompt cannot receive connections");
    }
    if (step.kind === "prompt" && next.kind !== "mate") throw new Error("Connect a Prompt directly to a Mate");
    incoming.add(next.id);
  }
  const loop = "Playbooks cannot loop back to an earlier step";
  const visited = new Set<string>();
  const paths = steps.filter(step => !incoming.has(step.id)).map(first => {
    const path: PlaybookStep[] = [];
    let step: PlaybookStep | undefined = first;
    while (step) {
      if (path.includes(step)) throw new Error(loop);
      visited.add(step.id);
      path.push(step);
      step = step.nextId === null ? undefined : byId.get(step.nextId);
    }
    return path;
  });
  if (visited.size !== steps.length) throw new Error(loop);
  return paths;
}

/** Only automatic paths and the Prompts feeding them are published. Keep Prompt order intact. */
function automaticSteps(steps: PlaybookStep[]) {
  const paths = checkPlaybookLinks(steps).filter(([first]) => first.kind === "entry" && (first.timing || first.webhook));
  const ids = new Set(paths.flat().map(step => step.id));
  return steps.filter(step => ids.has(step.id) || (step.kind === "prompt" && step.nextId !== null && ids.has(step.nextId)));
}

function stepDefinition({ x: _x, y: _y, ...definition }: PlaybookStep) {
  return JSON.stringify(definition);
}

/** Compare pending edits and saved drafts by the same rules, independently of canvas layout. */
export function samePlaybookAutomation(a: PlaybookDraft, b: PlaybookDraft) {
  if (a.title.trim() !== b.title.trim()) return false;
  const left = automaticSteps(a.steps);
  const right = automaticSteps(b.steps);
  return left.length === right.length && left.every((step, i) =>
    step === right[i] || stepDefinition(step) === stepDefinition(right[i]));
}

export function checkPlaybookStep(step: PlaybookStep, steps: PlaybookStep[]) {
  if (step.kind === "mate") {
    if (!step.assistantId) throw new Error("Choose a Mate for each task");
    if (!step.instructions.trim() && !matePromptText(steps, step.id)) throw new Error("Add instructions or connect a Prompt to the Mate");
  }
  if (step.kind === "prompt" && !step.text.trim()) throw new Error("Enter the prompt text");
  if (step.kind === "approval" && !step.question.trim()) throw new Error("Enter an approval question");
}

/** Follow the selected execution path. Prompt cards supply text and never run as part of the chain. */
export function playbookPath(steps: PlaybookStep[], entryId?: string) {
  const paths = checkPlaybookLinks(steps);
  if (!paths.length) throw new Error("Add a step to get started");
  const sources = playbookSources(steps);
  if (!sources.length) throw new Error("Connect an Entry or Mate to start the playbook");
  if (entryId === undefined && sources.length > 1) throw new Error("Choose an Entry or Mate to run");
  const start = entryId === undefined ? sources[0] : sources.find(step => step.id === entryId);
  if (!start) throw new Error("Choose a starting Entry or Mate connected to the flow");
  // Several Prompt edges can lead to the same starting Mate. Their suffix is identical.
  const route = paths.find(items => items.includes(start))!;
  const path = route.slice(route.indexOf(start));
  let hasInput = false;
  for (const step of path) {
    checkPlaybookStep(step, steps);
    if (step.kind === "mate") hasInput = true;
    if (!hasInput && (step.kind === "output" || step.kind === "approval")) {
      throw new Error("Add a Mate before reviewing or delivering a result");
    }
  }
  if (path.at(-1)?.kind !== "output") throw new Error("Finish the playbook with an output");
  return path;
}
