import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

// Match ReactMarkdown's block grammar. Only parse() runs here. Link buffering,
// TeX rendering, URL validation and word fades stay in the normal renderer.
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).freeze();
const MIN_CHARS = 512;
const BREAK = /\n\n[\p{L}#|~`]/u;
export const wholeMessage = { checked: "", starts: [0] };

/**
 * Find independent regions of a normalized stream. A blank line inside a list,
 * fence, formula or HTML block is not a break. Require an actual root child
 * starting in column one, with a first character that cannot grow into another
 * item of the preceding list, a definition or a hidden pending link/equation.
 */
export function markdownRegions(source: string, streaming: boolean, previous: typeof wholeMessage) {
  if (!streaming && !previous.checked) return wholeMessage;
  // Later definitions can resolve references, images or footnotes anywhere.
  if (source.length < MIN_CHARS || source.includes("]:")) return wholeMessage;

  // Retain the first character of the next block in the check. An edit to
  // that character can join it to the preceding list or indented code.
  const plan = source.startsWith(previous.checked) ? previous : wholeMessage;
  // On settlement run the standard renderer on every region, keeping mounted
  // images and their interaction state. Static history needs no extra parse.
  if (!streaming) return plan;

  const from = plan.starts[plan.starts.length - 1];
  const boundary = source.lastIndexOf("\n\n", source.length - 3);
  if (boundary + 2 - from < MIN_CHARS || boundary + 3 <= plan.checked.length) return plan;

  // Extending a paragraph needs no parse here. At the next blank line only
  // the uncommitted tail up to the first new character needs checking.
  const checked = source.slice(0, boundary + 3);
  // Loose lists and indented continuations can contain many blank lines.
  // Avoid parsing the entire open block for each new item.
  const first = Math.max(from + MIN_CHARS, plan.checked.length);
  if (!BREAK.test(checked.slice(first - 2))) return { checked, starts: plan.starts };

  const starts = plan.starts.slice();
  for (const node of parser.parse(checked.slice(from)).children) {
    const offset = node.position?.start.offset;
    if (offset === undefined) continue;
    const at = from + offset;
    if (at - starts[starts.length - 1] < MIN_CHARS) continue;
    if (BREAK.test(source.slice(at - 2, at + 1))) starts.push(at);
  }
  return { checked, starts };
}
