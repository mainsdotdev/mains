const linearEmbed = /<linear-(image|attachment|file|video|embed)\b[^>]*(?:>[\s\S]*?(?:<\/linear-\1\s*>|$)|$)/giu;
const inlineImage = /!\[[^\]\r\n]*\]\([^\r\n)]*(?:\)|$)|<img\b[^>]*(?:>|$)/giu;
const linearUpload = /https?:\/\/uploads\.linear\.app\/[^\s<>"')]+/giu;
const word = /[\p{L}\p{N}\p{M}]+/gu;

function cleanHomeCardPreview(value: unknown): string {
  if (typeof value !== "string") return "";
  // Remove embed payloads before shortening a description. The end-of-input
  // branch also covers previews stored before the original closing tag arrived.
  return value.slice(0, 32_768)
    .replace(/&lt;(?=\/?(?:linear-|img\b))/giu, "<")
    .replace(/(<\/?(?:linear-[a-z]+|img)\b[^<>]*?)&gt;/giu, "$1>")
    .replace(linearEmbed, " ").replace(inlineImage, " ").replace(linearUpload, " ")
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .replace(/\s+/gu, " ").trim();
}

export function homeCardSummary(value: unknown, title: string, limit: number): string {
  const preview = cleanHomeCardPreview(value);
  const heading = [...title.matchAll(word)];
  const start = [...preview.matchAll(word)].slice(0, heading.length);
  const last = start.at(-1);
  if (last && start.length === heading.length &&
      heading.every(([token], index) => token.normalize("NFKC").toLowerCase() === start[index][0].normalize("NFKC").toLowerCase())) {
    const rest = preview.slice(last.index + last[0].length);
    const prose = rest.replace(/^[\s:;,.!?·|–—-]+/u, "");
    const headingBreak = /^\s*[:.!?·|–—-]/u.test(rest) || (heading.length >= 3 && /^\p{Lu}/u.test(prose));
    if (headingBreak || !prose) return Array.from(prose).slice(0, limit).join("");
  }
  return Array.from(preview).slice(0, limit).join("");
}
