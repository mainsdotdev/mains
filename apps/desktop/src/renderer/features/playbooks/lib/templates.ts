import { nanoid } from "@reduxjs/toolkit";
import { link, variablePattern, type PlaybookAction, type PlaybookDraft } from "@mains/contracts/playbooks";
import { columnSpacing, defaultTiming } from "./steps";

export const playbookTitleLimit = 120;

export interface PlaybookTemplate {
  title: string;
  icon: "sun" | "document" | "telescope" | "chat" | "rocket" | "plan";
  description: string;
  actions: PlaybookAction[];
}

function task(instructions: string): PlaybookAction {
  return { kind: "mate", assistantId: null, workspaceId: null, instructions };
}

export function playbookTemplates(): PlaybookTemplate[] {
  const daily = defaultTiming();
  return [
    {
      title: "Morning brief",
      icon: "sun",
      description: "Start the day with five headlines and their sources.",
      actions: [
        { kind: "entry", timing: daily },
        task("Find five important stories from the last 24 hours about technology and design. Give each a one-sentence summary and a source link. Flag anything you cannot verify."),
        { kind: "output", destination: "notification", title: "Morning brief" },
      ],
    },
    {
      title: "Weekly report",
      icon: "document",
      description: "Review the week’s changes before saving a page in Atlas.",
      actions: [
        { kind: "entry", timing: { ...daily, frequency: "weekly", dayOfWeek: 5, hour: 17,
          schedule: { ...daily.schedule, daysOfWeek: [5] } } },
        task("Summarize the past seven days of work in this project. Group changes by theme, cite sources, and call out open questions for next week. Prepare a draft for review."),
        { kind: "approval", question: "Save this weekly report to Atlas?" },
        { kind: "output", destination: "atlas", title: "Weekly report" },
      ],
    },
    {
      title: "Research & review",
      icon: "telescope",
      description: "Have one Mate research a topic and another check the findings.",
      actions: [
        { kind: "prompt", text: "Compare three approaches to onboarding a new teammate." },
        task("Research the topic in the prompt. Compare the options, cite primary sources and identify gaps in the evidence."),
        task("Review the research and references. Correct unsupported claims and write a short recommendation with links."),
        { kind: "output", destination: "atlas", title: "Research notes" },
      ],
    },
    {
      title: "Meeting recap",
      icon: "chat",
      description: "Turn meeting notes into decisions and action items for review.",
      actions: [
        { kind: "prompt", text: "We agreed to launch the beta next Tuesday. Sam will draft the invitation by Friday. We still need someone to review the sign-up page." },
        task("Summarize the meeting notes. Separate decisions, open questions and next steps. Include each action’s owner and deadline when stated, and flag any that are missing."),
        { kind: "approval", question: "Save this meeting recap to Atlas?" },
        { kind: "output", destination: "atlas", title: "Meeting recap" },
      ],
    },
    {
      title: "Release notes",
      icon: "rocket",
      description: "Draft release notes from changes since the last release.",
      actions: [
        { kind: "entry", timing: null },
        task("Review this project’s changes since the latest release. Draft concise release notes grouped into new features, improvements and fixes. Link each item to its source. Flag any gaps in the release history."),
        { kind: "approval", question: "Save these release notes to Atlas?" },
        { kind: "output", destination: "atlas", title: "Release notes" },
      ],
    },
    {
      title: "Daily priorities",
      icon: "plan",
      description: "Get a short list of priorities every weekday morning.",
      actions: [
        { kind: "entry", timing: { ...daily, frequency: "weekdays", hour: 9 } },
        task("Review my open tasks and upcoming deadlines. Pick up to three priorities for today, with a concrete next step for each. Use only tasks you can verify. If none are available, say so."),
        { kind: "output", destination: "notification", title: "Daily priorities" },
      ],
    },
  ];
}

export function newPlaybook(template?: PlaybookTemplate): PlaybookDraft {
  if (!template) return { title: "Untitled playbook", steps: [] };
  const ids = template.actions.map(() => nanoid());
  return { title: template.title, steps: template.actions.map((action, i) => ({
    ...action, id: ids[i], x: i * columnSpacing, y: 0, links: link(ids[i + 1]),
  })) };
}

/** Copy only the draft. Links follow step IDs, even for disconnected or hand-placed cards. */
export function duplicatePlaybook({ title, steps, annotations }: PlaybookDraft): PlaybookDraft {
  const suffix = " (copy)";
  const name = title.slice(0, playbookTitleLimit - suffix.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  const ids = new Map(steps.map(step => [step.id, nanoid()]));
  const remap = (text: string) => text.replace(variablePattern, (token, id) => token.replace(id, ids.get(id) ?? id));
  return {
    title: name + suffix,
    ...(annotations?.length && { annotations: annotations.map(item => ({ ...item, id: nanoid() })) }),
    steps: steps.map(step => ({
      ...step,
      id: ids.get(step.id)!,
      links: step.links.map(edge => ({ ...edge, to: ids.get(edge.to)! })),
      ...(step.kind === "parallel" && { mergeId: ids.get(step.mergeId)! }),
      ...(step.kind === "mate" && { instructions: remap(step.instructions) }),
      ...(step.kind === "prompt" && { text: remap(step.text) }),
    })),
  };
}
