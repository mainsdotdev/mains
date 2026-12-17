import { expect, it } from "vitest";
import { automaticSteps, branchSteps, checkPlaybookLinks, checkPlaybookStep, evaluateRule, link, taskInputs, taskPromptText,
  playbookPath, playbookSources, type PlaybookStep } from "@mains/contracts/playbooks";
import { itemBounds } from "./canvas-geometry";
import { addFiles, addStep, arrange, canConnect, columnSpacing, connect, editorStepHeight, removeStep, stepHeight, stepWidth, updateStep } from "./steps";
import { duplicatePlaybook, newPlaybook, playbookTemplates } from "./templates";

it("copies links independently of array order, preserves positions and keeps names within the limit", () => {
  const [prompt, first, second, output] = newPlaybook(playbookTemplates()[2]).steps;
  const source = {
    title: "a".repeat(112) + "🪴 Notes",
    annotations: [{ id: "note", kind: "sticky", x: -80, y: 10, width: 180, height: 160,
      color: "pink", text: "Review @News", size: "small", bold: true, strike: false } as const],
    steps: [output, { ...second, x: -28, y: 31, assistantId: "editor" }, prompt, { ...first, links: link(null) }],
  };
  const copy = duplicatePlaybook(source);
  expect(copy.title).toBe("a".repeat(112) + " (copy)");
  expect(copy.annotations?.[0].id).not.toBe("note");
  expect(copy.annotations).toEqual([{ ...source.annotations[0], id: expect.any(String) }]);
  expect(copy.steps.every(step => !source.steps.some(item => item.id === step.id))).toBe(true);
  const [end, review, input, task] = copy.steps;
  expect(review).toMatchObject({ x: -28, y: 31, assistantId: "editor", links: link(end.id) });
  expect(checkPlaybookLinks(copy.steps)).toEqual([[review, end], [input, task]]);
});

it("connects prompts and files to Run and supports replacing a Parallel branch with a Run", () => {
  const task = addStep([], "run");
  const prompt = addStep(task.steps, "prompt", task.id);
  const steps = addFiles(prompt.steps, [{ kind: "document", fileId: "doc", name: "notes.txt", byteSize: 1 }], task.id);
  expect(steps.slice(1).map(s => s.links)).toEqual([link(task.id), link(task.id)]);
  expect(editorStepHeight("run")).toBe(editorStepHeight("mate"));
  const fork = addStep([], "parallel");
  const branch = fork.steps.find(step => step.kind === "parallel")!;
  const one = removeStep(fork.steps, branch.links[0].to);
  const inserted = addStep(one, "run", branch.id, branch.branches[0]);
  expect(inserted.steps.find(step => step.id === inserted.id)?.links).toEqual(link(branch.mergeId));
  expect(inserted.steps.find(step => step.id === fork.id)?.links).toContainEqual({ port: branch.branches[0], to: inserted.id });
});

it("starts blank without a template", () => {
  expect(newPlaybook()).toEqual({ title: "Untitled playbook", steps: [] });
});

function configureTasks(steps: PlaybookStep[]) {
  return steps.map(step => step.kind === "mate" ? { ...step, assistantId: "analyst" }
    : step.kind === "run" ? { ...step, providerId: "test", model: "model" } : step);
}

it.each(playbookTemplates())("creates an independent, connected $title draft", template => {
  const draft = newPlaybook(template);
  const { steps, annotations = [], groups = [] } = draft;
  const copy = newPlaybook(template);
  const items = [...steps, ...annotations];
  const ids = new Set([...items, ...groups].map(item => item.id));
  expect(ids.size).toBe(items.length + groups.length);
  expect([...copy.steps, ...copy.annotations ?? [], ...copy.groups ?? []].every(item => !ids.has(item.id))).toBe(true);
  for (const group of groups) expect(group.itemIds.every(id => items.some(item => item.id === id))).toBe(true);
  const sources = playbookSources(steps);
  const entries = steps.filter(step => step.kind === "entry");
  if (entries.length) expect(sources).toEqual(entries);
  else expect(sources).toHaveLength(1);
  for (const [i, item] of items.entries()) {
    const a = itemBounds(item);
    for (const other of items.slice(i + 1)) {
      const b = itemBounds(other);
      expect(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top).toBe(true);
    }
  }
  if (steps.every(step => step.links.length < 2)) {
    expect(steps).toEqual(arrange(steps));
    steps.forEach((step, index) => {
      expect(step.y).toBe(0);
      if (index) expect(step.x).toBeGreaterThan(steps[index - 1].x + stepWidth);
    });
  }
  const ready = configureTasks(steps);
  const paths = sources.flatMap(source => playbookPath(ready, source.id));
  const inputs = taskInputs(ready, new Set(paths.map(step => step.id)));
  expect(new Set([...paths, ...inputs])).toEqual(new Set(ready));
  for (const step of steps) {
    if (step.kind === "mate") expect(() => checkPlaybookStep(step, steps)).toThrow("Choose a Mate");
    if (step.kind === "run") expect(() => checkPlaybookStep(step, steps)).toThrow("Choose a provider and model");
  }
});

it("keeps the quote reference and both approval routes when copying a vendor comparison", () => {
  const draft = newPlaybook(playbookTemplates().find(t => t.title === "Vendor comparison")!);
  const [, brief, fork, cost, delivery, requirements, merge, recommendation, approval, page, notify, revise] = duplicatePlaybook(draft).steps;
  expect(fork).toMatchObject({ kind: "parallel", limit: 2, mergeId: merge.id });
  expect(fork.links.map(edge => edge.to)).toEqual([cost.id, delivery.id, requirements.id]);
  expect(merge).toMatchObject({ format: "json", threshold: null, failure: "retry" });
  expect(recommendation).toMatchObject({ instructions: expect.stringContaining(`{{${brief.id}.result}}`) });
  expect(approval.links).toEqual([...link(page.id), ...link(notify.id), ...link(revise.id, "reject")]);
  expect([page, notify, revise]).toMatchObject([{ destination: "atlas" }, { destination: "notification" }, { destination: "notification" }]);
});

it("retains the PR repository prompt when publishing and routes missing input, failures and findings separately", () => {
  const draft = newPlaybook(playbookTemplates().find(t => t.title === "GitHub PR review")!);
  const published = automaticSteps(configureTasks(draft.steps));
  const [, number, review, missing, clean, failed, page, alert] = playbookPath(published);
  if (number.kind !== "condition" || clean.kind !== "condition") throw new Error("Expected PR rules");
  expect(taskPromptText(published, review.id)).toContain("OWNER/REPO");
  const route = (rule: typeof number, input: string) => {
    const exit = rule.exits[evaluateRule(rule, input) ? 0 : 1];
    return rule.links.find(edge => edge.port === exit.id)?.to;
  };
  expect(route(number, '{"data":{"number":126}}')).toBe(review.id);
  expect(route(number, '{"data":{}}')).toBe(missing.id);
  expect(review).toMatchObject({ retries: 2, fallback: true, links: [...link(clean.id), ...link(failed.id, "fallback")] });
  expect(route(clean, "[OK]\nReviewed the diff.")).toBe(page.id);
  expect(route(clean, "[RISK]\nMissing test.")).toBe(alert.id);
  expect(route(clean, "Review incomplete")).toBe(alert.id);
  expect([missing, failed, page, alert]).toMatchObject([
    { destination: "notification" }, { destination: "notification" }, { destination: "atlas" }, { destination: "notification" },
  ]);
});

it("publishes two weekday handoffs with separate Mates and one shared decision", () => {
  const draft = newPlaybook(playbookTemplates().find(t => t.title === "Team handoff")!);
  const published = automaticSteps(configureTasks(draft.steps));
  const [morning, evening] = playbookSources(published);
  expect([morning, evening]).toMatchObject([{ timing: { frequency: "weekdays", hour: 9 } }, { timing: { frequency: "weekdays", hour: 17 } }]);
  const [, plan, ...first] = playbookPath(published, morning.id);
  const [, recap, ...second] = playbookPath(published, evening.id);
  expect(plan.id).not.toBe(recap.id);
  expect(first).toEqual(second);
  const [route, alert, summary, page] = first;
  expect(route).toMatchObject({ mode: "ai", links: [...link(alert.id, "blocked"), ...link(summary.id, "update")],
    exits: [{ id: "blocked" }, { id: "update" }, { id: "quiet", end: true }] });
  expect(alert).toMatchObject({ destination: "notification" });
  expect(summary).toMatchObject({ kind: "run", links: link(page.id) });
  expect(page).toMatchObject({ destination: "atlas" });
});

it("combines three mixed incident reviews and saves only an approved recovery report", () => {
  const draft = newPlaybook(playbookTemplates().find(t => t.title === "Incident review")!);
  const steps = configureTasks(duplicatePlaybook(draft).steps);
  expect(steps).toHaveLength(20);
  expect(automaticSteps(steps)).toEqual([]);
  const path = playbookPath(steps);
  const [entry, brief, fork] = path;
  const targets = (step: PlaybookStep, port = "next") => step.links.filter(edge => edge.port === port)
    .map(edge => path.find(item => item.id === edge.to)!);
  expect(entry).toMatchObject({ kind: "entry", timing: null });
  expect(taskPromptText(steps, brief.id)).toContain("10 of 1,000 attempts failed after rollback");
  if (fork.kind !== "parallel") throw new Error("Expected parallel reviews");
  expect(fork.branches).toHaveLength(3);
  for (const branch of fork.branches) {
    expect(branchSteps(steps, fork, branch).map(step => step.kind).sort()).toEqual(["mate", "run"]);
  }
  const merge = path.find(step => step.id === fork.mergeId)!;
  expect(merge).toMatchObject({ kind: "merge", threshold: null });
  const [report] = targets(merge);
  expect(report).toMatchObject({ instructions: expect.stringContaining(`{{${brief.id}.result}}`) });
  const [rule] = targets(report);
  if (rule.kind !== "condition") throw new Error("Expected a recovery rule");
  const route = (result: string) => targets(rule, rule.exits[evaluateRule(rule, result) ? 0 : 1].id)[0];
  const approval = route("[RECOVERED] 1%");
  expect(approval.kind).toBe("approval");
  expect(targets(approval)).toMatchObject([{ destination: "atlas" }, { destination: "notification" }]);
  const [revise] = targets(approval, "reject");
  expect(targets(revise)).toMatchObject([{ destination: "notification", title: "Incident report needs revision" }]);
  const followup = route("[OPEN] 4%");
  expect(targets(followup)).toMatchObject([{ destination: "notification", title: "Checkout recovery needs attention" }]);
});

it("keeps the Side B sketches with their cards and reserves Atlas for approved proofs", () => {
  const draft = newPlaybook(playbookTemplates().find(t => t.title === "Side B poster")!);
  const copy = duplicatePlaybook(draft);
  const [event, brief, fork, words, layout, proof, approval, page, revise] = copy.steps;
  const design = copy.groups!.find(group => group.itemIds.includes(fork.id))!;
  const notes = copy.annotations!.filter(item => design.itemIds.includes(item.id));
  expect(design.itemIds).toEqual(expect.arrayContaining([words.id, layout.id, proof.id]));
  expect(notes.map(item => item.kind).sort()).toEqual(["drawing", "sticky", "sticky"]);
  expect(copy.annotations).toEqual(draft.annotations!.map(item => ({ ...item, id: expect.any(String) })));
  const originalIds = new Set(draft.annotations!.map(item => item.id));
  expect(copy.annotations!.every(item => !originalIds.has(item.id))).toBe(true);
  expect(event.links).toEqual(link(brief.id));
  expect(proof.links).toEqual(link(approval.id));
  expect(approval.links).toEqual([...link(page.id), ...link(revise.id, "reject")]);
  expect([page, revise]).toMatchObject([{ destination: "atlas" }, { destination: "notification" }]);
});

it("uses a local rule to deliver only webhook events with an error", () => {
  const template = playbookTemplates().find(t => t.title === "Webhook alerts")!;
  const [entry, rule, output] = playbookPath(newPlaybook(template).steps);
  expect(entry).toMatchObject({ kind: "entry", webhook: true });
  if (rule.kind !== "condition") throw new Error("Expected a Condition");
  expect(rule.mode).toBe("rule");
  expect(evaluateRule(rule, JSON.stringify({ eventId: "1", event: "build", data: { error: "Build failed" } }))).toBe(true);
  expect(evaluateRule(rule, JSON.stringify({ eventId: "2", event: "build" }))).toBe(false);
  expect(rule.links).toEqual(link(output.id, rule.exits[0].id));
  expect(rule.exits[1].end).toBe(true);
  expect(output).toMatchObject({ kind: "output", destination: "notification" });
});

it("inserts after the selection, prepends an Entry and repairs links on removal", () => {
  const task: PlaybookStep = { kind: "mate", instructions: "Release notes", assistantId: "editor", workspaceId: null,
    id: "task", links: link(null), x: 40, y: 60 };
  const output = addStep([task], "output", task.id);
  const review = addStep(output.steps, "approval", task.id);
  review.steps = review.steps.map(item => item.kind === "approval" ? { ...item, question: "Publish?" } : item);
  const full = addStep(review.steps, "entry", review.id);
  expect(playbookPath(full.steps).map(item => item.kind)).toEqual(["entry", "mate", "approval", "output"]);
  const placed = playbookPath(review.steps);
  expect(placed.map(item => item.x)).toEqual([40, 40 + columnSpacing, 40 + 2 * columnSpacing]);
  expect(arrange(full.steps).map(step => step.id)).toEqual(full.steps.map(step => step.id));
  expect(placed.every(item => item.y === 60)).toBe(true);
  expect(playbookPath(full.steps).map(item => item.x)).toEqual([0, 1, 2, 3].map(i => 40 + i * columnSpacing));
  expect(playbookPath(removeStep(full.steps, review.id)).map(item => item.kind)).toEqual(["entry", "mate", "output"]);
  const extra = addStep(full.steps, "output");
  expect(extra.steps.slice(0, -1)).toEqual(full.steps);
  expect(extra.steps.at(-1)).toMatchObject({ kind: "output", links: link(null) });
});

it("leaves unselected cards blank and detached until connected by hand", () => {
  const entry = addStep([], "entry");
  const prompt = addStep(entry.steps, "prompt");
  const mate = addStep(prompt.steps, "mate", "stale-id");
  const approval = addStep(mate.steps, "approval");
  const output = addStep(approval.steps, "output");
  expect(output.steps.every(step => step.links.length === 0)).toBe(true);
  expect(output.steps).toMatchObject([
    { timing: null }, { text: "" }, { instructions: "", assistantId: null, workspaceId: null }, { question: "" }, { title: "" },
  ]);
  const linked = connect(output.steps, entry.id, approval.id);
  const inserted = addStep(linked, "mate", entry.id);
  expect(checkPlaybookLinks(inserted.steps)[0].map(item => item.id)).toEqual([entry.id, inserted.id, approval.id]);
  expect(inserted.steps.find(item => item.id === mate.id)).toEqual(mate.steps.at(-1));
  for (const cards of [output.steps, inserted.steps]) {
    for (const step of cards) {
      expect(cards.filter(item => Math.abs(item.x - step.x) < stepWidth && Math.abs(item.y - step.y) < stepHeight)).toEqual([step]);
    }
  }
});

it("leaves room for the taller Mate editor when adding cards below another row", () => {
  const [entry] = addStep([], "entry").steps;
  const above = { ...addStep([], "approval").steps[0], x: columnSpacing, y: -stepHeight - 16 };
  const cards = [above, entry];
  expect(addStep(cards, "approval").steps.at(-1)?.y).toBe(entry.y);
  const mate = addStep(cards, "mate").steps.at(-1)!;
  expect(mate.y - above.y).toBeGreaterThanOrEqual((stepHeight + editorStepHeight("mate")) / 2 + 16);
});

it("keeps Prompt output-only when connecting and inserting cards", () => {
  const entry = addStep([], "entry");
  const prompt = addStep(entry.steps, "prompt", entry.id);
  expect(prompt.steps.every(step => step.links.length === 0)).toBe(true);
  const task = addStep(prompt.steps, "mate", prompt.id);
  expect(task.steps.find(step => step.id === prompt.id)?.links[0]?.to).toBe(task.id);
  const review = addStep(task.steps, "approval");
  const other = addStep(review.steps, "prompt", task.id);
  expect(other.steps.at(-1)).toMatchObject({ kind: "prompt", links: link(task.id) });
  for (const step of other.steps) {
    expect(canConnect(other.steps, step.id, prompt.id)).toBe(false);
    expect(() => connect(other.steps, step.id, prompt.id)).toThrow("Prompt");
  }
  expect(canConnect(other.steps, prompt.id, review.id)).toBe(false);
  const alternate = addStep(other.steps, "entry", prompt.id);
  expect(alternate.steps.at(-1)).toMatchObject({ kind: "entry", links: link(task.id) });
  expect(checkPlaybookLinks(alternate.steps).every(path => path.slice(1).every(step => step.kind !== "prompt"))).toBe(true);
  const standalone = addStep([], "mate");
  const prepended = addStep(standalone.steps, "prompt", standalone.id);
  expect(checkPlaybookLinks(prepended.steps)[0].map(step => step.id)).toEqual([prepended.id, standalone.id]);
});

it("keeps prompts with the selected Mate in draft order, even after rearranging and copying", () => {
  const steps = newPlaybook(playbookTemplates()[2]).steps;
  const [prompt, first, second, output] = steps;
  const extra = addStep(steps, "prompt", second.id);
  const more = addStep(extra.steps, "prompt", extra.id);
  const ready = more.steps.map(step => step.kind === "mate" ? { ...step, assistantId: "same" }
    : step.id === extra.id ? { ...step, text: "First", y: 750 }
    : step.id === more.id ? { ...step, text: "Second", y: -300 } : step);
  expect(ready.slice(4).map(step => step.links[0]?.to)).toEqual([second.id, second.id]);
  expect(playbookSources(ready).map(step => step.id)).toEqual([first.id]);
  expect(playbookPath(ready).map(step => step.id)).toEqual([first.id, second.id, output.id]);
  expect(() => playbookPath(ready, prompt.id)).toThrow("at the start of the flow");
  expect(() => playbookPath(ready, second.id)).toThrow("at the start of the flow");
  expect(taskPromptText(ready, second.id)).toEqual("First\n\nSecond");
  const copy = duplicatePlaybook({ title: "Copy", steps: arrange(ready) });
  const [, copiedSecond] = playbookPath(copy.steps);
  expect(taskPromptText(copy.steps, copiedSecond.id)).toEqual("First\n\nSecond");
  const removed = removeStep(ready, second.id);
  expect(removed.find(step => step.id === first.id)?.links[0]?.to).toBe(output.id);
  expect(removed.slice(-2).every(step => step.links.length === 0)).toBe(true);
  expect(playbookPath(removed).map(step => step.id)).toEqual([first.id, output.id]);
});

it("never routes prompts to non-Mate targets through insertion or deletion", () => {
  const steps = newPlaybook(playbookTemplates()[3]).steps;
  const [prompt, mate, approval, output] = steps;
  expect(addStep(steps, "prompt", approval.id).steps.at(-1)?.links[0]?.to).toBeUndefined();
  expect(addStep(steps, "prompt", output.id).steps.at(-1)?.links[0]?.to).toBeUndefined();
  const inserted = addStep(steps, "approval", prompt.id);
  expect(inserted.steps[0].links[0]?.to).toBe(mate.id);
  expect(inserted.steps[1].links[0]?.to).toBe(inserted.id);
  expect(removeStep(steps, mate.id)[0].links[0]?.to).toBeUndefined();
  expect(playbookSources(removeStep(steps, mate.id))).toEqual([]);
});

it("shares a path between Entries, keeping each card once when arranged or duplicated", () => {
  const original = newPlaybook(playbookTemplates()[0]).steps;
  const [entry, task, output] = original;
  const loose = addStep(original, "entry");
  expect(loose.steps.slice(0, -1)).toEqual(original);
  expect(loose.steps.at(-1)).toMatchObject({ links: link(null) });
  const shared = addStep(original, "entry", entry.id);
  expect(shared.steps.at(-1)).toMatchObject({ timing: null, links: link(task.id) });
  const insert = addStep(shared.steps, "mate", shared.id);
  for (const path of checkPlaybookLinks(insert.steps)) {
    expect(path.every((step, i) => !i || step.x >= path[i - 1].x + stepWidth)).toBe(true);
  }
  const arranged = arrange(insert.steps);
  expect(arranged).toHaveLength(5);
  expect(arrange(arranged)).toEqual(arranged);
  const paths = checkPlaybookLinks(arranged);
  expect(paths.map(path => path.map(step => step.id))).toEqual([
    [entry.id, task.id, output.id], [shared.id, insert.id, task.id, output.id],
  ]);
  for (const path of paths) {
    expect(path.every((step, i) => !i || step.x >= path[i - 1].x + stepWidth)).toBe(true);
  }
  const copy = duplicatePlaybook({ title: "Two entries", steps: arranged });
  const [a, b] = checkPlaybookLinks(copy.steps);
  expect(a.slice(-2)).toEqual(b.slice(-2));
  expect(removeStep(shared.steps, task.id).filter(item => item.links[0]?.to === output.id)).toHaveLength(2);
});

it("reconnects split paths without allowing output continuations, self-links or cycles", () => {
  const { steps } = newPlaybook(playbookTemplates()[2]);
  const [prompt, first, second, output] = steps;
  const split = connect(steps, first.id, null);
  expect(checkPlaybookLinks(split)).toHaveLength(2);
  expect(canConnect(split, first.id, second.id)).toBe(true);
  expect(canConnect(split, first.id, prompt.id)).toBe(false);
  expect(canConnect(split, first.id, output.id)).toBe(true);
  expect(canConnect(steps, second.id, first.id)).toBe(false);
  expect(canConnect(split, output.id, second.id)).toBe(false);
  expect(canConnect(split, first.id, first.id)).toBe(false);
  expect(canConnect(split, "unknown", second.id)).toBe(false);
  const rows = arrange(split);
  expect(rows[2].x).toBe(rows[0].x);
  expect(rows[2].y).toBeGreaterThan(rows[0].y + stepHeight);
  expect(rows[3].x).toBeGreaterThan(rows[2].x + stepWidth);
  expect(rows[3].y).toBe(rows[2].y);
  const restored: PlaybookStep[] = arrange(connect(rows, first.id, second.id));
  expect(restored).toEqual(steps);
});

it("preserves vertical card positions on copy until the user arranges them", () => {
  const { steps } = newPlaybook(playbookTemplates()[2]);
  const vertical = steps.map((step, index) => ({ ...step, x: 0, y: 156 * index }));
  const copy = duplicatePlaybook({ title: "Research", steps: vertical });
  const positions = (items: PlaybookStep[]) => items.map(({ x, y }) => [x, y]);
  expect(positions(copy.steps)).toEqual(positions(vertical));
  expect(positions(arrange(copy.steps))).toEqual(positions(steps));
});

it("uses an existing gap without shifting hand-placed cards or the next row", () => {
  const [first, next, other, end] = newPlaybook(playbookTemplates()[1]).steps;
  const spaced = { ...next, x: 2 * columnSpacing + 28, y: 20, links: link(null) };
  const separate = { ...other, x: columnSpacing, y: 320 };
  const result = addStep([first, spaced, separate, { ...end, y: 320 }], "approval", first.id);
  const [row, second] = checkPlaybookLinks(result.steps);
  expect(row[1]).toMatchObject({ id: result.id, x: columnSpacing, y: first.y });
  expect(row[2]).toEqual(spaced);
  expect(second[0]).toEqual(separate);
});

it("inserts a paired Parallel group without losing a shared tail and remaps variables on copy", () => {
  const original = newPlaybook(playbookTemplates()[0]);
  const [entry, editor] = original.steps;
  const {steps, id} = addStep(original.steps, "parallel", entry.id);
  const fork = steps.find(s => s.id === id)!;
  if (fork.kind !== "parallel") throw new Error("Missing Parallel");
  const merge = steps.find(s => s.id === fork.mergeId)!;
  expect(fork.links.map(e => e.port)).toEqual(fork.branches);
  expect(merge.links).toEqual(link(editor.id));
  expect(merge).toMatchObject({ threshold: null, format: "sections", failure: "stop" });
  const ready = steps.map(s => s.kind === "mate" ? { ...s, assistantId: s.id, instructions: s.id === editor.id
    ? `Compare {{${fork.links[1].to}.result}} to {{${merge.id}.sources}}` : "Report" } : s);
  expect(playbookPath(ready)).toHaveLength(7);
  expect(playbookSources(ready).map(step => step.id)).toEqual([entry.id]);
  expect(() => playbookPath(ready, fork.id)).toThrow("at the start of the flow");
  const manual = ready.filter(step => step.id !== entry.id);
  expect(playbookSources(manual)).toEqual([fork]);
  expect(playbookPath(manual, fork.id)).toEqual(playbookPath(ready).slice(1));
  const copied = duplicatePlaybook({ title: "Review", steps: arrange(ready) }).steps;
  const group = copied.find(s => s.kind === "parallel")!;
  if (group.kind !== "parallel") throw new Error("Missing group");
  expect(copied[1]).toMatchObject({instructions: `Compare {{${group.links[1].to}.result}} to {{${group.mergeId}.sources}}`});
  expect(playbookPath(copied)).toHaveLength(7);
  expect(removeStep(copied, group.mergeId).some(s => s.kind === "merge" || s.kind === "parallel")).toBe(false);
});

it("keeps exit targets separate and can remove just one delivery", () => {
  const {steps} = newPlaybook(playbookTemplates()[1]);
  const approval = steps[2];
  const second = addStep(steps, "output", approval.id, "next");
  const other = addStep(second.steps, "output", approval.id, "reject");
  expect(other.steps[2].links).toEqual([...link(steps[3].id), ...link(second.id), ...link(other.id, "reject")]);
  const disconnected = connect(other.steps, approval.id, null, "next", steps[3].id);
  expect(disconnected[2].links).toEqual([...link(second.id), ...link(other.id, "reject")]);
  expect(connect(disconnected, approval.id, null, "reject")[2].links).toEqual(link(second.id));
});

it("requires a choice for every rule exit and disallows cross-branch joins before Merge", () => {
  const original = newPlaybook(playbookTemplates()[0]);
  const {steps} = addStep(original.steps, "condition", original.steps[1].id);
  const cards = steps.map(s => s.kind === "mate" ? { ...s, assistantId: "editor" } : s);
  expect(() => playbookPath(cards)).toThrow("each Condition exit");
  const both = connect(cards, cards.at(-1)!.id, cards[2].id, "no");
  expect(playbookPath(both)).toHaveLength(4);
  const group = addStep([], "parallel");
  const [fork, a, b] = group.steps;
  const flow = addStep(group.steps, "entry");
  const invalid = connect(connect(flow.steps, flow.id, fork.id), a.id, b.id);
  expect(() => playbookPath(invalid)).toThrow("separate Mate or Run");
});

it("connects an added parallel lane and releases the Merge when that port is removed", () => {
  const group = addStep([], "parallel");
  const [fork] = group.steps;
  if (fork.kind !== "parallel") throw new Error("Missing group");
  const extra = updateStep(group.steps, { ...fork, branches: [...fork.branches, "third"] });
  const lane = addStep(extra, "mate", fork.id, "third");
  expect(lane.steps.find(s => s.id === lane.id)?.links).toEqual(link(fork.mergeId));
  const configured = lane.steps.map(s => s.kind === "merge" ? { ...s, threshold: 3 } : s);
  const removed = updateStep(configured, { ...fork, limit: "all" });
  expect(removed[0]).toMatchObject({ limit: 2 });
  expect(removed.find(s => s.id === lane.id)?.links).toEqual([]);
  expect(removed.find(s => s.id === fork.mergeId)).toMatchObject({ threshold: 2 });
  expect(removed.flatMap(s => s.links).filter(e => e.to === fork.mergeId)).toHaveLength(2);
});

it("places a condition before selected deliveries without losing the rest of the exit", () => {
  const {steps} = newPlaybook(playbookTemplates()[0]);
  const output = steps[2];
  const single = addStep(steps, "condition", output.id);
  expect(single.steps.at(-1)?.links).toEqual(link(output.id, "yes"));
  const pair = addStep(steps, "output", output.id);
  const gate = addStep(pair.steps, "condition", output.id);
  expect(gate.steps[1].links).toEqual(link(gate.id));
  expect(gate.steps.at(-1)?.links).toEqual([...link(output.id, "yes"), ...link(pair.id, "yes")]);
});


it("shares a file without inserting it into the route or forwarding it on Mate removal", () => {
  const { steps } = newPlaybook(playbookTemplates()[2]);
  const [prompt, first, second, output] = steps;
  const file = { kind: "image", name: "photo.jpg", byteSize: 1852, fileId: "stored" } as const;
  const attached = addFiles(steps, [file], first.id);
  const card = attached.at(-1)!;
  expect(card.links).toEqual(link(first.id));
  expect(playbookSources(attached)).toEqual([first]);
  const entry = addStep(removeStep(attached, prompt.id), "entry", first.id);
  expect(entry.steps.at(-1)!.links).toEqual(link(first.id));
  expect(entry.steps.find(s => s.id === card.id)!.links).toEqual(link(first.id));
  expect(() => addFiles(attached, [{ ...file, byteSize: 20 * 1024 * 1024 }], first.id)).toThrow("20 MB");
  for (const target of [prompt, output, card]) expect(canConnect(attached, card.id, target.id)).toBe(false);
  expect(canConnect(attached, first.id, card.id)).toBe(false);
  const shared = connect(attached, card.id, second.id);
  expect(shared.at(-1)!.links).toEqual([...link(first.id), ...link(second.id)]);
  expect(canConnect(shared, card.id, first.id)).toBe(false);
  expect(connect(shared, card.id, null, "next", first.id).at(-1)!.links).toEqual(link(second.id));
  expect(removeStep(attached, first.id).at(-1)!.links).toEqual([]);
  expect(removeStep(shared, card.id)).toEqual(steps);
  const extra = addStep(shared, "mate", card.id);
  expect(extra.steps.find(s => s.id === card.id)?.links).toHaveLength(3);
  expect(extra.steps.at(-1)?.links).toEqual([]);
  const copy = duplicatePlaybook({ title: "Shared", steps: shared });
  expect(copy.steps.at(-1)).toMatchObject({ ...file, links: [...link(copy.steps[1].id), ...link(copy.steps[2].id)] });
});
