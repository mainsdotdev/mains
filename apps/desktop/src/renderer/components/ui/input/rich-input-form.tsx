import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownComponents } from "@/components/markdown-components";
import { Box, Close, FileIconComponent, Sparkles } from "@/components/ui/icons";
import { applySignedSrc } from "@/lib/local-image-url";
import { useIsMobile, isWeb } from "@/lib/platform";
import Text from "../text";

const sparklesIconMarkup = renderToStaticMarkup(<Sparkles className="size-3.5 shrink-0" />);
const pluginIconMarkup = renderToStaticMarkup(<Box className="size-3.5 shrink-0" />);

export interface RichSkillChipData {
  /** Caller-owned artwork; the editor stays independent of feature components. */
  icon?: ReactNode;
  iconSize?: "sm" | "md";
  /** Caller-owned text color, including any theme-dependent CSS. */
  textColor?: string;
  name: string;
  /** Whether this mention has a destination supplied by the caller. */
  clickable?: boolean;
  displayName?: string;
  iconSmall?: string;
  iconLarge?: string;
  brandColor?: string;
  scope?: string;
  /** Serialized prompt token. Mac apps use @Name; skills use $name. */
  token?: string;
}

export interface RichFileChipData {
  /** Unique path used as chip identity and serialized as `@<path>`. */
  path: string;
  /** Short label rendered inside the chip. */
  basename: string;
  /** Render a folder icon while keeping the same path-token semantics. */
  isDirectory?: boolean;
  clickable?: boolean;
}

export interface RichCodeChipData {
  /** Unique key used as chip identity and serialized as `@<key>` (`<path>#L<start>-<end>`). */
  key: string;
  /** Source file to open when this selection is activated. */
  filePath?: string;
  /** Basename used to pick the file-type icon. */
  fileName: string;
  /** Short label rendered inside the chip (`file.ts:19-24`). */
  label: string;
}

export type RichTriggerChar = "/" | "@" | "#" | "$";

export interface RichInputFormHandle {
  /** Optionally place the caret at the end when acquiring focus; retain an active editor's selection. */
  focus: (options?: { caret?: "end" }) => void;
  /** Replace a leading "<trigger><filter>" token at the caret with an inline skill chip + trailing space. */
  replaceTokenWithSkillChip: (
    triggerChar: "$" | "@" | "/",
    skill: RichSkillChipData,
    appendIfNoToken?: boolean,
  ) => boolean;
  /** Replace a leading "<trigger><filter>" token at the caret with an inline file chip + trailing space. Returns false if the caret was not in a text node (e.g. after focus moved to a dropdown) — caller should fall back to rewriting the query string with `@<path> ` so the sync effect can rebuild the chip. */
  replaceTokenWithFileChip: (
    triggerChar: "@" | "/",
    file: RichFileChipData,
  ) => boolean;
  /** Replace a leading "<trigger><filter>" token at the caret with the given plain-text replacement. Returns false if the caret was not in a text node (e.g. after focus moved to a dropdown). */
  replaceTokenWithText: (triggerChar: RichTriggerChar, replacement: string) => boolean;
  /** The query split around the selection, or null when the selection is elsewhere or cuts through Markdown. */
  splitAtSelection: () => { before: string; after: string } | null;
}

interface RichInputFormProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  /**
   * While true, Enter neither submits nor inserts a line — the text stays put,
   * as it does when the toolbar's send button has become Stop.
   */
  submitDisabled?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onSkillChipsChange?: (names: string[]) => void;
  onFileChipsChange?: (paths: string[]) => void;
  onCodeChipsChange?: (keys: string[]) => void;
  onSkillChipClick?: (name: string) => void;
  onFileChipClick?: (path: string) => void;
  /** Fires whenever the caret moves or content changes; receives visible text up to the caret, with chips treated as boundaries. */
  onCaretContextChange?: (textBeforeCaret: string) => void;
  /** Return true when pasted files were added as attachments. */
  onPasteFiles?: (files: File[]) => boolean;
  /**
   * ↑ was pressed at the start of the query (or the end of a single line), or ↓ at
   * its end. Return the query to show instead, or null to leave the key to the editor.
   */
  onRecall?: (direction: "older" | "newer") => string | null;
  placeholder?: string;
  placeholderTone?: "faint" | "subtle";
  placeholderIcon?: ReactNode;
  focusShortcutLabel?: string;
  compact?: boolean;
  dense?: boolean;
  /** Maps serialized token → display data so selected skills and apps survive external query changes. */
  skillChipMap?: ReadonlyMap<string, RichSkillChipData>;
  /** Maps file path → display data so `@<path>` tokens can be rebuilt as chips when query changes externally. */
  fileChipMap?: ReadonlyMap<string, RichFileChipData>;
  /** Maps code-selection key → display data so `@<path>#L<range>` tokens can be rebuilt as chips when query changes externally. */
  codeChipMap?: ReadonlyMap<string, RichCodeChipData>;
}

const CHIP_ATTR = "data-skill-chip";
const CHIP_NAME_ATTR = "data-skill-name";
const CHIP_TOKEN_ATTR = "data-skill-token";
const FILE_CHIP_ATTR = "data-file-chip";
const FILE_PATH_ATTR = "data-file-path";
const CODE_CHIP_ATTR = "data-code-chip";
const CODE_KEY_ATTR = "data-code-key";
const CHIP_KEY_SEP = "";
const CHIP_LABEL_ATTR = "data-chip-label";
const CHIP_ICON_ATTR = "data-chip-icon";
const CHIP_CLICKABLE_ATTR = "data-chip-clickable";
const CHIP_REMOVE_ATTR = "data-chip-remove";
const MENTION_CHIP_SELECTOR = `[${CHIP_ATTR}], [${FILE_CHIP_ATTR}], [${CODE_CHIP_ATTR}]`;

const chipRemoveMarkup = renderToStaticMarkup(
  <Close aria-hidden="true" className="pointer-events-none size-3.5" />,
);

const composerMarkdownComponents: Components = {
  ...markdownComponents,
  // Reading-mode links trigger navigation. Inside a contenteditable they must
  // remain editable text while retaining enough metadata to serialize back.
  a: ({ href, children }) => (
    <span
      data-markdown-link={href ?? ""}
      className="text-primary-600 underline dark:text-primary-400"
    >
      {children}
    </span>
  ),
  // Do not initiate a network request merely because Markdown was pasted.
  img: ({ src, alt }) => (
    <span
      data-markdown-image-src={typeof src === "string" ? src : ""}
      data-markdown-image-alt={alt ?? ""}
      className="inline-flex rounded-lg bg-primary-200/40 px-2 py-1 text-s text-primary-600 dark:bg-primary/10 dark:text-primary-400"
    >
      {alt?.trim() || "Image"}
    </span>
  ),
};

function looksLikeMarkdownSource(text: string): boolean {
  return (
    /(^|\n)\s*(?:#{1,6}\s|\x60{3}|~~~|>\s|[-*+]\s|\d+\.\s|\|.+\|\s*$)/m.test(
      text,
    ) ||
    /(?:\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|__[^_\n]+__|!?\[[^\]\n]+\]\([^)]+\))/.test(
      text,
    )
  );
}

function buildMarkdownFragment(text: string): DocumentFragment {
  const markup = renderToStaticMarkup(
    <ReactMarkdown
      components={composerMarkdownComponents}
      remarkPlugins={[remarkGfm]}
    >
      {text}
    </ReactMarkdown>,
  );
  const template = document.createElement("template");
  template.innerHTML = markup;
  removeRendererWhitespace(template.content);
  // A caret just after a list/pre/heading can be pulled back into its last
  // formatted node by the browser. Give continued typing an ordinary line.
  const continuation = document.createElement("div");
  continuation.appendChild(document.createElement("br"));
  template.content.appendChild(continuation);
  return template.content;
}

const MARKDOWN_BLOCK_TAGS = new Set([
  "BLOCKQUOTE",
  "DIV",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "OL",
  "P",
  "PRE",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

/**
 * React's static renderer inserts formatting newlines between block elements.
 * The composer intentionally preserves whitespace for ordinary text, so those
 * implementation-only text nodes would otherwise become visible blank lines.
 */
function removeRendererWhitespace(fragment: DocumentFragment) {
  const containers: ParentNode[] = [
    fragment,
    ...Array.from(fragment.querySelectorAll("*")),
  ];
  for (const container of containers) {
    const containsMarkdownBlocks =
      container === fragment ||
      Array.from(container.children).some((child) =>
        MARKDOWN_BLOCK_TAGS.has(child.tagName),
      );
    if (!containsMarkdownBlocks) continue;

    for (const child of Array.from(container.childNodes)) {
      if (
        child.nodeType === Node.TEXT_NODE &&
        /^\s+$/.test(child.textContent ?? "") &&
        /[\r\n]/.test(child.textContent ?? "")
      ) {
        container.removeChild(child);
      }
    }
  }
}

function createChipIconSlot(label: string): { iconSlot: HTMLSpanElement; glyph: HTMLSpanElement } {
  const iconSlot = document.createElement("span");
  iconSlot.className = "relative inline-flex size-3.5 shrink-0 items-center justify-center";

  const glyph = document.createElement("span");
  glyph.setAttribute(CHIP_ICON_ATTR, "true");
  glyph.setAttribute("aria-hidden", "true");
  glyph.className =
    "inline-flex size-full items-center justify-center overflow-hidden rounded-sm transition-opacity group-hover/chip:opacity-0 [@media(hover:none)]:opacity-0";
  iconSlot.appendChild(glyph);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.tabIndex = -1;
  remove.draggable = false;
  remove.setAttribute(CHIP_REMOVE_ATTR, "true");
  remove.setAttribute("aria-label", `Remove ${label}`);
  remove.className =
    "absolute inset-0 inline-flex cursor-pointer items-center justify-center rounded-sm text-current opacity-0 pointer-events-none transition-opacity group-hover/chip:opacity-100 group-hover/chip:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto";
  remove.innerHTML = chipRemoveMarkup;
  iconSlot.appendChild(remove);

  return { iconSlot, glyph };
}

function appendChipLabel(chip: HTMLElement, labelText: string) {
  const label = document.createElement("span");
  label.setAttribute(CHIP_LABEL_ATTR, "true");
  label.className = "leading-none";
  label.textContent = labelText;
  chip.appendChild(label);
}

function buildChip(skill: RichSkillChipData): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(CHIP_ATTR, "true");
  chip.setAttribute(CHIP_NAME_ATTR, skill.name);
  chip.setAttribute(CHIP_TOKEN_ATTR, skill.token ?? `$${skill.name}`);
  chip.contentEditable = "false";
  // Match the editor’s 20px text line without adding vertical or horizontal margins.
  // A taller inline box shifts the attachment/send controls in compact composers.
  chip.className =
    "group/chip inline-flex align-bottom items-center gap-1 h-5 rounded-lg text-s font-medium leading-none select-none " +
    " text-accent hover:decoration-dotted hover:underline " +
    " cursor-default";
  if (skill.textColor) {
    chip.style.setProperty("--chip-text-color", skill.textColor);
    chip.style.color = "var(--chip-text-color)";
  } else if (skill.brandColor) {
    chip.style.color = `color-mix(in srgb, ${skill.brandColor} 60%, var(--color-primary))`;
  }

  const labelText = skill.displayName || skill.name;
  // Icon slot is always present (even as an empty 14×14 spacer) so chip width/height stay stable.
  const { iconSlot, glyph } = createChipIconSlot(labelText);
  const iconPath = skill.iconLarge || skill.iconSmall;
  const fallbackIconMarkup = ["plugin", "mac", "mac_app", "computer"].includes((skill.scope || "").toLowerCase()) ? pluginIconMarkup : sparklesIconMarkup;
  if (skill.icon) {
    if (skill.iconSize === "md") iconSlot.classList.replace("size-3.5", "size-5");
    glyph.innerHTML = renderToStaticMarkup(<>{skill.icon}</>);
  } else if (iconPath) {
    const img = document.createElement("img");
    img.alt = "";
    img.className = "size-full object-contain";
    if (skill.brandColor) {
      img.style.backgroundColor = skill.brandColor;
    }
    img.draggable = false;
    img.onerror = () => {
      // Keep the context type recognizable when supplied artwork is unavailable.
      glyph.innerHTML = fallbackIconMarkup;
    };
    glyph.appendChild(img);
    applySignedSrc(img, iconPath);
  } else {
    glyph.innerHTML = fallbackIconMarkup;
  }
  chip.appendChild(iconSlot);
  appendChipLabel(chip, labelText);

  if (skill.clickable) makeChipLink(chip);

  return chip;
}

function makeChipLink(chip: HTMLSpanElement) {
  const label = chip.querySelector(`[${CHIP_LABEL_ATTR}]`);
  const link = label instanceof HTMLElement ? label : chip;
  link.setAttribute("role", "link");
  link.tabIndex = 0;
  chip.setAttribute(CHIP_CLICKABLE_ATTR, "true");
  chip.classList.replace("cursor-default", "cursor-pointer");
  link.classList.add("rounded-sm", "focus-visible:outline", "focus-visible:outline-accent");
}

const fileIconMarkupCache = new Map<string, string>();

function getFileIconMarkup(basename: string, isDirectory = false): string {
  const cacheKey = `${isDirectory ? "directory" : "file"}:${basename}`;
  const cached = fileIconMarkupCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const dotIdx = basename.lastIndexOf(".");
  const extension = dotIdx > 0 && dotIdx < basename.length - 1 ? basename.slice(dotIdx + 1) : undefined;
  const markup = renderToStaticMarkup(
    <FileIconComponent
      extension={extension}
      fileName={basename}
      isDirectory={isDirectory}
      className="size-3.5"
    />,
  );
  fileIconMarkupCache.set(cacheKey, markup);
  return markup;
}

function buildFileChip(file: RichFileChipData): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(FILE_CHIP_ATTR, "true");
  chip.setAttribute(FILE_PATH_ATTR, file.path);
  chip.contentEditable = "false";
  chip.title = file.path;
  chip.className =
    "group/chip inline-flex align-bottom items-center gap-1 h-5 text-accent hover:decoration-dotted hover:underline rounded-lg text-s font-medium leading-none select-none " +
    "  cursor-default";

  const { iconSlot, glyph } = createChipIconSlot(file.basename);
  glyph.innerHTML = getFileIconMarkup(file.basename, file.isDirectory);
  chip.appendChild(iconSlot);
  appendChipLabel(chip, file.basename);

  if (file.clickable && !file.isDirectory) makeChipLink(chip);

  return chip;
}

function buildCodeChip(code: RichCodeChipData): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(CODE_CHIP_ATTR, "true");
  chip.setAttribute(CODE_KEY_ATTR, code.key);
  if (code.filePath) chip.setAttribute(FILE_PATH_ATTR, code.filePath);
  chip.contentEditable = "false";
  chip.title = code.key;
  chip.className =
    "group/chip inline-flex align-bottom items-center gap-1 h-5 text-accent hover:underline rounded-lg text-s font-medium leading-none select-none " +
    " text-accent hover:decoration-dotted hover:underline cursor-default";

  const { iconSlot, glyph } = createChipIconSlot(code.label);
  glyph.innerHTML = getFileIconMarkup(code.fileName);
  chip.appendChild(iconSlot);
  appendChipLabel(chip, code.label);

  if (code.filePath) makeChipLink(chip);

  return chip;
}

/**
 * The last node in document order inside `root` — used to spot the filler `<br>` browsers
 * leave behind in an emptied contenteditable so it does not serialize as a real newline.
 */
function lastLeaf(root: HTMLElement): Node | null {
  let node: Node | null = root.lastChild;
  if (!node) return null;
  while (node.lastChild) node = node.lastChild;
  return node;
}

function serializeChildren(node: Node, filler: Node | null): string {
  let out = "";
  for (const child of Array.from(node.childNodes)) {
    if (
      child instanceof HTMLElement &&
      child.tagName === "DIV" &&
      out.length > 0 &&
      !out.endsWith("\n")
    ) {
      out += "\n";
    }
    out += serializeEditorNode(child, filler);
  }
  return out;
}

function serializeTable(table: HTMLTableElement, filler: Node | null): string {
  const rows = Array.from(table.rows);
  if (rows.length === 0) return "";
  const row = (cells: HTMLCollectionOf<HTMLTableCellElement>) =>
    "| " +
    Array.from(cells)
      .map((cell) =>
        serializeChildren(cell, filler)
          .trim()
          .replace(/\|/g, "\\|")
          .replace(/\n+/g, "<br>"),
      )
      .join(" | ") +
    " |";
  const header = rows[0];
  const separator =
    "| " + Array.from(header.cells, () => "---").join(" | ") + " |";
  return [row(header.cells), separator, ...rows.slice(1).map((r) => row(r.cells))].join(
    "\n",
  );
}

function serializeList(
  list: HTMLOListElement | HTMLUListElement,
  filler: Node | null,
): string {
  const ordered = list.tagName === "OL";
  const start = ordered ? Number(list.getAttribute("start") ?? "1") : 1;
  const items = Array.from(list.children).filter(
    (child): child is HTMLLIElement => child.tagName === "LI",
  );

  return items
    .map((item, index) => {
      const nested = Array.from(item.children).filter(
        (child) => child.tagName === "UL" || child.tagName === "OL",
      );
      let content = Array.from(item.childNodes)
        .filter((child) => !nested.includes(child as Element))
        .map((child) => serializeEditorNode(child, filler))
        .join("")
        .trim()
        .replace(/\n{2,}/g, "\n");
      const marker = ordered ? String(start + index) + ". " : "- ";
      content = content.replace(/\n/g, "\n" + " ".repeat(marker.length));
      let output = marker + content;
      for (const child of nested) {
        const nestedText = serializeEditorNode(child, filler).trimEnd();
        output +=
          "\n" +
          nestedText
            .split("\n")
            .map((line) => "  " + line)
            .join("\n");
      }
      return output;
    })
    .join("\n");
}

function serializeEditorNode(node: Node, filler: Node | null): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof HTMLElement)) {
    return serializeChildren(node, filler);
  }

  if (node.getAttribute(CHIP_ATTR) === "true") {
    return node.getAttribute(CHIP_TOKEN_ATTR) ?? "$" + (node.getAttribute(CHIP_NAME_ATTR) ?? "");
  }
  if (node.getAttribute(FILE_CHIP_ATTR) === "true") {
    return "@" + (node.getAttribute(FILE_PATH_ATTR) ?? "");
  }
  if (node.getAttribute(CODE_CHIP_ATTR) === "true") {
    return "@" + (node.getAttribute(CODE_KEY_ATTR) ?? "");
  }

  const children = () => serializeChildren(node, filler);
  switch (node.tagName) {
    case "BR":
      return node === filler ? "" : "\n";
    case "P":
      return children() + "\n\n";
    case "H1":
    case "H2":
    case "H3":
    case "H4":
    case "H5":
    case "H6": {
      const level = Number(node.tagName.slice(1));
      return "#".repeat(level) + " " + children() + "\n\n";
    }
    case "STRONG":
    case "B":
      return "**" + children() + "**";
    case "EM":
    case "I":
      return "*" + children() + "*";
    case "S":
    case "DEL":
      return "~~" + children() + "~~";
    case "CODE": {
      if (node.parentElement?.tagName === "PRE") return node.textContent ?? "";
      const value = node.textContent ?? "";
      const tick = String.fromCharCode(96);
      const longestRun = Math.max(
        0,
        ...(value.match(/\x60+/g) ?? []).map((run) => run.length),
      );
      const fence = tick.repeat(Math.max(1, longestRun + 1));
      return fence + value + fence;
    }
    case "PRE": {
      const code = node.querySelector("code");
      const value = code?.textContent ?? node.textContent ?? "";
      const language =
        code?.className.match(/(?:^|\s)language-([^\s]+)/)?.[1] ?? "";
      const tick = String.fromCharCode(96);
      const longestRun = Math.max(
        0,
        ...(value.match(/\x60{3,}/g) ?? []).map((run) => run.length),
      );
      const fence = tick.repeat(Math.max(3, longestRun + 1));
      return (
        fence +
        language +
        "\n" +
        value.replace(/\n$/, "") +
        "\n" +
        fence +
        "\n\n"
      );
    }
    case "UL":
    case "OL":
      return (
        serializeList(node as HTMLUListElement | HTMLOListElement, filler) +
        "\n\n"
      );
    case "BLOCKQUOTE": {
      const value = children().trim();
      return (
        value
          .split("\n")
          .map((line) => "> " + line)
          .join("\n") + "\n\n"
      );
    }
    case "TABLE":
      return serializeTable(node as HTMLTableElement, filler) + "\n\n";
    case "A": {
      const href = node.getAttribute("href") ?? "";
      return "[" + children() + "](" + href + ")";
    }
    case "HR":
      return "---\n\n";
    case "IMG": {
      const src = node.getAttribute("src") ?? "";
      const alt = node.getAttribute("alt") ?? "";
      return "![" + alt + "](" + src + ")";
    }
    case "INPUT":
      return node.getAttribute("type") === "checkbox"
        ? node.hasAttribute("checked")
          ? "[x] "
          : "[ ] "
        : "";
    case "SPAN": {
      const href = node.getAttribute("data-markdown-link");
      if (href !== null) return "[" + children() + "](" + href + ")";
      const imageSrc = node.getAttribute("data-markdown-image-src");
      if (imageSrc !== null) {
        const alt = node.getAttribute("data-markdown-image-alt") ?? "";
        return "![" + alt + "](" + imageSrc + ")";
      }
      return children();
    }
    default:
      return children();
  }
}

/**
 * Serialize editable rich Markdown back to the source text sent to providers.
 * Composer chips keep their established token forms.
 */
function serializeRoot(root: HTMLElement): string {
  // Deleting the last character leaves a filler BR behind; counting it as a
  // newline would keep the editor permanently non-empty.
  return serializeChildren(root, lastLeaf(root));
}

function splitAtSelection(root: HTMLElement): { before: string; after: string } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const serialize = (edge: "before" | "after") => {
    const part = document.createRange();
    part.selectNodeContents(root);
    if (edge === "before") part.setEnd(range.startContainer, range.startOffset);
    else part.setStart(range.endContainer, range.endOffset);
    const copy = document.createElement("div");
    copy.appendChild(part.cloneContents());
    return serializeChildren(copy, edge === "after" ? lastLeaf(copy) : null);
  };
  const before = serialize("before");
  const after = serialize("after");
  // Half of a formatted block serializes differently from the whole one.
  const query = serializeRoot(root);
  return query.startsWith(before) && query.endsWith(after) && before.length + after.length <= query.length &&
    (!range.collapsed || before.length + after.length === query.length) ? { before, after } : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rebuildContent(
  root: HTMLElement,
  text: string,
  skillChipMap?: ReadonlyMap<string, RichSkillChipData>,
  fileChipMap?: ReadonlyMap<string, RichFileChipData>,
  codeChipMap?: ReadonlyMap<string, RichCodeChipData>,
) {
  while (root.firstChild) root.removeChild(root.firstChild);
  if (text.length === 0) return;
  root.appendChild(
    looksLikeMarkdownSource(text)
      ? buildMarkdownFragment(text)
      : document.createTextNode(text),
  );

  const skillTokens =
    skillChipMap && skillChipMap.size > 0
      ? Array.from(skillChipMap.keys()).sort((a, b) => b.length - a.length)
      : [];
  const filePaths =
    fileChipMap && fileChipMap.size > 0
      ? Array.from(fileChipMap.keys()).sort((a, b) => b.length - a.length)
      : [];
  const codeKeys =
    codeChipMap && codeChipMap.size > 0
      ? Array.from(codeChipMap.keys()).sort((a, b) => b.length - a.length)
      : [];

  if (skillTokens.length === 0 && filePaths.length === 0 && codeKeys.length === 0) {
    return;
  }

  // Longer paths sorted first so `@src/foo.tsx.bak` wins over `@src/foo.tsx` when both are present.
  const parts: string[] = [];
  const selectedSkills = skillTokens.filter((token) => token.startsWith("$"));
  const selectedApps = skillTokens.filter((token) => token.startsWith("@"));
  if (selectedSkills.length > 0) {
    parts.push(`(?<skill>${selectedSkills.map(escapeRegExp).join("|")})(?![\\w-])`);
  }
  if (selectedApps.length > 0) {
    parts.push(`(?<app>${selectedApps.map(escapeRegExp).join("|")})(?![\\w/-]|\\.[\\w./-])`);
  }
  // Code keys (`<path>#L<range>`) go before file paths: both start with `@` and a
  // code key extends a path, so the file alternative would otherwise win at `@path`.
  if (codeKeys.length > 0) {
    parts.push(`@(?<code>${codeKeys.map(escapeRegExp).join("|")})(?![\\w-])`);
  }
  if (filePaths.length > 0) {
    // Negative lookahead allows path chars (`.`, `/`, `-`, `_`, word) so we don't partial-match a longer path.
    parts.push(`@(?<file>${filePaths.map(escapeRegExp).join("|")})(?![\\w./-])`);
  }
  // Unsupported or stale token keys must never create an empty global regex.
  if (parts.length === 0) return;
  const re = new RegExp(parts.join("|"), "g");

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) textNodes.push(current as Text);

  for (const textNode of textNodes) {
    if (textNode.parentElement?.closest("code, [data-markdown-link]")) continue;
    const value = textNode.data;
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let matched = false;
    let match: RegExpExecArray | null;
    re.lastIndex = 0;

    while ((match = re.exec(value)) !== null) {
      matched = true;
      if (match.index > lastIndex) {
        fragment.appendChild(
          document.createTextNode(value.slice(lastIndex, match.index)),
        );
      }
      const skillToken = match.groups?.skill ?? match.groups?.app;
      const filePath = match.groups?.file;
      const codeKey = match.groups?.code;
      if (skillToken) {
        const data = skillChipMap!.get(skillToken);
        fragment.appendChild(
          data ? buildChip(data) : document.createTextNode(match[0]),
        );
      } else if (codeKey) {
        const data = codeChipMap!.get(codeKey);
        fragment.appendChild(
          data ? buildCodeChip(data) : document.createTextNode(match[0]),
        );
      } else if (filePath) {
        const data = fileChipMap!.get(filePath);
        fragment.appendChild(
          data ? buildFileChip(data) : document.createTextNode(match[0]),
        );
      }
      lastIndex = match.index + match[0].length;
    }

    if (!matched) continue;
    if (lastIndex < value.length) {
      fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
    }
    textNode.replaceWith(fragment);
  }
}

/** Find a raw mention that became eligible for a chip after context arrived. */
function hasUnrenderedContextToken(
  root: HTMLElement,
  fileChipMap?: ReadonlyMap<string, RichFileChipData>,
  skillChipMap?: ReadonlyMap<string, RichSkillChipData>,
): boolean {
  const tokens = [
    ...Array.from(fileChipMap?.keys() ?? [], path => `${escapeRegExp(`@${path}`)}(?![\\w./#-])`),
    ...Array.from(skillChipMap?.keys() ?? [])
      .filter(key => key.startsWith("@") || key.startsWith("$"))
      .map(key => `${escapeRegExp(key)}(?![\\w/#-]|\\.[\\w./-])`),
  ];
  if (!tokens.length) return false;
  const token = new RegExp(tokens.join("|"));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (
      node.parentElement?.closest(
        `code, [data-markdown-link], [${CHIP_ATTR}], [${FILE_CHIP_ATTR}], [${CODE_CHIP_ATTR}]`,
      )
    ) continue;
    if (token.test(node.textContent ?? "")) return true;
  }
  return false;
}

/** Suggestion detection reads the edited text, not Markdown source. In
 * particular, a partially selected block has no closing syntax or newline. */
function caretText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node instanceof HTMLElement) {
    if (node.matches(`[${CHIP_ATTR}], [${FILE_CHIP_ATTR}], [${CODE_CHIP_ATTR}], code, [data-markdown-link], [data-markdown-image-src]`)) {
      return " ";
    }
    if (node.tagName === "BR") return "\n";
  }
  let text = "";
  let previousWasBlock = false;
  for (const child of Array.from(node.childNodes)) {
    const isBlock = child instanceof HTMLElement && MARKDOWN_BLOCK_TAGS.has(child.tagName);
    if ((isBlock || previousWasBlock) && text && !text.endsWith("\n")) text += "\n";
    text += caretText(child);
    previousWasBlock = isBlock;
  }
  return text;
}

function getTextBeforeCaret(root: HTMLElement): string | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.endContainer)) return null;
  const caretElement = range.endContainer instanceof Element
    ? range.endContainer : range.endContainer.parentElement;
  if (caretElement?.closest("code, [data-markdown-link], [data-markdown-image-src]")) return "";
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(range.endContainer, range.endOffset);
  // A completed chip serializes to its @/$ token for the prompt, but it is a
  // boundary for suggestion detection. Otherwise moving the caret beside a
  // file chip turns its absolute path back into an active @ search.
  return caretText(before.cloneContents());
}

/** Nothing visible separates the caret from that end of the editor. */
function isCaretAtEdge(root: HTMLElement, edge: "start" | "end"): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return false;
  const caret = selection.getRangeAt(0);
  if (!root.contains(caret.startContainer)) return false;
  const rest = document.createRange();
  rest.selectNodeContents(root);
  if (edge === "start") rest.setEnd(caret.startContainer, caret.startOffset);
  else rest.setStart(caret.startContainer, caret.startOffset);
  const text = caretText(rest.cloneContents());
  // The browser's filler break and the line after Markdown are not content.
  return text === "" || (edge === "end" && text === "\n" && lastLeaf(root) instanceof HTMLBRElement);
}

/**
 * Find the most recent `triggerChar` before the caret and replace [trigger..caret] with
 * either a chip + trailing space, or a plain-text replacement. Returns true on success.
 */
function replaceTokenAtCaret(
  root: HTMLElement,
  triggerChar: string,
  replacement: { kind: "text"; value: string } | { kind: "chip"; chip: HTMLElement },
): boolean {
  root.focus();
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.endContainer)) return false;
  const node = range.endContainer;
  if (node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent ?? "";
  const offset = range.endOffset;
  const before = text.slice(0, offset);
  const triggerIdx = before.lastIndexOf(triggerChar);
  if (triggerIdx < 0) return false;

  const tokenRange = document.createRange();
  tokenRange.setStart(node, triggerIdx);
  tokenRange.setEnd(node, offset);
  tokenRange.deleteContents();

  if (replacement.kind === "text") {
    const txt = document.createTextNode(replacement.value);
    tokenRange.insertNode(txt);
    const after = document.createRange();
    after.setStartAfter(txt);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  } else {
    const space = document.createTextNode(" ");
    tokenRange.insertNode(space);
    tokenRange.insertNode(replacement.chip);
    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }
  return true;
}

function collectChipNames(root: HTMLElement): string[] {
  const names: string[] = [];
  for (const el of Array.from(root.querySelectorAll(`[${CHIP_ATTR}="true"]`))) {
    const name = el.getAttribute(CHIP_NAME_ATTR);
    if (name) names.push(name);
  }
  return names;
}

function collectFileChipPaths(root: HTMLElement): string[] {
  const paths: string[] = [];
  for (const el of Array.from(root.querySelectorAll(`[${FILE_CHIP_ATTR}="true"]`))) {
    const p = el.getAttribute(FILE_PATH_ATTR);
    if (p) paths.push(p);
  }
  return paths;
}

function collectCodeChipKeys(root: HTMLElement): string[] {
  const keys: string[] = [];
  for (const el of Array.from(root.querySelectorAll(`[${CODE_CHIP_ATTR}="true"]`))) {
    const k = el.getAttribute(CODE_KEY_ATTR);
    if (k) keys.push(k);
  }
  return keys;
}

function childIndex(node: Node): number {
  const parent = node.parentNode;
  if (!parent) return 0;
  return Array.prototype.indexOf.call(parent.childNodes, node);
}

function asText(node: Node | null): Text | null {
  return node?.nodeType === Node.TEXT_NODE ? (node as Text) : null;
}

/** Drop the chip and one neighboring separator space, then leave the caret where it stood. */
function removeMentionChip(chip: HTMLElement, root: HTMLElement) {
  const parent = chip.parentNode;
  if (!parent) return;
  const next = chip.nextSibling;
  const previous = chip.previousSibling;
  chip.remove();

  const nextText = asText(next);
  const previousText = asText(previous);
  if (nextText?.isConnected && nextText.data.startsWith(" ")) {
    nextText.deleteData(0, 1);
  } else if (previousText?.isConnected && previousText.data.endsWith(" ")) {
    previousText.deleteData(previousText.data.length - 1, 1);
  }

  root.focus();
  const range = document.createRange();
  if (nextText?.isConnected) {
    range.setStart(nextText, 0);
  } else if (next?.parentNode) {
    range.setStart(next.parentNode, childIndex(next));
  } else if (previousText?.isConnected) {
    range.setStart(previousText, previousText.data.length);
  } else if (previous?.parentNode) {
    range.setStart(previous.parentNode, childIndex(previous) + 1);
  } else if (parent.isConnected) {
    range.setStart(parent, parent.childNodes.length);
  } else {
    placeCaretAtEnd(root);
    return;
  }
  range.collapse(true);
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

export const RichInputForm = forwardRef<RichInputFormHandle, RichInputFormProps>(
  function RichInputForm(
    {
      query,
      onQueryChange,
      onSubmit,
      submitDisabled = false,
      disabled = false,
      ariaLabel = "Workspace prompt input",
      onSkillChipsChange,
      onFileChipsChange,
      onCodeChipsChange,
      onSkillChipClick,
      onFileChipClick,
      onCaretContextChange,
      onPasteFiles,
      onRecall,
      placeholder,
      placeholderTone = "faint",
      placeholderIcon,
      focusShortcutLabel,
      compact = false,
      dense = false,
      skillChipMap,
      fileChipMap,
      codeChipMap,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const [isEmpty, setIsEmpty] = useState(query.length === 0);
    // The focus hint is keyboard-only — useless (and overlaps the placeholder)
    // on touch/mobile and in the browser.
    const showFocusHint = !useIsMobile() && !isWeb;
    // Sentinel that no real query string can equal — forces an initial DOM rebuild on mount.
    const lastSerializedRef = useRef<string>(" __rif_init__");
    const lastChipsRef = useRef<string>("");
    const lastFileChipsRef = useRef<string>("");
    const lastCodeChipsRef = useRef<string>("");
    const lastFileChipMapRef = useRef(fileChipMap);
    const lastSkillChipMapRef = useRef(skillChipMap);
    // A recalled multi-line query opens at its start: ↑ goes on to the one
    // before it and ↓ moves through its lines.
    const caretAtStartQueryRef = useRef<string | null>(null);

    const fireCaretContext = useCallback(() => {
      if (!onCaretContextChange) return;
      const root = editorRef.current;
      if (!root) return;
      const before = getTextBeforeCaret(root);
      if (before === null) return;
      onCaretContextChange(before);
    }, [onCaretContextChange]);

    // Re-evaluate caret context on caret moves without input (arrow keys, mouse clicks).
    useEffect(() => {
      if (!onCaretContextChange) return;
      const handler = () => {
        const root = editorRef.current;
        if (!root) return;
        if (document.activeElement !== root) return;
        fireCaretContext();
      };
      document.addEventListener("selectionchange", handler);
      return () => document.removeEventListener("selectionchange", handler);
    }, [onCaretContextChange, fireCaretContext]);

    const fireChange = useCallback(() => {
      const root = editorRef.current;
      if (!root) return;
      const text = serializeRoot(root);
      lastSerializedRef.current = text;
      setIsEmpty(text.length === 0);
      if (text !== query) onQueryChange(text);

      if (onSkillChipsChange) {
        const names = collectChipNames(root);
        const key = names.join(CHIP_KEY_SEP);
        if (key !== lastChipsRef.current) {
          lastChipsRef.current = key;
          onSkillChipsChange(names);
        }
      }

      if (onFileChipsChange) {
        const paths = collectFileChipPaths(root);
        const key = paths.join(CHIP_KEY_SEP);
        if (key !== lastFileChipsRef.current) {
          lastFileChipsRef.current = key;
          onFileChipsChange(paths);
        }
      }

      if (onCodeChipsChange) {
        const keys = collectCodeChipKeys(root);
        const key = keys.join(CHIP_KEY_SEP);
        if (key !== lastCodeChipsRef.current) {
          lastCodeChipsRef.current = key;
          onCodeChipsChange(keys);
        }
      }

      fireCaretContext();
    }, [onQueryChange, onSkillChipsChange, onFileChipsChange, onCodeChipsChange, query, fireCaretContext]);

    // Sync external query changes and restore raw mentions when their context arrives later.
    // Typing leaves the query and DOM in lockstep, so ordinary edits do not rebuild the editor.
    useEffect(() => {
      const root = editorRef.current;
      if (!root) return;
      const fileMapChanged = fileChipMap !== lastFileChipMapRef.current;
      const skillMapChanged = skillChipMap !== lastSkillChipMapRef.current;
      lastFileChipMapRef.current = fileChipMap;
      lastSkillChipMapRef.current = skillChipMap;
      if (
        query === lastSerializedRef.current &&
        !((fileMapChanged || skillMapChanged) && hasUnrenderedContextToken(root, fileChipMap, skillChipMap))
      ) {
        if (skillMapChanged) {
          // Avatar data can arrive after a saved draft has already restored its chips.
          // Keep their nodes and the editor selection in place when the tint changes.
          for (const chip of root.querySelectorAll<HTMLElement>(`[${CHIP_ATTR}]`)) {
            const data = skillChipMap?.get(chip.getAttribute(CHIP_TOKEN_ATTR) ?? "");
            if (!data?.textColor || chip.style.getPropertyValue("--chip-text-color") === data.textColor) continue;
            chip.style.setProperty("--chip-text-color", data.textColor);
            chip.style.color = "var(--chip-text-color)";
            const glyph = chip.querySelector(`[${CHIP_ICON_ATTR}]`);
            if (data.icon && glyph) glyph.innerHTML = renderToStaticMarkup(<>{data.icon}</>);
          }
        }
        return;
      }
      rebuildContent(root, query, skillChipMap, fileChipMap, codeChipMap);
      lastSerializedRef.current = query;
      setIsEmpty(query.length === 0);

      const names = collectChipNames(root);
      lastChipsRef.current = names.join(CHIP_KEY_SEP);
      onSkillChipsChange?.(names);

      const paths = collectFileChipPaths(root);
      lastFileChipsRef.current = paths.join(CHIP_KEY_SEP);
      onFileChipsChange?.(paths);

      const codeKeys = collectCodeChipKeys(root);
      lastCodeChipsRef.current = codeKeys.join(CHIP_KEY_SEP);
      onCodeChipsChange?.(codeKeys);

      if (document.activeElement !== root) return;
      if (query === caretAtStartQueryRef.current) window.getSelection()?.collapse(root, 0);
      else placeCaretAtEnd(root);
    }, [query, skillChipMap, fileChipMap, codeChipMap, onSkillChipsChange, onFileChipsChange, onCodeChipsChange]);

    useImperativeHandle(
      ref,
      () => ({
        focus: (options) => {
          const root = editorRef.current;
          if (!root) return;
          const alreadyFocused = document.activeElement === root;
          root.focus();
          if (options?.caret === "end" && !alreadyFocused && document.activeElement === root) {
            placeCaretAtEnd(root);
          }
        },
        replaceTokenWithSkillChip: (triggerChar, skill, appendIfNoToken = true) => {
          const root = editorRef.current;
          if (!root) return false;
          const chip = buildChip(skill);
          if (replaceTokenAtCaret(root, triggerChar, { kind: "chip", chip })) {
            fireChange();
            return true;
          }
          if (!appendIfNoToken) return false;
          // No matching trigger before the caret — insert chip wherever the caret sits, or at end.
          root.focus();
          const sel = window.getSelection();
          if (
            !sel ||
            sel.rangeCount === 0 ||
            !root.contains(sel.getRangeAt(0).endContainer)
          ) {
            root.appendChild(chip);
            root.appendChild(document.createTextNode(" "));
            placeCaretAtEnd(root);
            fireChange();
            return true;
          }
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const space = document.createTextNode(" ");
          range.insertNode(space);
          range.insertNode(chip);
          const after = document.createRange();
          after.setStartAfter(space);
          after.collapse(true);
          sel.removeAllRanges();
          sel.addRange(after);
          fireChange();
          return true;
        },
        replaceTokenWithFileChip: (triggerChar, file) => {
          const root = editorRef.current;
          if (!root) return false;
          const chip = buildFileChip(file);
          if (replaceTokenAtCaret(root, triggerChar, { kind: "chip", chip })) {
            fireChange();
            return true;
          }
          // Caret left the editor (dropdown focus); caller should rewrite the query string instead.
          return false;
        },
        replaceTokenWithText: (triggerChar, replacement) => {
          const root = editorRef.current;
          if (!root) return false;
          const ok = replaceTokenAtCaret(root, triggerChar, { kind: "text", value: replacement });
          if (ok) fireChange();
          return ok;
        },
        splitAtSelection: () => editorRef.current && splitAtSelection(editorRef.current),
      }),
      [fireChange],
    );

    const removeChip = useCallback((target: EventTarget | null): boolean => {
      if (disabled) return false;
      if (!(target instanceof Element)) return false;
      const button = target.closest<HTMLElement>(`[${CHIP_REMOVE_ATTR}]`);
      const root = editorRef.current;
      if (!button || !root?.contains(button)) return false;
      const chip = button.closest<HTMLElement>(MENTION_CHIP_SELECTOR);
      if (!chip) return false;
      removeMentionChip(chip, root);
      fireChange();
      return true;
    }, [disabled, fireChange]);

    const activateChip = useCallback((target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target.closest(`[${CHIP_REMOVE_ATTR}]`)) return false;
      const chip = target.closest<HTMLElement>(MENTION_CHIP_SELECTOR);
      if (!chip || !editorRef.current?.contains(chip) || chip.getAttribute(CHIP_CLICKABLE_ATTR) !== "true") return false;
      const name = chip.getAttribute(CHIP_NAME_ATTR);
      const path = chip.getAttribute(FILE_PATH_ATTR);
      if (name && onSkillChipClick) {
        onSkillChipClick(name);
        return true;
      }
      if (path && onFileChipClick) {
        onFileChipClick(path);
        return true;
      }
      return false;
    }, [onSkillChipClick, onFileChipClick]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (disabled) return;
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if ((e.key === "Enter" || e.key === " ") && activateChip(e.target)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (!submitDisabled) onSubmit();
          return;
        }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        const root = e.currentTarget;
        if (!onRecall || e.target !== root || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
        const older = e.key === "ArrowUp";
        const singleLine = !query.includes("\n");
        if (!(older && isCaretAtEdge(root, "start")) && !((!older || singleLine) && isCaretAtEdge(root, "end"))) return;
        const recalled = onRecall(older ? "older" : "newer");
        if (recalled === null) return;
        e.preventDefault();
        caretAtStartQueryRef.current = older && recalled.includes("\n") ? recalled : null;
      },
      [activateChip, disabled, onRecall, onSubmit, query, submitDisabled],
    );

    const handlePaste = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
      if (disabled) { e.preventDefault(); return; }
      const files = Array.from(e.clipboardData.files ?? []);
      if (files.length === 0) {
        for (const item of Array.from(e.clipboardData.items ?? [])) {
          if (item.kind !== "file") continue;
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0 && onPasteFiles?.(files)) {
        e.preventDefault();
        return;
      }

      e.preventDefault();
      const text = e.clipboardData.getData("text/plain");
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!editorRef.current?.contains(range.commonAncestorContainer)) return;
      range.deleteContents();

      const isMarkdown = looksLikeMarkdownSource(text);
      const fragment = isMarkdown
        ? buildMarkdownFragment(text)
        : document.createDocumentFragment();
      if (!isMarkdown) {
        fragment.appendChild(document.createTextNode(text));
      }
      const lastInsertedNode = fragment.lastChild;
      if (!lastInsertedNode) return;

      range.insertNode(fragment);
      const after = document.createRange();
      if (isMarkdown) after.setStart(lastInsertedNode, 0);
      else after.setStartAfter(lastInsertedNode);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
      fireChange();
    }, [disabled, fireChange, onPasteFiles]);

    return (
      <div className="relative">
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={fireChange}
          onPointerDown={(e) => {
            if (e.button !== 0 || e.pointerType === "touch") return;
            if (!(e.target instanceof Element) || !e.target.closest(`[${CHIP_REMOVE_ATTR}]`)) return;
            // Keep the editor focused so the caret can land where the chip was.
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            if (removeChip(e.target)) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (activateChip(e.target)) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          className={`w-full text-sm outline-none whitespace-pre-wrap wrap-break-word [&>p]:my-2 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 overflow-y-auto noscrollbar dark:text-primary-300 text-primary-700 ${compact
            ? "min-h-8 max-h-40 py-1.5"
            : dense
              ? "min-h-9 max-h-40 rounded-2xl px-5 pt-3"
              : "min-h-12 max-h-80 rounded-2xl pl-5 pr-24 pt-4 pb-1 @max-[480px]/composer:pr-5"}`}
        />
        {isEmpty && placeholder && (
          <Text
            as="div"
            tone={placeholderTone}
            className={`pointer-events-none absolute flex items-start gap-1.5 ${placeholderTone === "faint" ? "opacity-75" : ""} ${compact ? "inset-x-0 top-1.5" : dense ? "left-5 right-5 top-3" : `left-5 top-4 ${showFocusHint ? "right-5 pr-20 @max-[480px]/composer:pr-0" : "right-5"}`}`}
          >
            {placeholderIcon ? (
              <span
                className="mt-0.5 inline-flex size-3.75 shrink-0 items-center justify-center opacity-60"
                aria-hidden
              >
                {placeholderIcon}
              </span>
            ) : null}
            <span className={compact ? "min-w-0 truncate" : "min-w-0 @max-[480px]/composer:line-clamp-2"}>{placeholder}</span>
          </Text>
        )}
        {showFocusHint && focusShortcutLabel && (
          <Text
            as="kbd"
            size="t"
            tone="faint"
            className="absolute cursor-default right-2 top-3.5 px-1.5 py-0.5 opacity-80 font-sans @max-[480px]/composer:hidden"
          >
            {focusShortcutLabel} to focus
          </Text>
        )}
      </div>
    );
  },
);

function placeCaretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  const leaf = lastLeaf(el);
  if (leaf instanceof HTMLBRElement) {
    range.setStartBefore(leaf);
  } else {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}
