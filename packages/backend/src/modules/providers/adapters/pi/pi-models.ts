import type { ModelInfo } from "../../../../../shared/adapter.types";
import { resolveCatalogDefaultId } from "../adapter.shared";
import { automaticTextModel } from "../automatic-text-model";
import { PiCommandError, type PiModel, type PiRpc } from "./pi-rpc";

type ModelRpc = Pick<PiRpc, "command" | "signal">;

export const modelKey = (model: PiModel) => model.provider + "/" + model.id;
const noModel = "Open Pi and run /login or configure a local model in models.json.";

export async function selectModel(rpc: ModelRpc, current: PiModel | undefined, requested?: string | null) {
  if (!requested) {
    if (!current || current.provider === "unknown") throw new Error(noModel);
    return current;
  }
  const slash = requested.indexOf("/");
  if (slash <= 0 || slash === requested.length - 1) throw new Error("Choose a Pi model in provider/model format.");
  const selected = await rpc.command<PiModel>("set_model", {
    provider: requested.slice(0, slash), modelId: requested.slice(slash + 1),
  });
  if (modelKey(selected) !== requested) throw new Error("Pi selected a different model.");
  return selected;
}

/** The model a chat starts with: the saved one while it is offered, else Pi's own. */
export function defaultPiModel(models: PiModel[], configured: string | undefined, current: PiModel | undefined): string | undefined {
  return resolveCatalogDefaultId(models.map(modelKey), configured, current ? [modelKey(current)] : []);
}

/** Background text without a chosen model uses the light one the catalog flags, or Pi's own if that is rejected. */
export async function selectTextModel(rpc: ModelRpc, current: PiModel | undefined, requested?: string, configured?: string) {
  if (requested) return selectModel(rpc, current, requested);
  const { models } = await rpc.command<{ models: PiModel[] }>("get_available_models");
  const usual = defaultPiModel(models, configured, current);
  const light = automaticTextModel(models.map(modelKey), usual);
  try {
    return await selectModel(rpc, current, light);
  } catch (error) {
    if (light === usual || !(error instanceof PiCommandError)) throw error;
    return selectModel(rpc, current, usual);
  }
}

async function thinkingLevels(rpc: ModelRpc): Promise<string[]> {
  const { levels } = await rpc.command<{ levels: string[] }>("get_available_thinking_levels");
  if (!Array.isArray(levels) || !levels.every(level => typeof level === "string" && level.trim())) {
    throw new Error("Pi returned invalid thinking levels.");
  }
  return [...new Set(levels)];
}

// The RPC only reports levels for its active model. Probe serially on the
// disposable --no-session process, never on a user's running conversation.
export async function piModelCatalog(rpc: ModelRpc, models: PiModel[], preferred?: string): Promise<ModelInfo[]> {
  const catalog: ModelInfo[] = [];
  // The picker keys rows by display name. Keep same-named variants selectable.
  const names = new Map<string, number>();
  for (const { provider, name } of models) {
    const label = provider + "/" + name;
    names.set(label, (names.get(label) ?? 0) + 1);
  }
  const textDefault = automaticTextModel(models.map(modelKey), preferred);
  let canProbe = true;
  for (const model of models) {
    rpc.signal.throwIfAborted();
    const label = model.provider + "/" + model.name;
    const info: ModelInfo = {
      id: modelKey(model), displayName: names.get(label) === 1 ? label : label + " (" + model.id + ")",
      isDefault: modelKey(model) === preferred,
      ...(modelKey(model) === textDefault ? { isTextDefault: true } : {}),
      contextWindow: model.contextWindow,
      capabilities: { vision: model.input.includes("image"), reasoning: model.reasoning, streaming: true },
    };
    catalog.push(info);
    if (!canProbe) continue;
    try {
      await selectModel(rpc, undefined, info.id);
      const levels = await thinkingLevels(rpc);
      // "off" is a real selectable value only when the model also offers reasoning.
      info.supportsEffort = levels.some(level => level !== "off");
      info.supportedEffortLevels = info.supportsEffort ? levels : [];
    } catch (error) {
      if (!(error instanceof PiCommandError)) throw error;
      // A missing credential affects just this model. Older CLIs can lack the RPC.
      if (error.command === "get_available_thinking_levels" && /unknown command|not supported/i.test(error.message)) {
        canProbe = false;
      }
    }
  }
  return catalog;
}

// set_model can reset the level, including on resume. An unset choice leaves
// native settings alone. Check before setting since Pi silently clamps invalid levels.
export async function setPiThinkingLevel(rpc: ModelRpc, model: string, level: unknown): Promise<void> {
  if (level == null || level === "") return;
  if (typeof level !== "string" || !(await thinkingLevels(rpc)).includes(level)) {
    throw new Error("This thinking level is unavailable for " + model + ". Choose a supported level.");
  }
  await rpc.command("set_thinking_level", { level });
}

/** Background text needs little reasoning. Older CLIs without the RPC keep their own level. */
export async function setLightPiThinkingLevel(rpc: ModelRpc): Promise<void> {
  try {
    if ((await thinkingLevels(rpc)).includes("low")) await rpc.command("set_thinking_level", { level: "low" });
  } catch (error) {
    if (!(error instanceof PiCommandError)) throw error;
  }
}
