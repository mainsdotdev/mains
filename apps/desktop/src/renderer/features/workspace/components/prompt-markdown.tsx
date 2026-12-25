import { useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  MarkdownLink,
  markdownComponents,
} from "@/components/markdown-components";
import { Apps, FileIconComponent, Sparkles } from "@/components/ui/icons";
import { Button } from "@/components/ui";
import { useLocalImageUrl } from "@/hooks/use-local-image-url";
import { useOpenComposerMention } from "../hooks/use-open-composer-mention";
import { useOpenFileInEditor } from "../hooks/use-open-file-in-editor";
import { AtlasPageIcon } from "@/features/atlas/components/atlas-page-icon";
import { atlasPageHref, atlasPageMentionToken, type AtlasPageMention } from "@mains/contracts/atlas";
import { chatMentionToken, type ChatMention } from "@mains/contracts/chat-mentions";
import { useOpenChatMention } from "../hooks/use-open-chat-mention";
import { chatMentionLabel, composerSkillDestination } from "../lib/composer-mention";
import { ChatMentionIcon } from "./chat-mention-icon";

import { AssistantAvatar, assistantMentionTextColor } from "@/features/assistants/components/assistant-avatar";
import type { AssistantAvatar as Avatar } from "@mains/contracts/assistants";

export interface PromptMarkdownSkill {
  assistantAvatar?: Avatar;
  assistantId?: string;
  token?: string;
  name: string;
  path?: string;
  mentionPath?: string;
  displayName?: string;
  description?: string;
  shortDescription?: string;
  iconSmall?: string;
  iconLarge?: string;
  brandColor?: string;
  scope?: string;
}

export interface PromptMarkdownFile {
  fullPath: string;
  basename: string;
  isDirectory?: boolean;
}

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

type PromptContextKind = "skill" | "file" | "code";

const PROMPT_CONTEXT_HASH = "#mains-prompt-context:";
const REGEX_ESC = /[.*+?^${}()|[\]\\]/g;
const CODE_SELECTION_TOKEN_SRC =
  "@(?<code>\\/[^\\s#]+#L\\d+(?:-\\d+)?)(?![\\w-])";

function contextHref(kind: PromptContextKind, value: string): string {
  return `${PROMPT_CONTEXT_HASH}${kind}:${encodeURIComponent(value)}`;
}

function parseContextHref(
  href: string | undefined,
): { kind: PromptContextKind; value: string } | null {
  if (!href?.startsWith(PROMPT_CONTEXT_HASH)) return null;
  const marker = href.slice(PROMPT_CONTEXT_HASH.length);
  const separator = marker.indexOf(":");
  if (separator < 0) return null;
  const kind = marker.slice(0, separator);
  if (kind !== "skill" && kind !== "file" && kind !== "code") return null;
  try {
    return {
      kind,
      value: decodeURIComponent(marker.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

function mentionPattern(skillTokens: string[], filePaths: string[]): RegExp {
  const parts: string[] = [];
  const skillNames = skillTokens.filter((token) => token.startsWith("$"));
  const appNames = skillTokens.filter((token) => token.startsWith("@"));
  if (skillNames.length > 0) {
    parts.push(
      `(?<skill>${skillNames.map((name) => name.replace(REGEX_ESC, "\\$&")).join("|")})(?::[\\w-]+)?(?![\\w-])`,
    );
  }
  if (appNames.length > 0) {
    parts.push(
      `(?<app>${appNames.map((name) => name.replace(REGEX_ESC, "\\$&")).join("|")})(?![\\w/-]|\\.[\\w./-])`,
    );
  }
  // Code selections precede files because both begin with an absolute path and
  // a code selection extends that path with a line range.
  parts.push(CODE_SELECTION_TOKEN_SRC);
  if (filePaths.length > 0) {
    parts.push(
      `@(?<file>${filePaths.map((path) => path.replace(REGEX_ESC, "\\$&")).join("|")})(?![\\w./-])`,
    );
  }
  return new RegExp(parts.join("|"), "g");
}

function splitMentionText(value: string, pattern: RegExp): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  pattern.lastIndex = 0;

  while ((match = pattern.exec(value)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }

    const kind: PromptContextKind = match.groups?.skill || match.groups?.app
      ? "skill"
      : match.groups?.file
        ? "file"
        : "code";
    const contextValue =
      match.groups?.skill ?? match.groups?.app ?? match.groups?.file ?? match.groups?.code ?? "";
    nodes.push({
      type: "link",
      url: contextHref(kind, contextValue),
      children: [{ type: "text", value: match[0] }],
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes.length > 0 ? nodes : [{ type: "text", value }];
}

/**
 * Turns composer context tokens into inert links in the Markdown tree. The
 * custom anchor renderer below converts those links back into the same chips
 * used by the editor. Transforming parsed text nodes means tokens inside code
 * spans/fences and existing links remain literal.
 */
function createPromptContextPlugin(skillNames: string[], filePaths: string[]) {
  const pattern = mentionPattern(skillNames, filePaths);

  return function promptContextPlugin() {
    return (tree: MarkdownNode) => {
      const transform = (parent: MarkdownNode) => {
        if (!parent.children) return;
        const children: MarkdownNode[] = [];
        for (const child of parent.children) {
          if (child.type === "text" && child.value) {
            children.push(...splitMentionText(child.value, pattern));
            continue;
          }
          if (child.type !== "link" && child.type !== "linkReference") {
            transform(child);
          }
          children.push(child);
        }
        parent.children = children;
      };
      transform(tree);
    };
  };
}

function PromptSkillChip({ skill, onOpen }: {
  skill: PromptMarkdownSkill;
  onOpen: (name: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const iconPath = skill.iconLarge || skill.iconSmall;
  const resolved = useLocalImageUrl(iconPath);
  const label = skill.displayName || skill.name;
  const tooltip = skill.shortDescription || skill.description || label;
  const clickable = composerSkillDestination(skill) !== null;
  const color = skill.scope === "assistant" ? assistantMentionTextColor(skill.assistantAvatar)
    : skill.brandColor ? `color-mix(in srgb, ${skill.brandColor} 60%, var(--color-primary))` : undefined;
  const FallbackIcon = ["plugin", "mac", "mac_app", "computer"].includes((skill.scope || "").toLowerCase()) ? Apps : Sparkles;
  const Chip = clickable ? Button : "span";

  return (
    <Chip
      type={clickable ? "button" : undefined}
      className={`inline-flex align-middle items-center gap-1 mb-0.5 h-6 mx-0.5 rounded-lg text-s font-medium leading-none select-none text-accent hover:decoration-dotted hover:underline ${clickable ? "cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/40" : "cursor-default"}`}
      style={color ? { color } : undefined}
      title={tooltip}
      onClick={clickable ? () => onOpen(skill.name) : undefined}
    >
      <span className={`inline-flex items-center justify-center ${skill.scope === "assistant" ? "size-5" : "size-3.5"} shrink-0 rounded-sm overflow-hidden`}>
        {skill.scope === "assistant" ? (
          <AssistantAvatar avatar={skill.assistantAvatar} seed={skill.assistantId ?? skill.name} className="size-5" />
        ) : iconPath && resolved && !failed ? (
          <img
            src={resolved}
            alt=""
            className="size-3 rounded object-contain"
            style={
              skill.brandColor
                ? { backgroundColor: skill.brandColor }
                : undefined
            }
            onError={() => setFailed(true)}
          />
        ) : (
          <FallbackIcon className="size-3 shrink-0" />
        )}
      </span>
      <span className="leading-none">{label}</span>
    </Chip>
  );
}

function PromptFileChip({ file }: { file: PromptMarkdownFile }) {
  const openFile = useOpenFileInEditor();
  const Chip = file.isDirectory ? "span" : Button;
  const dotIndex = file.basename.lastIndexOf(".");
  const extension =
    dotIndex > 0 && dotIndex < file.basename.length - 1
      ? file.basename.slice(dotIndex + 1)
      : undefined;

  return (
    <Chip
      type={file.isDirectory ? undefined : "button"}
      onClick={file.isDirectory ? undefined : () => void openFile(file.fullPath)}
      aria-label={file.isDirectory ? undefined : file.basename}
      className={`inline-flex align-middle items-center gap-1 mb-0.5 mx-0.5 rounded-lg text-s font-medium leading-none select-none text-accent hover:decoration-dotted hover:underline ${file.isDirectory ? "" : "cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/40"}`}
      title={file.fullPath}
    >
      <FileIconComponent
        extension={extension}
        fileName={file.basename}
        isDirectory={file.isDirectory}
        className="size-3.5 shrink-0"
      />
      <span className="leading-none">{file.basename}</span>
    </Chip>
  );
}

const CHAT_CHIP = "inline-flex align-middle items-center gap-1 mb-0.5 h-6 mx-0.5 rounded-lg text-s font-medium leading-none select-none text-accent";

function PromptChatChip({ chat }: { chat: ChatMention }) {
  const openChat = useOpenChatMention();
  return (
    <Button
      type="button"
      onClick={() => void openChat(chat.runId)}
      title={chat.title}
      className={`${CHAT_CHIP} hover:decoration-dotted hover:underline cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/40`}
    >
      <ChatMentionIcon providerId={chat.providerId} />
      <span>{chatMentionLabel(chat.title)}</span>
    </Button>
  );
}

function PromptCodeChip({ token }: { token: string }) {
  const openFile = useOpenFileInEditor();
  const hashIndex = token.lastIndexOf("#L");
  const fullPath = token.slice(0, hashIndex);
  const range = token.slice(hashIndex + 2);
  const basename = fullPath.split("/").pop() ?? fullPath;
  const dotIndex = basename.lastIndexOf(".");
  const extension =
    dotIndex > 0 && dotIndex < basename.length - 1
      ? basename.slice(dotIndex + 1)
      : undefined;

  return (
    <Button
      type="button"
      onClick={() => void openFile(fullPath)}
      aria-label={`${basename}:${range}`}
      className="inline-flex align-middle items-center gap-1 mb-0.5 h-6 mx-0.5 rounded-lg text-s font-medium leading-none select-none text-accent hover:decoration-dotted hover:underline cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/40"
      title={token}
    >
      <FileIconComponent
        extension={extension}
        fileName={basename}
        className="size-3.5 shrink-0"
      />
      <span className="leading-none font-mono">{`${basename}:${range}`}</span>
    </Button>
  );
}

export function promptMessageMentionsFile(
  message: string,
  fullPath: string,
): boolean {
  const escaped = fullPath.replace(REGEX_ESC, "\\$&");
  return new RegExp(`@${escaped}(?![#\\w./-])`).test(message);
}

interface PromptMarkdownProps {
  children?: string;
  skills?: PromptMarkdownSkill[];
  atlasPages?: AtlasPageMention[];
  chats?: ChatMention[];
  /** Off for a chat synced from another computer: its mentions point to chats there. */
  canOpenChats?: boolean;
  files?: PromptMarkdownFile[];
  providerId?: string;
}

export function PromptMarkdown({
  children = "",
  skills = [],
  atlasPages,
  chats,
  canOpenChats = true,
  files = [],
  providerId,
}: PromptMarkdownProps) {
  const openSkillMention = useOpenComposerMention(skills, providerId);
  const skillsByToken = useMemo(
    () => new Map(skills.map((skill) => [
      skill.token ?? (skill.scope === "computer" ? `@${skill.displayName || skill.name}` : `$${skill.name}`),
      skill,
    ])),
    [skills],
  );
  const filesByPath = useMemo(
    () => new Map(files.map((file) => [file.fullPath, file])),
    [files],
  );
  const atlasPagesByToken = useMemo(
    () => new Map(atlasPages?.map((page) => [atlasPageMentionToken(page.pageId), page])),
    [atlasPages],
  );
  const chatsByToken = useMemo(
    () => new Map(chats?.map((chat) => [chatMentionToken(chat.runId), chat])),
    [chats],
  );
  const contextPlugin = useMemo(
    () =>
      createPromptContextPlugin(
        [...skillsByToken.keys(), ...atlasPagesByToken.keys(), ...chatsByToken.keys()].sort((a, b) => b.length - a.length),
        Array.from(filesByPath.keys()).sort((a, b) => b.length - a.length),
      ),
    [skillsByToken, filesByPath, atlasPagesByToken, chatsByToken],
  );
  const components = useMemo<Components>(
    () => ({
      ...markdownComponents,
      a: ({ href, children: linkChildren }) => {
        const context = parseContextHref(href);
        if (context?.kind === "skill") {
          const page = atlasPagesByToken.get(context.value);
          if (page) return (
            <MarkdownLink href={atlasPageHref(page.pageId)}>
              <span className="inline-flex align-middle items-center gap-1 mb-0.5 h-6 mx-0.5 rounded-lg text-s font-medium leading-none text-accent">
                <AtlasPageIcon icon={page.icon} className="size-3.5 text-sm" />
                <span>{page.title}</span>
              </span>
            </MarkdownLink>
          );
          const chat = chatsByToken.get(context.value);
          if (chat) return canOpenChats ? <PromptChatChip chat={chat} /> : (
            <span className={CHAT_CHIP} title={chat.title}>
              <ChatMentionIcon providerId={chat.providerId} />
              <span>{chatMentionLabel(chat.title)}</span>
            </span>
          );
          const skill = skillsByToken.get(context.value);
          if (skill) return <PromptSkillChip skill={skill} onOpen={openSkillMention} />;
        }
        if (context?.kind === "file") {
          const file = filesByPath.get(context.value);
          if (file) return <PromptFileChip file={file} />;
        }
        if (context?.kind === "code") {
          return <PromptCodeChip token={context.value} />;
        }
        return (
          <MarkdownLink href={href} openWebLinksInApp>
            {linkChildren as ReactNode}
          </MarkdownLink>
        );
      },
    }),
    [filesByPath, skillsByToken, atlasPagesByToken, chatsByToken, canOpenChats, openSkillMention],
  );

  return (
    <ReactMarkdown
      components={components}
      remarkPlugins={[remarkGfm, contextPlugin]}
    >
      {children}
    </ReactMarkdown>
  );
}
