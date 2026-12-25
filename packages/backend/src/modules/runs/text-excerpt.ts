export function excerpt(value: string, limit: number): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** Keeps the start and the end of a long message. `end` is its tail when `start` was already cut. */
export function messageExcerpt(start: string, end: string, limit: number): string {
  if (!end && start.trim().length <= limit) return start.trim();
  const head = excerpt(start, Math.floor(limit * 0.7));
  const tail = (end || start).trimEnd().slice(-(limit - head.length - 2)).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head}\n\n${tail.trimStart()}`;
}
