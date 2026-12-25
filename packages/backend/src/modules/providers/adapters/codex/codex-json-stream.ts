// Bound both retained JSON and the wire size of a compacted catalog.
const MAX_MESSAGE_CHARS = 128 * 1024 * 1024;
const MAX_CATALOG_CHARS = 512 * 1024 * 1024;
const KEY_LOOKBACK = 32;

// Codex emits the numeric request id before the result. Only opt in for a
// recognized response header, never for notifications, errors or other RPCs.
const RESPONSE_HEADER = /^\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(\d+)\s*,\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"result"\s*:\s*$/;
const KEYWORDS = /[,{]\s*"keywords"\s*:\s*$/;

/** One process owns its partial JSON object and string/escape state. */
export function createCodexJsonStream(
  maxMessageChars = MAX_MESSAGE_CHARS,
  isPluginCatalog?: (id: number) => boolean,
) {
  let parts: string[] = [];
  let length = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let catalog = false;
  let skipped = 0;
  let skipArrayDepth = 0;
  let tail = "";

  function clear() {
    parts = []; length = 0; depth = 0; inString = false; escaped = false;
    catalog = false; skipped = 0; skipArrayDepth = 0; tail = "";
  }

  function append(part: string) {
    if (skipArrayDepth) skipped += part.length;
    else length += part.length;
    if (length > maxMessageChars || length + skipped > MAX_CATALOG_CHARS) {
      const limit = length > maxMessageChars ? maxMessageChars : MAX_CATALOG_CHARS;
      clear();
      throw new Error(`Codex JSON-RPC message exceeded ${limit} characters`);
    }
    if (!skipArrayDepth && part) parts.push(part);
  }

  function* push(chunk: string): Generator<string> {
    let start = depth ? 0 : -1;
    let firstPart = parts.length;
    for (let index = 0; index < chunk.length; index++) {
      const character = chunk[index];
      if (!depth) {
        if (character === "{") { start = index; depth = 1; }
        continue;
      }
      if (escaped) { escaped = false; continue; }
      if (inString && character === "\\") { escaped = true; continue; }
      if (character === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (skipArrayDepth) {
        if (character === "[") skipArrayDepth++;
        if (character === "]") {
          if (skipArrayDepth === 1) {
            append(chunk.slice(start, index));
            start = index;
          }
          skipArrayDepth--;
        }
        continue;
      }
      if (character === "{") {
        if (depth === 1 && isPluginCatalog && length + index - start <= 256) {
          const header = RESPONSE_HEADER.exec(parts.join("") + chunk.slice(start, index));
          catalog = !!header && isPluginCatalog(Number(header[1]));
        }
        depth++;
      } else if (character === "[" && catalog && depth === 4) {
        // result.marketplaces[].plugins[].keywords can outweigh the entire
        // rest of the catalog. Keep the brackets and scan strings/escapes
        // normally, without buffering this unused search index.
        const key = chunk.slice(Math.max(start, index - KEY_LOOKBACK), index);
        if (KEYWORDS.test(key.length < KEY_LOOKBACK ? tail + key : key)) {
          append(chunk.slice(start, index + 1));
          start = index + 1;
          skipArrayDepth = 1;
        }
      } else if (character === "}") {
        depth--;
        if (!depth) {
          append(chunk.slice(start, index + 1));
          const message = parts.join("");
          clear(); start = -1; firstPart = 0;
          yield message;
        }
      }
    }
    if (start !== -1) {
      append(chunk.slice(start));
      if (catalog) {
        tail = (tail + chunk.slice(-KEY_LOOKBACK)).slice(-KEY_LOOKBACK);
        // Sliced strings can keep the original chunk (including discarded
        // keywords) alive. Coalesce only the fragments from this chunk.
        if (parts.length > firstPart + 1) parts.push(parts.splice(firstPart).join(""));
      }
    }
  }

  return { push, clear };
}
