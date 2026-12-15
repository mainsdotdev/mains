import { nanoid } from "@reduxjs/toolkit";
import { acceptsPlaybookInput, checkPlaybookLinks, PLAYBOOK_MAX_STEPS, type PlaybookAction, type PlaybookStep,
  type PlaybookStatus, type PlaybookTiming } from "@mains/contracts/playbooks";
import { formatSchedule } from "@/features/pulse/lib/format-schedule";
import { todayInTimezone } from "@/features/pulse/lib/schedule-date";

export const stepNames = { entry: "Entry", prompt: "Prompt", mate: "Mate", approval: "Approval", output: "Output" };
export const stepKinds = ["entry", "prompt", "mate", "approval", "output"] as const;
export const stepWidth = 296;
export const stepHeight = 148;
export const columnSpacing = stepWidth + 80;
const rowSpacing = stepHeight + 48;

export function editorStepHeight(kind: PlaybookStep["kind"]) {
  // Leave one more line of instructions above the Mate picker.
  return kind === "mate" ? stepHeight + 18 : stepHeight;
}

export function defaultTiming() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return { frequency: "daily", hour: 8, minute: 0, dayOfWeek: null, timezone,
    schedule: { startDate: todayInTimezone(timezone), interval: 1, daysOfWeek: [] } } satisfies PlaybookTiming;
}

export function initialAction(kind: PlaybookStep["kind"]): PlaybookAction {
  switch (kind) {
    case "entry": return { kind, timing: null };
    case "prompt": return { kind, text: "" };
    case "mate": return { kind, assistantId: null, instructions: "", workspaceId: null };
    case "approval": return { kind, question: "" };
    case "output": return { kind, title: "", destination: "notification" };
  }
}

export function describeStep(step: PlaybookStep): string {
  switch (step.kind) {
    case "entry": return step.webhook ? "Webhook" : step.timing ? formatSchedule({ ...step.timing, short: true }) : "Run manually";
    case "prompt": return step.text.trim() || "Write a prompt";
    case "mate": return step.instructions.trim() || "Describe the task";
    case "approval": return step.question.trim() || "Ask for approval";
    case "output": return step.destination === "atlas" ? "Create an Atlas page" : "Notify me in Mains";
  }
}

export function stepTitle(step: PlaybookStep, steps: PlaybookStep[]) {
  if (step.kind !== "entry") return stepNames[step.kind];
  const entries = steps.filter(item => item.kind === "entry");
  return entries.length > 1 ? `Entry ${entries.findIndex(item => item.id === step.id) + 1}` : stepNames.entry;
}

const statusNames: Record<PlaybookStatus, string> = {
  running: "Running", waiting: "Needs approval", blocked: "Needs attention", failed: "Failed",
  completed: "Completed", canceled: "Canceled", rejected: "Rejected",
};

export function statusName(status: PlaybookStatus, stepKind?: PlaybookStep["kind"]) {
  return stepKind === "approval" && status === "completed" ? "Approved" : statusNames[status];
}

export function timeLabel(at: number, seconds = false) {
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: seconds ? "2-digit" : undefined });
}

export function arrange(steps: PlaybookStep[]) {
  const paths = checkPlaybookLinks(steps);
  // Align paths sharing an output from the right, placing their common cards just once.
  const widths = new Map<string, number>();
  for (const path of paths) {
    const end = path.at(-1)!.id;
    widths.set(end, Math.max(widths.get(end) ?? 0, path.length));
  }
  const placed = new Map<string, PlaybookStep>();
  paths.forEach((path, row) => {
    const offset = widths.get(path.at(-1)!.id)! - path.length;
    path.forEach((step, column) => {
      if (!placed.has(step.id)) {
        placed.set(step.id, { ...step, x: (offset + column) * columnSpacing, y: row * rowSpacing });
      }
    });
  });
  return steps.map(step => placed.get(step.id)!);
}

export function connect(steps: PlaybookStep[], from: string, to: string | null) {
  if (!steps.some(step => step.id === from)) throw new Error("Choose a source step");
  const updated = steps.map(step => step.id === from ? { ...step, nextId: to } : step);
  checkPlaybookLinks(updated);
  return updated;
}

export function canConnect(steps: PlaybookStep[], from: string, to: string) {
  try { connect(steps, from, to); return true; }
  catch { return false; }
}

export function removeStep(steps: PlaybookStep[], id: string) {
  const removed = steps.find(step => step.id === id);
  return steps.filter(step => step.id !== id).map(step =>
    step.nextId === id ? { ...step, nextId: step.kind === "prompt" ? null : removed?.nextId ?? null } : step);
}

function verticalSpacing(a: PlaybookStep["kind"], b: PlaybookStep["kind"]) {
  return (editorStepHeight(a) + editorStepHeight(b)) / 2;
}

function freePosition(steps: PlaybookStep[], kind: PlaybookStep["kind"], x: number, y: number) {
  while (steps.some(step => Math.abs(step.x - x) < stepWidth + 24 && Math.abs(step.y - y) < verticalSpacing(step.kind, kind) + 16)) {
    y += rowSpacing;
  }
  return { x, y };
}

/** Only an explicit selection inserts into a chain. Loose cards leave all existing links alone. */
export function addStep(steps: PlaybookStep[], kind: PlaybookStep["kind"], selected?: string) {
  if (steps.length >= PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  const id = nanoid();
  const action = initialAction(kind);
  const selection = steps.find(step => step.id === selected);
  // A prompt belongs to the selected task, even halfway through a shared path.
  if (kind === "prompt" && selection) {
    const target = selection.kind === "mate" ? selection : steps.find(step => step.id === selection.nextId);
    if (target?.kind === "mate") {
      const point = freePosition(steps, kind, target.x - columnSpacing, target.y);
      return { steps: [...steps, { ...action, id, nextId: target.id, ...point }], id };
    }
  }
  // Approval and Output follow the task, never its input text.
  const anchor = selection?.kind === "prompt" && (kind === "approval" || kind === "output")
    ? selection.nextId : selected;
  const path = anchor && kind !== "prompt" ? checkPlaybookLinks(steps).find(items => items.some(item => item.id === anchor)) : undefined;
  const source = !acceptsPlaybookInput(kind);
  if (!path || (kind === "output" && path.at(-1)?.kind === "output")) {
    const last = steps.at(-1);
    const left = steps[0]?.x ?? 0;
    const newRow = source || last?.kind === "output" || (last && last.x >= left + 3 * columnSpacing);
    const point = freePosition(steps, kind, last && !newRow ? last.x + columnSpacing : left, last?.y ?? 0);
    return { steps: [...steps, { ...action, id, nextId: null, ...point }], id };
  }
  // Parallel sources can share a successor, but never link to each other.
  const first = path[0];
  if (source && !acceptsPlaybookInput(first.kind)) {
    const point = freePosition(steps, kind, first.x, first.y + rowSpacing);
    return { steps: [...steps, { ...action, id, nextId: first.nextId, ...point }], id };
  }
  let index = path.findIndex(step => step.id === anchor) + 1;
  if (path[index - 1]?.kind === "output") index--;
  if (kind === "output") index = path.length;
  if (source) index = 0;
  const before = path[index - 1];
  const after = path[index];
  const x = before ? before.x + columnSpacing : after.x;
  const y = before ? before.y : after.y;
  const shift = after && (!before || after.x >= before.x || Math.abs(after.y - y) < verticalSpacing(after.kind, kind))
    ? Math.max(0, x + columnSpacing - after.x) : 0;
  // A loose card can already occupy the space needed by the shifted tail.
  // Leave it in place and reserve space for each moved card in path order.
  const tail = shift ? path.slice(index) : [];
  const occupied = steps.filter(step => !tail.includes(step));
  const added = { ...action, id, nextId: after?.id ?? null, ...freePosition(occupied, kind, x, y) };
  occupied.push(added);
  const moved = new Map<string, PlaybookStep>();
  for (const step of tail) {
    const placed = { ...step, ...freePosition(occupied, step.kind, step.x + shift, step.y) };
    occupied.push(placed);
    moved.set(step.id, placed);
  }
  const updated = steps.map(step => {
    if (before?.id === step.id || (after?.kind === "output" && step.nextId === after.id && anchor === after.id)) {
      return { ...step, nextId: id };
    }
    return moved.get(step.id) ?? step;
  });
  updated.push(added);
  checkPlaybookLinks(updated);
  return { steps: updated, id };
}
