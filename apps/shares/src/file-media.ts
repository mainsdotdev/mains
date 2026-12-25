import {
  CONVERSATION_SHARE_MEDIA_OVERHEAD,
  CONVERSATION_SHARE_NONCE_BYTES,
  conversationShareMediaBinding,
  type SharedConversationMediaFile,
} from "@mains/contracts/conversation-share";

export interface ShareMediaContext {
  id: string;
  expiresAt: number;
  key: CryptoKey;
}

export async function openMedia(
  container: HTMLElement,
  file: SharedConversationMediaFile,
  context: ShareMediaContext,
  signal: AbortSignal,
) {
  const length = file.byteSize + CONVERSATION_SHARE_MEDIA_OVERHEAD;
  const query = new URLSearchParams({ offset: String(file.offset), length: String(length) });
  const response = await fetch(`/v1/shared-conversations/${context.id}/media?${query}`, {
    cache: "no-store", credentials: "omit", signal,
  });
  if (response.status === 404) {
    container.textContent = "This file is unavailable. The link may have expired or been turned off.";
    return;
  }
  if (!response.ok || Number(response.headers.get("Content-Length")) !== length) throw new Error("Unexpected file response");
  const encrypted = new Uint8Array(await response.arrayBuffer());
  if (encrypted.byteLength !== length) throw new Error("Invalid encrypted file length");
  signal.throwIfAborted();
  const content = await crypto.subtle.decrypt({
    name: "AES-GCM",
    iv: encrypted.subarray(0, CONVERSATION_SHARE_NONCE_BYTES),
    additionalData: conversationShareMediaBinding(context.id, context.expiresAt, file.offset),
  }, context.key, encrypted.subarray(CONVERSATION_SHARE_NONCE_BYTES));
  signal.throwIfAborted();
  if (file.format === "pdf") {
    const { renderPdf } = await import("./pdf-file");
    await renderPdf(container, new Uint8Array(content), signal);
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type: file.mimeType }));
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  const image = document.createElement("img");
  image.className = "shared-file-image";
  image.alt = file.name;
  image.addEventListener("error", () => {
    URL.revokeObjectURL(url);
    if (!signal.aborted) container.textContent = "This image could not be opened.";
  }, { once: true });
  image.src = url;
  container.replaceChildren(image);
}
