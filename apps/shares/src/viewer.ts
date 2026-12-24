import { fromMarkdown } from "mdast-util-from-markdown";
import type { ListItem, PhrasingContent, Root, RootContent } from "mdast";
import {
  CONVERSATION_SHARE_ID,
  CONVERSATION_SHARE_MAX_BYTES,
  CONVERSATION_SHARE_MAX_FILES,
  CONVERSATION_SHARE_MAX_MEDIA_CIPHERTEXT_BYTES,
  CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES,
  CONVERSATION_SHARE_MAX_MESSAGES,
  CONVERSATION_SHARE_MEDIA_OVERHEAD,
  CONVERSATION_SHARE_TOKEN,
  CONVERSATION_SHARE_VERSION,
  conversationShareBinding,
  isConversationShareMediaType,
  type EncryptedConversationShare,
  type SharedConversation,
  type SharedConversationFile,
} from "@mains/contracts/conversation-share";
import type { FileCardGroup } from "./file-cards";
import type { ShareMediaContext } from "./file-media";

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (byte) => byte.charCodeAt(0));
}

function externalURL(value: string): string | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function render(node: Root | RootContent | PhrasingContent | ListItem): Node {
  const wrap = (tag: string) => {
    const element = document.createElement(tag);
    if ("children" in node) element.append(...node.children.map(render));
    return element;
  };
  switch (node.type) {
    case "text":
    case "html":
      return document.createTextNode(node.value);
    case "heading":
      return wrap(node.depth <= 2 ? "h3" : "h4");
    case "paragraph":
      return wrap("p");
    case "emphasis":
      return wrap("em");
    case "strong":
      return wrap("strong");
    case "listItem":
      return wrap("li");
    case "list": {
      const element = wrap(node.ordered ? "ol" : "ul");
      if (element instanceof HTMLOListElement && node.start != null) element.start = node.start;
      return element;
    }
    case "blockquote":
      return wrap("blockquote");
    case "break":
      return document.createElement("br");
    case "thematicBreak":
      return document.createElement("hr");
    case "code":
    case "inlineCode": {
      const code = document.createElement("code");
      code.textContent = node.value;
      if (node.type === "inlineCode") return code;
      const block = document.createElement("pre");
      block.append(code);
      return block;
    }
    case "link": {
      const href = externalURL(node.url);
      if (!href) return wrap("span");
      const link = document.createElement("a");
      link.href = href;
      link.rel = "noreferrer noopener";
      link.target = "_blank";
      link.append(...node.children.map(render));
      return link;
    }
    case "image":
    case "imageReference":
      return document.createTextNode(node.alt ?? "");
    default: {
      const fragment = document.createDocumentFragment();
      if ("children" in node) fragment.append(...node.children.map(render));
      return fragment;
    }
  }
}

function readConversation(value: string, mediaSize: number): SharedConversation {
  const conversation = JSON.parse(value) as Partial<SharedConversation> | null;
  if (conversation?.version !== CONVERSATION_SHARE_VERSION || typeof conversation.title !== "string" ||
      conversation.title.length > 480 || !Array.isArray(conversation.messages) || conversation.messages.length === 0 ||
      conversation.messages.length > CONVERSATION_SHARE_MAX_MESSAGES || conversation.messages.some((message) =>
        !message || (message.role !== "user" && message.role !== "assistant") || typeof message.text !== "string")) {
    throw new Error("Invalid conversation");
  }
  const { files, messages } = conversation;
  if (files !== undefined && (!Array.isArray(files) || files.length > CONVERSATION_SHARE_MAX_FILES)) {
    throw new Error("Invalid shared files");
  }
  let offset = 0;
  for (const file of files ?? []) {
    if (!file || typeof file.name !== "string" || !file.name || file.name.length > 255 ||
        file.name.includes("/") || file.name.includes("\\") || file.name.includes("\0") ||
        (file.messageIndex !== undefined && (!Number.isSafeInteger(file.messageIndex) ||
          file.messageIndex < 0 || file.messageIndex >= messages.length))) throw new Error("Invalid shared file");
    if (file.format === "markdown" || file.format === "text") {
      if (typeof file.text !== "string") throw new Error("Invalid shared text");
      continue;
    }
    if ((file.format !== "image" && file.format !== "pdf") || !isConversationShareMediaType(file.mimeType) ||
        (file.format === "pdf") !== (file.mimeType === "application/pdf") || file.offset !== offset ||
        !Number.isSafeInteger(file.byteSize) || file.byteSize <= 0 || file.byteSize > CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES) {
      throw new Error("Invalid shared media");
    }
    offset += file.byteSize + CONVERSATION_SHARE_MEDIA_OVERHEAD;
  }
  if (offset !== mediaSize) throw new Error("Incomplete shared media manifest");
  return conversation as SharedConversation;
}

const status = document.querySelector<HTMLElement>("#status")!;
const conversation = document.querySelector<HTMLElement>("#conversation")!;
const title = document.querySelector<HTMLElement>("#title")!;
const defaultTitle = title.textContent ?? "";
const messages = document.querySelector<HTMLElement>("#messages")!;
const fileReader = document.querySelector<HTMLDialogElement>("#file-reader")!;
const fileTitle = document.querySelector<HTMLElement>("#file-title")!;
const fileContent = document.querySelector<HTMLElement>("#file-content")!;
let unmountFileCards: (() => void) | undefined;
let fileLoad: AbortController | undefined;

function clearFile() {
  fileLoad?.abort();
  fileLoad = undefined;
  fileContent.replaceChildren();
}

document.querySelector("#close-file")?.addEventListener("click", () => fileReader.close());
fileReader.addEventListener("close", () => {
  if (!fileReader.open) clearFile();
});

function fileBody(file: Extract<SharedConversationFile, { format: "markdown" | "text" }>): Node {
  if (!file.text) return document.createTextNode("This file is empty.");
  if (file.format === "markdown") {
    try {
      return render(fromMarkdown(file.text));
    } catch { /* Read malformed or deeply nested Markdown as text. */ }
  }
  const text = document.createElement("pre");
  text.className = "file-plain-text";
  text.textContent = file.text;
  return text;
}

function openFile(file: SharedConversationFile, context: ShareMediaContext) {
  clearFile();
  fileTitle.textContent = file.name;
  fileReader.showModal();
  fileContent.scrollTop = 0;
  if (file.format === "markdown" || file.format === "text") {
    fileContent.append(fileBody(file));
    return;
  }
  if (file.format === "pdf" || file.format === "image") {
    const loading = document.createElement("p");
    loading.setAttribute("role", "status");
    loading.textContent = "Opening file…";
    fileContent.append(loading);
    fileLoad = new AbortController();
    const { signal } = fileLoad;
    void import("./file-media").then(({ openMedia }) => {
      if (!signal.aborted) return openMedia(fileContent, file, context, signal);
    }).catch(() => {
      if (!signal.aborted) fileContent.textContent = file.format === "pdf"
        ? "This PDF could not be opened." : "This image could not be opened.";
    });
  }
}

async function renderConversation(snapshot: SharedConversation, context: ShareMediaContext) {
  const filesByMessage = new Map<number, SharedConversationFile[]>();
  const groups: FileCardGroup[] = [];
  const standaloneIndex = snapshot.messages.length;
  for (const file of snapshot.files ?? []) {
    const index = file.messageIndex ?? standaloneIndex;
    const group = filesByMessage.get(index) ?? [];
    group.push(file);
    filesByMessage.set(index, group);
  }
  const fileCards = (files: SharedConversationFile[]) => {
    const element = document.createElement("div");
    element.className = "file-cards";
    groups.push({ element, files });
    return element;
  };
  const transcript: HTMLElement[] = snapshot.messages.map((message, index) => {
    const article = document.createElement("article");
    article.className = message.role;
    const heading = document.createElement("h2");
    heading.textContent = message.role === "user" ? "User" : "Assistant";
    const body = document.createElement("div");
    body.className = "message";
    body.append(render(fromMarkdown(message.text)));
    article.append(heading);
    const files = filesByMessage.get(index);
    if (files) article.append(fileCards(files));
    article.append(body);
    return article;
  });
  const standalone = filesByMessage.get(standaloneIndex);
  if (standalone) transcript.push(fileCards(standalone));
  const mountFileCards = groups.length ? (await import("./file-cards")).mountFileCards : undefined;
  messages.replaceChildren(...transcript);
  unmountFileCards = mountFileCards?.(groups, (file) => openFile(file, context));
}

async function open(usePageSnapshot = false) {
  const id = location.pathname.split("/").at(-1) ?? "";
  const key = location.hash.slice(1);
  if (!CONVERSATION_SHARE_ID.test(id) || !CONVERSATION_SHARE_TOKEN.test(key)) {
    status.textContent = "This link is incomplete. Ask for the full share link.";
    return;
  }
  try {
    const pageSnapshot = usePageSnapshot ? document.getElementById("shared-snapshot")?.textContent : undefined;
    let encrypted: EncryptedConversationShare | null;
    if (pageSnapshot) {
      encrypted = JSON.parse(pageSnapshot) as EncryptedConversationShare | null;
    } else {
      const response = await fetch(`/v1/shared-conversations/${id}`, { cache: "no-store", credentials: "omit" });
      if (!response.ok && response.status !== 404) throw new Error("Conversation request failed");
      encrypted = response.status === 404 ? null : await response.json() as EncryptedConversationShare;
    }
    if (!encrypted) {
      status.textContent = "This share link has expired or was turned off.";
      return;
    }
    const mediaSize = encrypted.media?.byteSize ?? 0;
    if (encrypted.version !== CONVERSATION_SHARE_VERSION || !Number.isSafeInteger(encrypted.expiresAt) ||
        !Number.isSafeInteger(mediaSize) || mediaSize < 0 || mediaSize > CONVERSATION_SHARE_MAX_MEDIA_CIPHERTEXT_BYTES ||
        typeof encrypted.ciphertext !== "string" || encrypted.ciphertext.length > Math.ceil((CONVERSATION_SHARE_MAX_BYTES + 16) * 4 / 3) ||
        typeof encrypted.nonce !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(encrypted.nonce)) {
      throw new Error("Invalid encrypted conversation");
    }
    const cryptoKey = await crypto.subtle.importKey("raw", decode(key), "AES-GCM", false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: decode(encrypted.nonce), additionalData: conversationShareBinding(id, encrypted.expiresAt),
    }, cryptoKey, decode(encrypted.ciphertext));
    if (plaintext.byteLength > CONVERSATION_SHARE_MAX_BYTES) throw new Error("Conversation too large");
    const snapshot = readConversation(new TextDecoder("utf-8", { fatal: true }).decode(plaintext), mediaSize);
    await renderConversation(snapshot, { id, key: cryptoKey, expiresAt: encrypted.expiresAt });
    title.textContent = snapshot.title;
    title.title = snapshot.title;
    conversation.hidden = false;
    status.hidden = true;
  } catch {
    status.textContent = "This conversation could not be opened. Check the link and try again.";
  }
}

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    if (fileReader.open) fileReader.close();
    clearFile();
    conversation.hidden = true;
    unmountFileCards?.();
    unmountFileCards = undefined;
    messages.replaceChildren();
    title.textContent = defaultTitle;
    title.removeAttribute("title");
    status.textContent = "Opening conversation…";
    status.hidden = false;
    void open();
  }
});
window.addEventListener("pagehide", () => {
  if (fileReader.open) fileReader.close();
  clearFile();
});
void open(true);
