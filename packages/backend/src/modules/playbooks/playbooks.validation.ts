import { checkPlaybookLinks, ruleOperators, PLAYBOOK_FILE_LIMIT, PLAYBOOK_MAX_STEPS, type PlaybookDraft, type PlaybookIdentity,
  PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_ANNOTATION_LENGTH, playbookAnnotationBounds, playbookAnnotationColors, playbookAnnotationSizes, type PlaybookAnnotation,
  PLAYBOOK_MAX_STROKE_POINTS, playbookStrokeSizes, type PlaybookDrawing,
  PLAYBOOK_GROUP_NAME_LENGTH, playbookGroupColors, retainPlaybookGroups, type PlaybookGroup,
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

function option<T extends string>(value: unknown, options: readonly T[]) {
  const match = options.find(item => item === value);
  if (!match) throw new Error("Invalid playbook option");
  return match;
}
function list<T>(value: unknown, read: (item: unknown) => T, min = 0): T[] {
  if (!Array.isArray(value) || value.length < min || value.length > PLAYBOOK_MAX_STEPS) throw new Error("Invalid connection count");
  return value.map(read);
}
function unique(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new Error("Each exit needs its own ID");
  return ids;
}
function flag(value: unknown) {
  if (typeof value !== "boolean") throw new Error("Invalid playbook flag");
  return value;
}
function step(input: unknown): PlaybookStep {
  const kind = (input as { kind?: unknown } | null)?.kind;
  const read = (...keys: string[]) => fields(input, ["id", "links", "kind", "x", "y", ...keys]);
  const base = (value: Record<string, unknown>) => ({
    id: identifier(value.id), links: list(value.links, item => {
      const edge = fields(item, ["port", "to"]);
      return { port: identifier(edge.port), to: identifier(edge.to) };
    }),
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
    case "image":
    case "document": {
      const value = read("fileId", "name", "byteSize");
      return { ...base(value), kind, fileId: identifier(value.fileId), name: string(value.name, 255, "File name"),
        byteSize: integer(value.byteSize, PLAYBOOK_FILE_LIMIT, 1) };
    }
    case "run":
    case "mate": {
      const value = read("workspaceId", "instructions", "retries", "fallback",
        ...(kind === "mate" ? ["assistantId"] : ["providerId", "model", "effortLevel"]));
      const settings = kind === "mate" ? { kind, assistantId: reference(value.assistantId) } as const :
        { kind, providerId: reference(value.providerId), model: reference(value.model), effortLevel: reference(value.effortLevel ?? null) } as const;
      return { ...base(value), ...settings, workspaceId: reference(value.workspaceId),
        instructions: string(value.instructions, 6000, "Instructions"),
        ...(value.retries !== undefined && { retries: integer(value.retries, 2) }),
        ...(value.fallback !== undefined && { fallback: flag(value.fallback) }) };
    }
    case "condition": {
      const v = read("mode", "field", "operator", "value", "criteria", "exits");
      const mode = option(v.mode, ["rule", "ai"]);
      const exits = list(v.exits, item => {
        const exit = fields(item, ["id", "label", "end"]);
        return { id: identifier(exit.id), label: string(exit.label, 64, "Exit name"),
          ...(exit.end !== undefined && { end: flag(exit.end) }) };
      }, 2);
      unique(exits.map(exit => exit.id));
      if (mode === "rule" && exits.length !== 2) throw new Error("A rule needs two exits");
      return { ...base(v), kind, mode, exits, field: string(v.field, 200, "Field"),
        operator: option(v.operator, ruleOperators), value: string(v.value, 1000, "Value"), criteria: string(v.criteria, 6000, "Criteria") };
    }
    case "parallel": {
      const v = read("mergeId", "branches", "limit");
      return { ...base(v), kind, mergeId: identifier(v.mergeId), branches: unique(list(v.branches, identifier, 2)),
        limit: v.limit === "all" ? "all" : integer(v.limit, PLAYBOOK_MAX_STEPS, 2) };
    }
    case "merge": {
      const v = read("threshold", "format", "failure");
      return { ...base(v), kind, threshold: v.threshold === null ? null : integer(v.threshold, PLAYBOOK_MAX_STEPS, 1),
        format: option(v.format, ["sections", "text", "json"]), failure: option(v.failure, ["stop", "continue", "retry"]) };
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

const annotationFields = ["id", "kind", "x", "y", "width", "height", "color", "size"];

function drawing(input: unknown): PlaybookDrawing {
  const value = fields(input, [...annotationFields, "brush", "points"]);
  const width = integer(value.width, 100_000, 1);
  const height = integer(value.height, 100_000, 1);
  if (!Array.isArray(value.points) || !value.points.length || value.points.length > PLAYBOOK_MAX_STROKE_POINTS) {
    throw new Error("Invalid drawing length");
  }
  const points = Array.from(value.points, (point): PlaybookDrawing["points"][number] => {
    if (!Array.isArray(point) || (point.length !== 2 && point.length !== 3)) throw new Error("Invalid drawing point");
    const [x, y, pressure] = point;
    if (!Number.isFinite(x) || x < 0 || x > width || !Number.isFinite(y) || y < 0 || y > height) {
      throw new Error("Drawing point outside its bounds");
    }
    if (point.length === 2) return [x, y];
    if (!Number.isFinite(pressure) || pressure < 0 || pressure > 1) throw new Error("Invalid pen pressure");
    return [x, y, pressure];
  });
  return {
    id: identifier(value.id), kind: "drawing", x: coordinate(value.x), y: coordinate(value.y), width, height, points,
    brush: option(value.brush, ["pen", "highlighter"] as const),
    color: option(value.color, playbookAnnotationColors), size: option(value.size, playbookStrokeSizes),
  };
}

function annotation(input: unknown): PlaybookAnnotation {
  if (input && typeof input === "object" && "kind" in input && input.kind === "drawing") return drawing(input);
  const value = fields(input, [...annotationFields, "text", "bold", "strike"]);
  const kind = option(value.kind, ["text", "sticky"] as const);
  const { minWidth, minHeight } = playbookAnnotationBounds[kind];
  return {
    id: identifier(value.id), kind, x: coordinate(value.x), y: coordinate(value.y),
    width: integer(value.width, playbookAnnotationBounds.maxWidth, minWidth),
    height: integer(value.height, playbookAnnotationBounds.maxHeight, minHeight),
    text: string(value.text, PLAYBOOK_ANNOTATION_LENGTH, "Annotation"),
    color: option(value.color, playbookAnnotationColors), size: option(value.size, playbookAnnotationSizes),
    bold: flag(value.bold), strike: flag(value.strike),
  };
}

function readGroups(input: unknown, ids: Set<string>): PlaybookGroup[] {
  if (!Array.isArray(input) || input.length * 2 > ids.size) throw new Error("Invalid playbook groups");
  const used = new Set<string>();
  return Array.from(input, item => {
    const value = fields(item, ["id", "name", "itemIds", "color"]);
    const id = identifier(value.id);
    if (ids.has(id) || used.has(id)) throw new Error("Each group needs its own ID");
    used.add(id);
    const name = string(value.name, PLAYBOOK_GROUP_NAME_LENGTH, "Group name").trim();
    if (!name) throw new Error("Name your group");
    if (!Array.isArray(value.itemIds) || value.itemIds.length < 2 || value.itemIds.length > ids.size) {
      throw new Error("A group needs at least two canvas items");
    }
    const itemIds = Array.from(value.itemIds, identifier);
    for (const member of itemIds) {
      if (!ids.has(member) || used.has(member)) throw new Error("Each group member must be a unique canvas item");
      used.add(member);
    }
    return { id, name, itemIds, ...(value.color !== undefined && { color: option(value.color, playbookGroupColors) }) };
  });
}

export function readDraft(input: unknown, previous?: PlaybookDraft): PlaybookDraft {
  const keys = ["title", "steps", "annotations", "groups", "lockedIds"];
  const value = fields(input, previous ? ["id", "revision", ...keys] : keys);
  const title = string(value.title, 120, "Playbook name").trim();
  if (!title) throw new Error("Name your playbook");
  if (!Array.isArray(value.steps) || value.steps.length > PLAYBOOK_MAX_STEPS) {
    throw new Error(`A playbook can have up to ${PLAYBOOK_MAX_STEPS} steps`);
  }
  const steps = Array.from(value.steps, step);
  checkPlaybookLinks(steps);
  // An older client may update a draft without sending its annotations.
  const items = value.annotations === undefined ? previous?.annotations ?? [] : value.annotations;
  if (!Array.isArray(items) || items.length > PLAYBOOK_MAX_ANNOTATIONS) {
    throw new Error(`A playbook can have up to ${PLAYBOOK_MAX_ANNOTATIONS} annotations`);
  }
  const annotations = Array.from(items, annotation);
  const ids = new Set(steps.map(step => step.id));
  for (const item of annotations) {
    if (ids.has(item.id)) throw new Error("Each annotation needs its own ID");
    ids.add(item.id);
  }
  const groups = value.groups === undefined
    ? retainPlaybookGroups(previous?.groups ?? [], ids)
    : readGroups(value.groups, ids);
  const locks = value.lockedIds === undefined ? previous?.lockedIds?.filter(id => ids.has(id)) ?? [] : value.lockedIds;
  if (!Array.isArray(locks) || locks.length > ids.size) throw new Error("Invalid canvas locks");
  const locked = new Set(Array.from(locks, identifier));
  if (locked.size !== locks.length || [...locked].some(id => !ids.has(id))) throw new Error("Invalid canvas locks");
  // An older client may have grouped a locked item with unlocked items.
  for (const group of groups) {
    if (group.itemIds.some(id => locked.has(id))) group.itemIds.forEach(id => locked.add(id));
  }
  return { title, steps, annotations, groups, lockedIds: [...locked] };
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
