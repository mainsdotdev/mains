import type { Assistant } from "@mains/contracts/assistants";
import { isPlaybookTask, upstream, variablePattern, type PlaybookStep } from "@mains/contracts/playbooks";
import { stepNames } from "./steps";

// Only the presentation uses the Mate name. Saved tokens always identify the card.
export function variableOptions(step: PlaybookStep, steps: PlaybookStep[], mates: Assistant[]) {
  const target = step.kind === "prompt" ? step.links[0]?.to : step.id;
  const available = target ? upstream(steps, target).filter(s => isPlaybookTask(s) || s.kind === "merge" || s.kind === "entry" && s.webhook) : [];
  const names = new Map<string, string>();
  for (const s of available) {
    const name = (s.kind === "mate" ? mates.find(m => m.id === s.assistantId)?.name : null) || stepNames[s.kind];
    let alias = name.replace(/[^\p{Letter}\p{Number}_-]+/gu, "_");
    const base = alias;
    for (let i = 2; [...names.values()].includes(alias); i++) alias = base + "_" + i;
    names.set(s.id, alias);
  }
  return { names, available };
}

export function presentVariables(text: string, names: Map<string, string>) {
  return text.replace(variablePattern, (token, id, part, path) => names.has(id)
    ? `@${names.get(id)}.${part}${path ? "." + path : ""}` : token);
}

export function variableLabel(text: string, step: PlaybookStep, steps: PlaybookStep[], mates: Assistant[]) {
  return text.includes("{{") ? presentVariables(text, variableOptions(step, steps, mates).names) : text;
}
