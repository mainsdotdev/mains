import { validateElicitationContent, type ElicitationContent } from "../../../../../shared/mcp-elicitation";
import { requestToolApproval } from "../../../runs/user-input-broker";
import type { AcpConnection, AcpPromptOwner } from "./acp-lifecycle";

export const ACP_FORM_CLIENT_CAPABILITIES = { elicitation: { form: {} } };

/** ACP result for `elicitation/create`. Decline and cancel omit `content`. */
interface AcpFormDecision {
  action: "accept" | "decline" | "cancel";
  content?: ElicitationContent;
}

interface AcpFormRequest {
  message: string;
  schema: Record<string, unknown>;
}

/** These clients offer form elicitation. Cancel requests for other modes. */
export function readAcpForm(params: unknown, providerName: string): AcpFormRequest | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const body = params as Record<string, unknown>;
  if (body.mode !== "form") return null;
  const schema = body.requestedSchema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  const message = typeof body.message === "string" && body.message.trim()
    ? body.message
    : providerName;
  return { message, schema: schema as Record<string, unknown> };
}

/** Return typed values validated against the original native schema. */
export function decideAcpForm(
  schema: Record<string, unknown>,
  approval: { approved: boolean; answer?: string },
): AcpFormDecision {
  if (approval.answer === "cancel") return { action: "cancel" };
  if (!approval.approved) return { action: "decline" };
  let parsed: unknown;
  try {
    parsed = approval.answer ? JSON.parse(approval.answer) : undefined;
  } catch {
    return { action: "decline" };
  }
  const validation = validateElicitationContent(schema, parsed);
  if (!validation.ok) return { action: "decline" };
  return { action: "accept", content: validation.content };
}

export async function respondToAcpForm(
  acp: AcpConnection,
  owner: AcpPromptOwner,
  request: { id: string | number; requestId: string; runId: string; providerName: string; params: unknown },
): Promise<void> {
  if (!owner.running || !acp.isRunning) return;
  const { id, requestId, runId, providerName, params } = request;
  const form = readAcpForm(params, providerName);
  if (!form) {
    acp.respond(id, { action: "cancel" });
    return;
  }

  let reply: AcpFormDecision;
  try {
    const decision = await requestToolApproval({
      requestId,
      runId,
      toolName: form.message,
      kind: "elicitation",
      header: providerName,
      question: form.message,
      serverName: providerName,
      elicitationMode: "form",
      requestedSchema: form.schema,
      timestamp: Date.now(),
    });
    reply = decideAcpForm(form.schema, decision);
  } catch {
    reply = { action: "cancel" };
  }

  if (owner.running && acp.isRunning) acp.respond(id, reply);
}
