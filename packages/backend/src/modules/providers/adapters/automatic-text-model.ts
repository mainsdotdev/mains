/** Light models for the CLIs that have no fixed one, best first. Compared without the vendor prefix. */
const LIGHT_MODELS = ["gpt-6-luna", "claude-haiku-5-5", "claude-haiku-4-5", "gemini-4-hydrogen"];

const vendorOf = (id: string) => id.slice(0, Math.max(id.lastIndexOf("/"), 0));
const nameOf = (id: string) => id.slice(id.lastIndexOf("/") + 1).replace(/\./g, "-");

/**
 * Which offered model writes short texts when the user picked none. The CLI's
 * own default can be a large one, so a light model from the same vendor comes
 * first. Another vendor is never chosen in its place, because the text can hold
 * a private diff. The exception is OpenCode's hosted catalog: it is only the
 * fallback of a CLI with no configured model, so a connected account wins.
 */
export function automaticTextModel(ids: readonly string[], cliDefault: string | undefined): string | undefined {
  const light = LIGHT_MODELS.flatMap((name) => ids.filter((id) => nameOf(id) === name));
  const vendor = vendorOf(cliDefault ?? "");
  return light.find((id) => vendorOf(id) === vendor) ?? (vendor === "opencode" ? light[0] : undefined) ?? cliDefault;
}
