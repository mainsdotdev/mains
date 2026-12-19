import { nanoid } from "@reduxjs/toolkit";
import { branchSteps, isPlaybookTask, isTaskInput, isPlaybookFile, link, type PlaybookFile, reachable, stepPorts, checkPlaybookLinks, PLAYBOOK_MAX_STEPS, type PlaybookAction, type PlaybookStep,
  type PlaybookStatus, type PlaybookTaskStep, type PlaybookTiming } from "@mains/contracts/playbooks";
import { formatSchedule } from "@/features/pulse/lib/format-schedule";
import { todayInTimezone } from "@/features/pulse/lib/schedule-date";

export const stepNames = { entry: "Entry", prompt: "Prompt", image: "Image", document: "Document", run: "Run", mate: "Mate", condition: "Condition", parallel: "Parallel", merge: "Merge", approval: "Approval", output: "Output" };
export const stepKinds = ["entry", "prompt", "image", "document", "run", "mate", "condition", "parallel", "approval", "output"] as const;
export const stepWidth = 296;
export const stepHeight = 148;
export const columnSpacing = stepWidth + 80;
export const rowSpacing = stepHeight + 48;

export function editorStepHeight(kind: PlaybookStep["kind"]) {
  // Leave one more line of instructions above the task controls.
  return kind === "mate" || kind === "run" ? stepHeight + 18 : stepHeight;
}

export function defaultTiming() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return { frequency: "daily", hour: 8, minute: 0, dayOfWeek: null, timezone,
    schedule: { startDate: todayInTimezone(timezone), interval: 1, daysOfWeek: [] } } satisfies PlaybookTiming;
}

export type NewStepKind = Exclude<PlaybookStep["kind"], PlaybookFile["kind"]>;
type TaskKind = PlaybookTaskStep["kind"];
export type ParallelBranches = readonly [TaskKind, TaskKind];
export const defaultParallelBranches: ParallelBranches = ["mate", "mate"];

export function initialAction(kind: NewStepKind): PlaybookAction {
  switch (kind) {
    case "entry": return { kind, timing: null };
    case "prompt": return { kind, text: "" };
    case "run": return { kind, providerId: null, model: null, effortLevel: null, workspaceId: null, instructions: "" };
    case "mate": return { kind, assistantId: null, instructions: "", workspaceId: null };
    case "parallel": return { kind, branches: defaultParallelBranches.map(() => nanoid()), mergeId: nanoid(), limit: 2 };
    case "merge": return { kind, threshold: null, format: "sections", failure: "stop" };
    case "condition": return { kind, mode: "rule", field: "", operator: "equals", value: "", criteria: "",
      exits: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] };
    case "approval": return { kind, question: "" };
    case "output": return { kind, title: "", destination: "notification" };
  }
}

export function describeStep(step: PlaybookStep): string {
  switch (step.kind) {
    case "entry": return step.webhook ? "Webhook" : step.timing ? formatSchedule({ ...step.timing, short: true }) : "Run manually";
    case "image":
    case "document": return step.name;
    case "prompt": return step.text.trim() || "Write a prompt";
    case "run":
    case "mate": return step.instructions.trim() || "Describe the task";
    case "parallel": return `${step.links.length} branches · ${step.limit === "all" ? "All at once" : `Up to ${step.limit} at once`}`;
    case "merge": return `${step.threshold ? step.threshold === 1 ? "First success" : `After ${step.threshold} successes` : "Wait for all"} · ${{ sections: "Task sections", json: "JSON", text: "Plain text" }[step.format]}`;
    case "condition": return step.mode === "ai" ? step.criteria || "Describe how to choose an exit" :
      `${step.field || "Input"} ${operatorLabels[step.operator]} ${step.operator === "exists" ? "" : step.value}`;
    case "approval": return step.question.trim() || "Ask for approval";
    case "output": return step.destination === "atlas" ? "Create an Atlas page" : "Notify me in Mains";
  }
}

export function stepTitle(step: PlaybookStep, steps: PlaybookStep[]) {
  const name = stepNames[step.kind];
  if (step.kind !== "entry" && step.kind !== "run" && step.kind !== "parallel") return name;
  const peers = steps.filter(item => item.kind === step.kind);
  return peers.length > 1 ? `${name} ${peers.findIndex(item => item.id === step.id) + 1}` : name;
}

const statusNames: Record<PlaybookStatus, string> = {
  running: "Running", waiting: "Needs approval", blocked: "Needs attention", failed: "Failed",
  completed: "Completed", canceled: "Canceled", rejected: "Rejected", partial: "Partially completed", skipped: "Skipped",
};

export function statusName(status: PlaybookStatus, stepKind?: PlaybookStep["kind"]) {
  return stepKind === "approval" && status === "completed" ? "Approved" : statusNames[status];
}

export function timeLabel(at: number, seconds = false) {
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: seconds ? "2-digit" : undefined });
}

export const operatorLabels = { equals: "equals", contains: "contains", exists: "exists", gt: ">", lt: "<", gte: "≥", lte: "≤" };

export function portLabel(step: PlaybookStep, port: string) {
  if (step.kind === "condition") return step.exits.find(e => e.id === port)?.label || "Unnamed exit";
  if (step.kind === "parallel") return `Branch ${step.branches.indexOf(port) + 1}`;
  if (step.kind === "approval") return port === "reject" ? "Reject" : "Approve";
  if (isTaskInput(step.kind)) return "Target Mate or Run";
  if (port === "fallback") return "Fallback";
  return "Next step";
}

export function openPorts(step: PlaybookStep) {
  return step.kind === "condition" ? step.exits.filter(e => !e.end).map(e => e.id) : stepPorts(step);
}

export function cardHeight(step: PlaybookStep, editor = true) {
  return Math.max(editor ? editorStepHeight(step.kind) : stepHeight, 44 + openPorts(step).length * 28);
}

export function arrange(steps: PlaybookStep[]) {
  const roots = checkPlaybookLinks(steps);
  const depth = new Map<string, number>();
  function visit(step: PlaybookStep, level: number) {
    if ((depth.get(step.id) ?? -1) >= level) return;
    depth.set(step.id, level);
    for (const edge of step.links) visit(steps.find(item => item.id === edge.to)!, level + 1);
  }
  for (const [root] of roots) visit(root, 0);
  const placed: PlaybookStep[] = [];
  for (const path of roots) {
    for (const step of path) {
      if (placed.some(s => s.id === step.id)) continue;
      const parent = placed.find(s => s.links.some(edge => edge.to === step.id));
      const x = depth.get(step.id)! * columnSpacing;
      placed.push({ ...step, ...freePosition(placed, step, x, parent?.y ?? 0) });
    }
  }
  return steps.map(step => placed.find(s => s.id === step.id)!);
}

/** Files can feed several tasks, and one result can feed several Outputs. A dropdown replaces just its own edge. */
export function connect(steps: PlaybookStep[], from: string, to: string | null, port = "next", replace?: string) {
  const source = steps.find(step => step.id === from);
  if (!source) throw new Error("Choose a source step");
  const output = (id: string) => steps.some(s => s.id === id && s.kind === "output");
  const append = to && (isPlaybookFile(source) || output(to) && source.links.every(e => e.port !== port || output(e.to)));
  const keep = source.links.filter(e => e.port !== port || (replace !== undefined ? e.to !== replace : append));
  const updated = steps.map(step => step.id === from ? { ...step, links: [...keep, ...link(to, port)] } : step);
  checkPlaybookLinks(updated);
  return updated;
}

export function canConnect(steps: PlaybookStep[], from: string, to: string, port = "next", replace?: string) {
  try { connect(steps, from, to, port, replace); return true; }
  catch { return false; }
}

/** Removing a branch keeps the user's task cards, but releases their input to the paired Merge. */
export function updateStep(steps: PlaybookStep[], item: PlaybookStep): PlaybookStep[] {
  const before = steps.find(step => step.id === item.id);
  if (before?.kind !== "parallel" || item.kind !== "parallel") {
    return steps.map(step => step.id === item.id ? item : step);
  }
  const detached = new Set<string>();
  for (const port of before.branches) {
    if (item.branches.includes(port)) continue;
    try {
      const tail = branchSteps(steps, before, port).at(-1);
      if (tail) detached.add(tail.id);
    } catch {
      // Unfinished branches may not yet have a link to a Merge.
    }
  }
  return steps.map(step => {
    if (step.id === item.id) {
      const limit = item.links.length < 3 ? 2 : item.limit === "all" ? "all" : Math.min(item.limit, item.links.length);
      return { ...item, limit };
    }
    if (step.kind === "merge" && step.id === item.mergeId && step.threshold && step.threshold > item.branches.length) {
      return { ...step, threshold: item.branches.length };
    }
    if (detached.has(step.id)) return { ...step, links: step.links.filter(e => e.to !== item.mergeId) };
    return step;
  });
}

export function removeStep(steps: PlaybookStep[], id: string) {
  const removed = steps.find(step => step.id === id);
  const pair = steps.find(s => s.kind === "parallel" && (s.id === id || s.mergeId === id));
  const deleted = new Set([id]);
  if (pair?.kind === "parallel") { deleted.add(pair.id); deleted.add(pair.mergeId); }
  const successors = pair ? [] : removed?.links.filter(e => e.port === "next") ?? [];
  return steps.filter(step => !deleted.has(step.id)).map(step => ({
    ...step, links: step.links.flatMap(edge => {
      if (!deleted.has(edge.to)) return [edge];
      if (isTaskInput(step.kind)) return [];
      return successors.filter(e => step.kind !== "parallel" || steps.some(s => isPlaybookTask(s) && s.id === e.to))
        .map(e => ({ port: edge.port, to: e.to }));
    }),
  }));
}

function overlapsStep(steps: PlaybookStep[], added: PlaybookStep, x: number, y: number) {
  return steps.some(step => Math.abs(step.x - x) < stepWidth + 24 && Math.abs(step.y - y) < (cardHeight(step) + cardHeight(added)) / 2 + 16);
}

function freePosition(steps: PlaybookStep[], added: PlaybookStep, x: number, y: number) {
  while (overlapsStep(steps, added, x, y)) {
    y += rowSpacing;
  }
  return { x, y };
}

export function addFiles(steps: PlaybookStep[], files: PlaybookFile[], targetId?: string, position?: { x: number; y: number }) {
  if (steps.length + files.length > PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  const target = steps.find(s => s.id === targetId && isPlaybookTask(s));
  const x = target ? target.x - columnSpacing : position?.x ?? steps[0]?.x ?? 0;
  const y = target?.y ?? position?.y ?? steps[0]?.y ?? 0;
  const updated = [...steps];
  for (const file of files) {
    const step = { ...file, x, y, id: nanoid(), links: link(target?.id) };
    updated.push({ ...step, ...freePosition(updated, step, x, y) });
  }
  checkPlaybookLinks(updated);
  return updated;
}

/** Only an explicit selection inserts into an existing route. */
export function addStep(steps: PlaybookStep[], kind: NewStepKind, selected?: string, port = "next",
  locked?: ReadonlySet<string>, branches: ParallelBranches = defaultParallelBranches) {
  if (steps.length + (kind === "parallel" ? 4 : 1) > PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  const id = nanoid();
  const action = initialAction(kind);
  const task = kind === "mate" || kind === "run";
  const byId = (key?: string) => steps.find(s => s.id === key);
  let before = byId(selected);
  if (before && isPlaybookFile(before) && !task) before = undefined;
  let after: PlaybookStep[] = [];
  const last = steps.at(-1);
  const left = steps[0]?.x ?? 0;
  let x = !last || last.kind === "output" || last.x >= left + 3 * columnSpacing ? left : last.x + columnSpacing;
  let y = last?.y ?? 0;
  let prepend = false;
  let append = false;
  let links = link();
  if (kind === "prompt") {
    const target = isPlaybookTask(before) ? before : byId(before?.links.find(e => e.port === port)?.to);
    if (isPlaybookTask(target)) { links = link(target.id); x = target.x - columnSpacing; y = target.y; }
    else x = left;
    before = undefined;
  } else if (kind === "entry") {
    const first = checkPlaybookLinks(steps.filter(s => !isPlaybookFile(s))).find(path => path.includes(before!))?.[0];
    if (first) {
      x = first.x; y = first.y;
      if (first.kind === "entry" || first.kind === "prompt") { links = [...first.links]; y += rowSpacing; }
      else { after = [first]; links = link(first.id); }
    } else x = left;
    before = undefined;
  } else {
    if (before?.kind === "prompt" && !task) before = byId(before.links[0]?.to);
    if (before?.kind === "output") {
      const output = before;
      const source = steps.find(s => s.links.some(e => e.to === output.id));
      const incomingPort = source?.links.find(e => e.to === output.id)?.port;
      if (kind === "output" || (source && source.links.filter(e => e.port === incomingPort).length > 1)) {
        // Keep sibling deliveries together on the same exit.
        before = source;
        port = incomingPort ?? port;
      } else {
        prepend = true;
        after = [output];
        links = link(output.id, kind === "condition" ? "yes" : "next");
        x = output.x;
        y = output.y;
        before = undefined;
      }
    }
    if (before) {
      const targets = before.links.filter(e => e.port === port).map(e => byId(e.to)!);
      x = before.x + columnSpacing; y = before.y;
      if (isPlaybookFile(before)) {
        append = true;
      } else if (kind === "output") {
        if (targets.some(item => item.kind !== "output")) throw new Error("Choose the last task or an Output to add a delivery");
        append = true;
      } else {
        after = targets;
        links = before.kind === "parallel" && !targets.length && task
          ? link(before.mergeId) : targets.flatMap(s => link(s.id, kind === "condition" ? "yes" : "next"));
      }
    }
  }
  const width = (kind === "parallel" ? 3 : 1) * columnSpacing;
  const shift = Math.max(0, ...after.map(next => next.x >= x - columnSpacing || Math.abs(next.y - y) < stepHeight ? x + width - next.x : 0));
  const tail = new Set(shift ? after.flatMap(s => reachable(steps, s)) : []);
  // Reserve pinned cards before looking for room for the inserted steps.
  for (const step of tail) if (locked?.has(step.id)) tail.delete(step);
  const occupied = steps.filter(s => !tail.has(s));
  const added: PlaybookStep[] = [];
  function place(step: PlaybookStep) {
    const placed = { ...step, ...freePosition(occupied, step, step.x, step.y) };
    occupied.push(placed);
    return placed;
  }
  if (action.kind === "parallel") {
    const lanes = action.branches.map((port, i) => ({ port, kind: branches[i], to: nanoid(), y: y + i * (rowSpacing + 24) }));
    added.push(place({ ...action, id, links: lanes.map(({ port, to }) => ({ port, to })), x, y }));
    for (const lane of lanes) added.push(place({ ...initialAction(lane.kind), id: lane.to, links: link(action.mergeId), x: x + columnSpacing, y: lane.y }));
    added.push(place({ ...initialAction("merge"), id: action.mergeId, x: x + 2 * columnSpacing, y, links }));
  } else added.push(place({ ...action, id, links, x, y }));
  const updated = steps.map(step => {
    if (before?.id === step.id) return { ...step, links: [...step.links.filter(e => append || e.port !== port), ...link(id, port)] };
    if (prepend && step.links.some(e => e.to === selected)) return { ...step, links: step.links.map(e => e.to === selected ? { ...e, to: id } : e) };
    return tail.has(step) ? place({ ...step, x: step.x + shift }) : step;
  });
  updated.push(...added);
  checkPlaybookLinks(updated);
  return { steps: updated, id };
}
