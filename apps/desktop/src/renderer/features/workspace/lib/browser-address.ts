/** Compact the displayed address only. Navigation and editing keep the original URL. */
export function browserAddressParts(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      const host = parsed.host.replace(/^www\./i, "");
      const path = parsed.pathname + parsed.search + parsed.hash;
      return { host, path: path === "/" ? "" : path };
    }
  } catch {
    // A tab can initially report the raw address while navigation starts.
  }
  return { host: url, path: "" };
}
