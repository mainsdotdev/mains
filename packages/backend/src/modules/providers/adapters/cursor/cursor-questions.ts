import type { StructuredQuestionAnswer, ToolApprovalRequest } from "@mains/contracts/runs";
import { cancelPendingRequest, requestToolApproval } from "../../../runs/user-input-broker";
import type { CursorPromptOwner } from "./cursor-lifecycle";

interface GrokQuestion {
  question: string;
  options: NonNullable<ToolApprovalRequest["options"]>;
  multiSelect: boolean;
}

type GrokQuestionReply = { outcome: "cancelled" } | {
  outcome: "accepted";
  answers: Record<string, string[]>;
  annotations?: Record<string, { notes: string }>;
};

function readQuestions(value: unknown): GrokQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions = new Map<string, GrokQuestion>();
  for (const item of value) {
    const question = item?.question;
    if (typeof question !== "string" || !question.trim() || questions.has(question)) continue;
    const options = new Map<string, GrokQuestion["options"][number]>();
    if (Array.isArray(item.options)) {
      for (const option of item.options) {
        if (typeof option?.label !== "string" || !option.label.trim() || options.has(option.label)) continue;
        options.set(option.label, { label: option.label, description: typeof option.description === "string" ? option.description : undefined });
      }
    }
    questions.set(question, { question, options: [...options.values()], multiSelect: item.multiSelect === true });
  }
  return [...questions.values()];
}

function readAnswer(text: string, question: GrokQuestion): Pick<StructuredQuestionAnswer, "selectedOptions" | "customAnswer"> | undefined {
  const labels = question.options.map((option) => option.label);
  let structured: Partial<StructuredQuestionAnswer> | undefined;
  if (text.trimStart().startsWith("{")) {
    try { structured = JSON.parse(text); } catch { /* A legacy free-text answer may start with a brace. */ }
  }
  if (structured?.type === "mains/question-answer") {
    const selected = structured.selectedOptions;
    if (!Array.isArray(selected) || selected.some((label) => !labels.includes(label)) ||
        (!question.multiSelect && selected.length > 1) ||
        (structured.customAnswer !== undefined && typeof structured.customAnswer !== "string")) return;
    return { selectedOptions: [...new Set(selected)], customAnswer: structured.customAnswer?.trim() };
  }

  // Notifications and older clients still answer with the plain option label or free text.
  if (labels.includes(text)) return { selectedOptions: [text] };
  const selected = text.split(", ");
  if (question.multiSelect && selected.every((label) => labels.includes(label))) return { selectedOptions: [...new Set(selected)] };
  return { selectedOptions: [], customAnswer: text.trim() };
}

/** Keep one ACP request pending while the existing approval form asks each question. */
export async function requestGrokQuestionAnswers(runId: string, requestId: string, rawQuestions: unknown, prompt: CursorPromptOwner): Promise<GrokQuestionReply> {
  const questions = readQuestions(rawQuestions);
  const answers = new Map<string, string[]>();
  const annotations = new Map<string, { notes: string }>();
  const cancel = () => cancelPendingRequest(requestId);
  prompt.signal.addEventListener("abort", cancel, { once: true });
  try {
    for (const [index, question] of questions.entries()) {
      if (!prompt.running) return { outcome: "cancelled" };
      const result = await requestToolApproval({
        requestId: index === 0 ? requestId : `${requestId}-q${index}`, runId,
        toolName: "AskUserQuestion", kind: "ask_user",
        header: questions.length > 1 ? `Grok Build · ${index + 1} of ${questions.length}` : "Grok Build",
        ...question, isOther: true, questionAnswerFormat: "structured", timestamp: Date.now(),
      });
      if (!prompt.running || !result.approved) return { outcome: "cancelled" };
      const answer = result.answer ? readAnswer(result.answer, question) : undefined;
      if (!answer || (!answer.selectedOptions.length && !answer.customAnswer)) continue;
      answers.set(question.question, answer.selectedOptions.length ? answer.selectedOptions : ["Other"]);
      if (answer.customAnswer) annotations.set(question.question, { notes: answer.customAnswer });
    }
  } finally {
    prompt.signal.removeEventListener("abort", cancel);
  }
  if (!answers.size) return { outcome: "cancelled" };
  return { outcome: "accepted", answers: Object.fromEntries(answers), ...(annotations.size && { annotations: Object.fromEntries(annotations) }) };
}
