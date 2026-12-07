import * as fs from "fs";
import * as path from "path";
import { createHash } from "node:crypto";
import { HTML_APP_MAX_BYTES } from "@mains/contracts/html-apps";

const HTML_EXTENSIONS = new Set([".html", ".htm"]);

export const BROWSER_PREVIEW_SCHEME = "mains-preview";
export const REGISTERED_APP_CHANGED_MESSAGE = "The registered file changed. Ask the agent to register the current version.";

export function browserPreviewUrl(tabId: string): string {
  return `${BROWSER_PREVIEW_SCHEME}://${tabId}/`;
}

export function isBrowserPreviewUrlForTab(tabId: string, url: string): boolean {
  const base = browserPreviewUrl(tabId);
  return url === base || url.startsWith(`${base}#`);
}

/** Validate on both tab creation and every request: the file may change later. */
export function requireHtmlPreviewPath(rawPath: string): string {
  if (!path.isAbsolute(rawPath) || rawPath.includes("\0")) {
    throw new Error("HTML preview requires an absolute file path");
  }
  const resolved = path.resolve(rawPath);
  if (!HTML_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
    throw new Error("HTML preview supports .html and .htm files only");
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("HTML preview requires a regular file");
  }
  if (stat.size > HTML_APP_MAX_BYTES) {
    throw new Error("HTML preview file is too large");
  }
  return resolved;
}

const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function readLocalHtml(filePath: string): Buffer {
  const resolved = requireHtmlPreviewPath(filePath);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const descriptor = fs.openSync(resolved, flags);
  try {
    const stats = fs.fstatSync(descriptor);
    if (!stats.isFile()) throw new Error("HTML preview requires a regular file");
    if (stats.size > HTML_APP_MAX_BYTES) throw new Error("HTML preview file is too large");
    const html = fs.readFileSync(descriptor);
    if (html.byteLength > HTML_APP_MAX_BYTES) throw new Error("HTML preview file is too large");
    return html;
  } finally {
    fs.closeSync(descriptor);
  }
}

export function localHtmlRevision(html: Uint8Array): string {
  return createHash("sha256").update(html).digest("hex");
}

export function localHtmlResponse(html: Uint8Array): Response {
  return new Response(Uint8Array.from(html), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": PREVIEW_CSP,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()",
    },
  });
}

export function serveBrowserPreview(
  requestUrl: URL,
  getFileForTab: (tabId: string) => { path: string; expectedRevision?: string } | null,
  recordRevision?: (tabId: string, revision: string | null) => void,
): Response {
  if (
    requestUrl.protocol !== `${BROWSER_PREVIEW_SCHEME}:` ||
    !/^[0-9a-f-]{36}$/i.test(requestUrl.hostname) ||
    requestUrl.pathname !== "/" ||
    requestUrl.search
  ) {
    return new Response("Invalid preview URL", { status: 400 });
  }
  const file = getFileForTab(requestUrl.hostname);
  if (!file) return new Response("Preview not found", { status: 404 });
  try {
    const html = readLocalHtml(file.path);
    const revision = localHtmlRevision(html);
    if (file.expectedRevision && file.expectedRevision !== revision) {
      recordRevision?.(requestUrl.hostname, null);
      return new Response(REGISTERED_APP_CHANGED_MESSAGE, { status: 409 });
    }
    recordRevision?.(requestUrl.hostname, revision);
    return localHtmlResponse(html);
  } catch {
    recordRevision?.(requestUrl.hostname, null);
    return new Response("Preview file is unavailable", { status: 404 });
  }
}
