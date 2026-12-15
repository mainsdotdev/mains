import { checkPlaybookLinks, PLAYBOOK_MAX_STEPS, type PlaybookDraft, type PlaybookIdentity,
  type PlaybookStep, type PlaybookTiming, type PlaybookWebhook, type StartPlaybook } from "@mains/contracts/playbooks";
import { validateRecurrence } from "../pulse";

function fields(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some(key => !keys.includes(key))) throw new Error("Invalid playbook settings");
  return input as Record<string, unknown>;
}

function string(value: unknown, max: number, label: string) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) {
    throw new Error(`${label} must contain at most ${max} characters`);
  }
  return value;
}

export function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error("Invalid playbook identifier");
  return value;
}

function reference(value: unknown): string | null {
  if (value === null) return null;
  const id = string(value, 200, "Selection");
  if (!id.trim() || id !== id.trim()) throw new Error("Invalid selection");
  return id;
}

function integer(value: unknown, max: number, min = 0) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("Invalid number in playbook settings");
  }
  return value;
}

function timing(input: unknown): PlaybookTiming | null {
  if (input === null) return null;
  const { frequency, hour, minute, dayOfWeek, timezone, schedule } = fields(input, ["frequency", "hour", "minute", "dayOfWeek", "timezone", "schedule"]);
  if (frequency !== "hourly" && frequency !== "daily" && frequency !== "weekly" && frequency !== "weekdays" && frequency !== "monthly") {
    throw new Error("Choose a repeat interval");
  }
  if (typeof timezone !== "string" || !timezone || timezone.length > 100) throw new Error("Choose a timezone");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { throw new Error("Choose a valid timezone"); }
  if (frequency !== "weekly" && dayOfWeek !== null) throw new Error("Only weekly schedules need a day");
  if (schedule != null) fields(schedule, ["startDate", "interval", "daysOfWeek"]);
  const result: PlaybookTiming = { frequency, timezone, dayOfWeek: frequency === "weekly" ? integer(dayOfWeek, 6) : null,
    hour: integer(hour, 23), minute: integer(minute, 59),
    ...(schedule !== undefined && { schedule: schedule as PlaybookTiming["schedule"] }) };
  const error = validateRecurrence(result);
  if (error) throw new Error(error);
  return result;
}

function coordinate(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 100_000) throw new Error("Invalid step position");
  return Math.round(value);
}

function step(input: unknown): PlaybookStep {
  const kind = (input as { kind?: unknown } | null)?.kind;
  const read = (...keys: string[]) => fields(input, ["id", "nextId", "kind", "x", "y", ...keys]);
  const base = (value: Record<string, unknown>) => ({
    id: identifier(value.id), nextId: value.nextId === null ? null : identifier(value.nextId),
    x: coordinate(value.x), y: coordinate(value.y),
  });
  switch (kind) {
    case "entry": {
      if ((input as { webhook?: unknown }).webhook === true) return { ...base(read("webhook")), kind, webhook: true };
      const value = read("timing");
      return { ...base(value), kind, timing: timing(value.timing) };
    }
    case "prompt": {
      const value = read("text");
      return { ...base(value), kind, text: string(value.text, 6000, "Prompt") };
    }
    case "mate": {
      const value = read("assistantId", "workspaceId", "instructions");
      return { ...base(value), kind, assistantId: reference(value.assistantId), workspaceId: reference(value.workspaceId),
        instructions: string(value.instructions, 6000, "Instructions") };
    }
    case "approval": {
      const value = read("question");
      return { ...base(value), kind, question: string(value.question, 500, "Approval question") };
    }
    case "output": {
      const value = read("destination", "title");
      if (value.destination !== "atlas" && value.destination !== "notification") throw new Error("Choose an output");
      return { ...base(value), kind, destination: value.destination, title: string(value.title, 120, "Output title") };
    }
    default: throw new Error("Unknown playbook step");
  }
}

export function identity(input: PlaybookIdentity) {
  return { id: identifier(input?.id), revision: integer(input?.revision, Number.MAX_SAFE_INTEGER, 1) };
}

export function webhookTarget(input: PlaybookWebhook): PlaybookWebhook {
  const value = fields(input, ["playbookId", "entryId"]);
  return { playbookId: identifier(value.playbookId), entryId: identifier(value.entryId) };
}

export function readDraft(input: unknown, updating = false): PlaybookDraft {
  const value = fields(input, updating ? ["id", "revision", "title", "steps"] : ["title", "steps"]);
  const title = string(value.title, 120, "Playbook name").trim();
  if (!title) throw new Error("Name your playbook");
  if (!Array.isArray(value.steps) || value.steps.length > PLAYBOOK_MAX_STEPS) {
    throw new Error(`A playbook can have up to ${PLAYBOOK_MAX_STEPS} steps`);
  }
  const steps = Array.from(value.steps, step);
  checkPlaybookLinks(steps);
  return { title, steps };
}

export function readStart(input: StartPlaybook): StartPlaybook {
  const value = fields(input, ["id", "revision", "requestId", "entryId", "test"]);
  const request = { ...identity(input), requestId: identifier(value.requestId) };
  if (value.entryId !== undefined) {
    if (value.test !== undefined) throw new Error("Choose a starting card or a step test");
    return { ...request, entryId: identifier(value.entryId) };
  }
  if (value.test === undefined) return request;
  const test = fields(value.test, ["stepId", "input"]);
  return { ...request, test: { stepId: identifier(test.stepId), input: string(test.input, 12000, "Sample input") } };
}
