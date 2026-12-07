import type { HomeCardProviderId } from "@mains/contracts/mobile-home-cards";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { ProviderVariant } from "./provider-variants";

const CLAUDE_MODEL_FAMILIES = ["fable", "sonnet", "opus", "haiku"] as const;
const USAGE_MODEL_LABELS = new Map([
  ["codex-auto-review", "Codex Auto Review"],
  ["<synthetic>", "Synthetic"],
]);

function formatCursorModelName(model: string): string {
  if (model === "default") return "Default";
  if (model === "composer-2" ) return "Composer 2 (Fast)";
  if (model === "composer-2.5") return "Composer 2.5 (Fast)";

  const BRANDS: Record<string, string> = {
    gpt: "GPT",
    claude: "Claude",
    gemini: "Gemini",
    composer: "Composer",
    grok: "Grok",
    kimi: "Kimi",
    codex: "Codex",
  };

  const parts = model.split("-");
  const brand = parts[0];
  const brandDisplay = BRANDS[brand] ?? (brand.charAt(0).toUpperCase() + brand.slice(1));
  const rest = parts.slice(1);
  const tokens: string[] = [];

  let i = 0;
  while (i < rest.length) {
    const curr = rest[i];
    const next = rest[i + 1];
    if (/^\d+$/.test(curr) && next !== undefined && /^\d+$/.test(next)) {
      tokens.push(`${curr}.${next}`);
      i += 2;
    } else {
      tokens.push(/^[\d.]/.test(curr) ? curr : curr.charAt(0).toUpperCase() + curr.slice(1));
      i++;
    }
  }

  if (tokens.length === 0) return brandDisplay;
  if (brand === "gpt" && /^[\d.]/.test(tokens[0])) {
    return `${brandDisplay}-${tokens.join("-")}`;
  }
  return `${brandDisplay} ${tokens.join(" ")}`;
}

const OPENCODE_PROVIDER_LABELS: Record<string, string> = {
  "github-copilot": "GitHub Copilot",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  groq: "Groq",
  mistral: "Mistral",
  xai: "xAI",
  azure: "Azure",
  "amazon-bedrock": "Amazon Bedrock",
  bedrock: "Amazon Bedrock",
  "claude-agent": "Claude",
  copilot: "GitHub Copilot",
};

function openCodeProviderLabel(slug: string): string {
  const known = OPENCODE_PROVIDER_LABELS[slug.toLowerCase()];
  if (known) return known;
  return slug.split("-").filter(Boolean).map((word) =>
    word.length <= 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1),
  ).join(" ");
}

/** OpenCode catalogues models as `provider/name`. */
export function openCodeModelParts(model: string): { provider: string; name: string } | null {
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return null;
  const name = model.slice(slash + 1).trim();
  if (!name) return null;
  return { provider: openCodeProviderLabel(model.slice(0, slash).trim()), name };
}

export function groupModelsByOpenCodeProvider(
  models: string[],
): { provider: string; models: string[] }[] {
  const order: string[] = [];
  const groups = new Map<string, string[]>();
  for (const model of models) {
    const provider = openCodeModelParts(model)?.provider ?? "Other";
    const existing = groups.get(provider);
    if (existing) existing.push(model);
    else {
      order.push(provider);
      groups.set(provider, [model]);
    }
  }
  return order.map((provider) => ({ provider, models: groups.get(provider) ?? [] }));
}

function removeGptNameSeparators(model: string): string {
  if (!/^gpt-/i.test(model)) return model;
  return model.replace(/^gpt-/i, "GPT ").replace(/-/g, " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function formatModelDisplayName(model: string, variant?: ProviderVariant): string {
  const usageLabel = USAGE_MODEL_LABELS.get(model.toLowerCase());
  if (usageLabel) return usageLabel;
  if (variant === "claude") {
    // Historical usage ids keep their recorded version; a rolling catalogue
    // alias could otherwise label an older Opus release as today's model.
    const canonical = /^claude-([a-z]+)-(\d+(?:[.-]\d{1,2})?)(?:-\d{8})?(\[1m\])?$/i.exec(model);
    if (canonical && CLAUDE_MODEL_FAMILIES.some((family) => family === canonical[1].toLowerCase())) {
      const family = canonical[1].toLowerCase();
      return `${family[0].toUpperCase()}${family.slice(1)} ${canonical[2].replace("-", ".")}${canonical[3] ? " [1M]" : ""}`;
    }
  }
  if (variant === "opencode") {
    const parts = openCodeModelParts(model);
    if (parts) return `${parts.provider} / ${parts.name}`;
  }
  const formatted =
    variant === "cursor" ? formatCursorModelName(model) : model;
  return removeGptNameSeparators(formatted);
}

/** Compact composer text only; picker keys and full labels retain the provider. */
export function formatComposerModelName(model: string, variant?: ProviderVariant): string {
  if (variant === "opencode") {
    const parts = openCodeModelParts(model);
    if (parts) return parts.name;
  }
  return formatModelDisplayName(model, variant);
}

export function getModelPrettyName(
  model: { displayName: string; description?: string },
  variant?: ProviderVariant,
): string {
  if (variant === "cursor") return formatCursorModelName(model.displayName);
  if (variant === "claude" && model.description) {
    const firstPart = model.description.split("·")[0].trim();
    // Older Claude catalogues put the version in the description, but newer
    // ones use it only for a tagline. A tagline can also be shared by several
    // models, so it must never replace the SDK's display name.
    const name = model.displayName.replace(/^Claude\s+/i, "").trim();
    const describedName = firstPart.replace(/^Claude\s+/i, "");
    const remainder = describedName.slice(name.length);
    if (
      (model.description.includes("·") || firstPart.endsWith(" with 1M context")) &&
      name &&
      describedName.toLowerCase().startsWith(name.toLowerCase()) &&
      (!remainder || /^[\s([]/.test(remainder))
    ) {
      return firstPart.replace(/ with 1M context$/, " [1M]");
    }
  }
  return model.displayName;
}

type ModelDisplayInfo = {
  id: string;
  displayName: string;
  description?: string;
};

function modelNameTokens(model: string): string[] {
  return model.toLowerCase().split(/[-_\s[\]]+/);
}

function claudeModelFamily(model: string): string | undefined {
  const tokens = modelNameTokens(model);
  return CLAUDE_MODEL_FAMILIES.find((family) => tokens.includes(family));
}

export function homeCardGenerationModels<T extends ModelDisplayInfo>(models: T[], providerId: HomeCardProviderId): T[] {
  const preferred = models.filter(({ id, displayName }) => {
    if (providerId === PROVIDER_IDS.codex) {
      const tokens = modelNameTokens(`${id} ${displayName}`);
      return tokens.includes("luna") || tokens.includes("terra");
    }
    const family = claudeModelFamily(id) ?? claudeModelFamily(displayName);
    return family === "haiku" || family === "sonnet";
  });
  return preferred.length ? preferred : models;
}

/**
 * Resolve a persisted/provider-reported model id through the same catalogue
 * labels used by ModelSelectDropdown.
 *
 * Claude reports canonical usage ids (`claude-haiku-4-5-20251001`) while its
 * picker exposes rolling aliases (`haiku`). When there is no exact id match,
 * match that canonical id back to its family alias so the transcript still
 * gets the dropdown's current user-facing name and description.
 */
export function resolveModelDisplayName(
  modelId: string,
  models: ModelDisplayInfo[],
  variant?: ProviderVariant,
): string {
  const normalizedId = modelId.trim().toLowerCase();
  const exact = models.find(
    (model) => model.id.trim().toLowerCase() === normalizedId,
  );
  if (exact) return getModelPrettyName(exact, variant);

  if (variant === "claude") {
    const family = claudeModelFamily(normalizedId);
    if (family) {
      const familyModels = models.filter(
        (model) => claudeModelFamily(model.id) === family,
      );
      const wantsExtendedContext = normalizedId.includes("[1m]");
      const familyMatch = wantsExtendedContext
        ? familyModels.find((model) => model.id.toLowerCase().includes("[1m]"))
        : familyModels.find((model) => model.id.toLowerCase() === family) ??
          familyModels.find((model) => !model.id.toLowerCase().includes("[1m]"));
      if (familyMatch) return getModelPrettyName(familyMatch, variant);
    }
  }

  return formatModelDisplayName(modelId, variant);
}

/**
 * Narrow a list of model display names down to the ones worth offering in the
 * picker.
 *
 * Only Cursor's `default` placeholder is hidden — it names no actual model, it
 * just means "whatever Cursor picks", which the real entries already cover.
 *
 * `auto` deliberately stays: on Copilot and Cursor it is a genuine choice (the
 * provider routes each turn to a model for you). It used to be filtered out
 * alongside `default`, which hid it on Cursor and — on Copilot plans where the
 * CLI offers nothing else — emptied the list entirely, so the picker read
 * "No models found" when a perfectly usable model was available.
 */
export function selectableModelNames(
  models: string[],
  variant?: ProviderVariant,
): string[] {
  return (Array.isArray(models) ? models : []).filter(
    (m) => !(variant === "cursor" && m.trim().toLowerCase() === "default"),
  );
}

/** Keep the first model when multiple entries share the same UI label. */
export function dedupeModelsByPrettyName<T extends { displayName: string; description?: string }>(
  models: T[],
  variant?: ProviderVariant,
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const model of models) {
    const pretty = getModelPrettyName(model, variant);
    if (seen.has(pretty)) continue;
    seen.add(pretty);
    result.push(model);
  }
  return result;
}
