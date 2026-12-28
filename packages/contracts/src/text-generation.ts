import type { EffortLevel } from "./effort-levels";
import { PROVIDER_IDS } from "./provider-ids";

/** Short texts Mains writes with the chat's own provider. */
export type TextGenerationTask = "title" | "commit" | "pullRequest";

/** How long a provider may take. A branch diff takes longer to read than one message. */
export const TEXT_GENERATION_TIMEOUT_MS: Record<TextGenerationTask, number> = {
  title: 30_000,
  commit: 60_000,
  pullRequest: 90_000,
};

/**
 * What Automatic means on the providers with one fixed light model. The other
 * CLIs flag theirs in the catalog as `isTextDefault`, since it depends on what they offer.
 */
export const AUTOMATIC_TEXT_MODELS = {
  [PROVIDER_IDS.claude]: "claude-haiku-5-5",
  [PROVIDER_IDS.codex]: "gpt-6-luna",
  /** Cursor's own Auto. */
  [PROVIDER_IDS.cursor]: "default",
} as const;

/**
 * One choice per provider for all of these texts, saved under
 * `providers.config.textGeneration`. No model means Automatic: the provider's
 * own light default. Effort belongs to a chosen model.
 */
export interface TextGenerationChoice {
  model?: string;
  effort?: EffortLevel;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** Read the choice from a provider config, which is stored unvalidated. */
export function textGenerationChoice(config: unknown): TextGenerationChoice {
  const saved = (config as { textGeneration?: { model?: unknown; effort?: unknown } | null } | null | undefined)?.textGeneration;
  const model = text(saved?.model);
  if (!model) return {};
  const effort = text(saved?.effort);
  return effort ? { model, effort } : { model };
}
