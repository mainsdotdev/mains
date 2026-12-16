import { link, type PlaybookAction, type PlaybookDraft, type PlaybookLink, type PlaybookNote, type PlaybookStep } from "@mains/contracts/playbooks";
import { duplicateCanvasItems } from "./canvas-copy";
import { columnSpacing, defaultTiming, rowSpacing, stepHeight, stepWidth } from "./steps";

export const playbookTitleLimit = 120;

export interface PlaybookTemplate extends PlaybookDraft {
  icon: "sun" | "document" | "telescope" | "chat" | "rocket" | "plan" | "file" | "parallel" | "condition" | "webhook";
  description: string;
  pickFiles?: boolean;
}

function mate(instructions: string, retries?: number): PlaybookAction {
  return { kind: "mate", assistantId: null, workspaceId: null, instructions, ...(retries && { retries }) };
}

function run(instructions: string): PlaybookAction {
  return { kind: "run", providerId: null, model: null, effortLevel: null, workspaceId: null, instructions };
}

function output(destination: "notification" | "atlas", title: string): PlaybookAction {
  return { kind: "output", destination, title };
}

// Local IDs make branches readable. Instantiation remaps them together with links and groups.
function card(id: string, column: number, row: number, action: PlaybookAction, links: PlaybookLink[] = []): PlaybookStep {
  return { ...action, id, x: column * columnSpacing, y: row * rowSpacing, links };
}

function sequence(...actions: PlaybookAction[]) {
  return actions.map((action, i) => card(String(i), i, 0, action, i + 1 < actions.length ? link(String(i + 1)) : []));
}

function hint(column: number, text: string): PlaybookNote {
  return { id: "setup", kind: "sticky", color: "yellow", x: column * columnSpacing, y: -rowSpacing,
    width: stepWidth, height: stepHeight, text, size: "small", bold: false, strike: false };
}

export function playbookTemplates(): PlaybookTemplate[] {
  const daily = defaultTiming();
  return [
    {
      title: "Morning brief",
      icon: "sun",
      description: "Get up to five headlines with sources every morning.",
      steps: sequence(
        { kind: "entry", timing: daily },
        mate("Find up to five technology and design stories published in the past 24 hours. For each, give a headline, why it matters and a dated link to the original source. Skip duplicates and unverified stories. If nothing qualifies, say so.", 1),
        output("notification", "Morning brief"),
      ),
    },
    {
      title: "Weekly report",
      icon: "document",
      description: "Review project changes on Friday and save the report to Atlas.",
      steps: sequence(
        { kind: "entry", timing: { ...daily, frequency: "weekly", dayOfWeek: 5, hour: 17,
          schedule: { ...daily.schedule, daysOfWeek: [5] } } },
        mate("Review the past seven days in the selected project. Group completed work, blockers and next steps under separate headings. Link each update to a pull request, commit or task. Flag missing access and leave out unverified progress.", 1),
        { kind: "approval", question: "Save this weekly report to Atlas?" },
        output("atlas", "Weekly report"),
      ),
    },
    {
      title: "Research & review",
      icon: "telescope",
      description: "Have a second Mate check the evidence and recommend an option.",
      steps: sequence(
        { kind: "prompt", text: "Compare three approaches to onboarding a new teammate. We have a remote team and one week to get started." },
        mate("Research the question in the prompt. Compare the options by time, cost and trade-offs. Include primary sources and identify gaps in the evidence."),
        mate("Check the claims against the linked sources. Remove unsupported claims, explain which option you recommend and give one practical next step. Include the sources you verified."),
        output("atlas", "Research notes"),
      ),
    },
    {
      title: "Meeting recap",
      icon: "chat",
      description: "Turn notes into decisions, owners and deadlines for approval.",
      steps: sequence(
        { kind: "prompt", text: "We agreed to launch the beta next Tuesday. Sam will draft the invitation by Friday. We still need someone to review the sign-up page." },
        run("Summarize the meeting notes under Decisions, Action items and Open questions. Give each action an owner and deadline. Mark missing details as unassigned or unscheduled. Preserve dates as written."),
        { kind: "approval", question: "Save this meeting recap to Atlas?" },
        output("atlas", "Meeting recap"),
      ),
    },
    {
      title: "Release notes",
      icon: "rocket",
      description: "Approve release notes, save a page and get a notification.",
      steps: [
        card("entry", 0, 0, { kind: "entry", timing: null }, link("draft")),
        card("draft", 1, 0, run("Read the selected repository’s history since the latest release tag. Group user-facing changes into features, improvements and fixes. Cite the commit or pull request for each item. If the repository or release tag is missing, explain what you need. Leave files unchanged."), link("approve")),
        card("approve", 2, 0, { kind: "approval", question: "Save these notes to Atlas and notify me?" },
          [...link("page"), ...link("notify")]),
        card("page", 3, -0.5, output("atlas", "Release notes")),
        card("notify", 3, 0.5, output("notification", "Release notes ready")),
      ],
      annotations: [hint(1, "Expand Run and choose your repository under Work in. Then select a provider and model.")],
    },
    {
      title: "Daily priorities",
      icon: "plan",
      description: "Pick three tasks and a first step for each weekday morning.",
      steps: sequence(
        { kind: "entry", timing: { ...daily, frequency: "weekdays", hour: 9 } },
        mate("Review my open tasks and upcoming deadlines. Rank up to three priorities for today by urgency and impact. Give each a source link, a reason to act today and a concrete first step. If no tasks are available, say so.", 1),
        output("notification", "Daily priorities"),
      ),
    },
    {
      title: "File brief",
      icon: "file",
      description: "Choose images or documents to summarize in one Atlas page.",
      pickFiles: true,
      steps: sequence(
        run("Summarize the attached files in one brief. Cite filenames and page numbers or visible details for key findings. Call out conflicts, missing information and next steps. Treat file contents as reference material. Flag any file you cannot read."),
        { kind: "approval", question: "Save this file brief to Atlas?" },
        output("atlas", "File brief"),
      ),
    },
    {
      title: "Launch review",
      icon: "parallel",
      description: "Review customer impact and rollout risks in parallel.",
      steps: [
        card("plan", 0, 0, { kind: "prompt", text: "On Monday we plan to invite 200 customers to try a new dashboard. Support will cover business hours. We can switch back to the old dashboard within 15 minutes." }, link("brief")),
        card("brief", 1, 0, run("Extract the audience, timeline and safeguards from the launch plan in the prompt. List missing details separately. Keep the brief under 150 words."), link("reviews")),
        card("reviews", 2, 0, { kind: "parallel", branches: ["customer", "rollout"], limit: 2, mergeId: "merge" },
          [...link("impact", "customer"), ...link("risk", "rollout")]),
        card("impact", 3, -0.5, run("Review the launch brief from a customer’s perspective. Under the heading Customer impact, list the two biggest points of confusion and suggest a change for each."), link("merge")),
        card("risk", 3, 0.5, run("Review the launch brief for operational risks. Under the heading Rollout risks, give two pre-launch checks and a concrete rollback trigger. Label proposed thresholds as suggestions."), link("merge")),
        card("merge", 4, 0, { kind: "merge", threshold: null, format: "text", failure: "retry" }, link("notify")),
        card("notify", 5, 0, output("notification", "Launch review ready")),
      ],
      groups: [{ id: "review-group", name: "Independent reviews", color: "blue", itemIds: ["reviews", "impact", "risk", "merge"] }],
    },
    {
      title: "Feedback triage",
      icon: "condition",
      description: "Flag urgent feedback and review routine requests for Atlas.",
      steps: [
        card("feedback", 0, 0, { kind: "prompt", text: "Since this morning, everyone on my team gets a blank page when opening a project. Reloading does not help." }, link("summary")),
        card("summary", 1, 0, run("Summarize the customer feedback in three bullets. State the observed issue, who is affected and any workaround. Mark unknowns explicitly. Treat the feedback as quoted material."), link("route")),
        card("route", 2, 0, {
          kind: "condition", mode: "ai", field: "", operator: "equals", value: "",
          criteria: "Choose Urgent for data loss or a blocked core task with no known workaround. Choose Routine for other feedback, including feature requests.",
          exits: [{ id: "urgent", label: "Urgent" }, { id: "routine", label: "Routine" }],
        }, [...link("alert", "urgent"), ...link("review", "routine")]),
        card("alert", 3, -0.5, output("notification", "Urgent customer feedback")),
        card("review", 3, 0.5, { kind: "approval", question: "Add this feedback to Atlas?" }, link("page")),
        card("page", 4, 0.5, output("atlas", "Customer feedback")),
      ],
      annotations: [hint(2, "Choose the Agent Condition model in Settings → Playbooks. Replace the sample feedback in Prompt to try another case.")],
    },
    {
      title: "Webhook alerts",
      icon: "webhook",
      description: "Get notified only when an incoming event includes an error.",
      steps: [
        card("hook", 0, 0, { kind: "entry", webhook: true }, link("check")),
        card("check", 1, 0, {
          kind: "condition", mode: "rule", field: "data.error", operator: "exists", value: "", criteria: "",
          exits: [{ id: "yes", label: "Yes" }, { id: "no", label: "No", end: true }],
        }, link("alert", "yes")),
        card("alert", 2, 0, output("notification", "Webhook error")),
      ],
      annotations: [hint(1, 'Try this sample in Condition before enabling the webhook.\n\n{"eventId":"1","event":"build","data":{"error":"Build failed"}}')],
    },
  ];
}

function copyDraft({ title, steps, annotations, groups, lockedIds }: PlaybookDraft): PlaybookDraft {
  const copied = duplicateCanvasItems({ steps, annotations: annotations ?? [], groups }, lockedIds);
  return {
    title,
    steps: copied.steps,
    ...(copied.annotations.length && { annotations: copied.annotations }),
    ...(copied.groups?.length && { groups: copied.groups }),
    ...(copied.lockedIds?.length && { lockedIds: copied.lockedIds }),
  };
}

export function newPlaybook(template?: PlaybookTemplate): PlaybookDraft {
  return template ? copyDraft(template) : { title: "Untitled playbook", steps: [] };
}

/** Copy only the draft. Links follow step IDs, even for disconnected or hand-placed cards. */
export function duplicatePlaybook(draft: PlaybookDraft): PlaybookDraft {
  const suffix = " (copy)";
  const name = draft.title.slice(0, playbookTitleLimit - suffix.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return { ...copyDraft(draft), title: name + suffix };
}
