import { ComposerOwnerContext, PaneFocusContext } from "@/hooks/pane-context";
import { useGetAccountQuery } from "@/lib/redux/api";
import { useAppSelector } from "@/lib/redux/hooks";
import { useAssistantOverviewQuery } from "@/lib/redux/api/assistantsApi";
import { useAtlasLibraryQuery } from "@/lib/redux/api/atlasApi";
import { useListMentionableChatsQuery } from "@/lib/redux/api/runsApi";
import { allowsAssistantMentions, type Assistant } from "@mains/contracts/assistants";
import { atlasPageMentionToken, type AtlasPageMention } from "@mains/contracts/atlas";
import { CHAT_MENTION_LIMIT_ERROR, chatMentionToken, MAX_CHAT_MENTIONS, type ChatMention, type MentionableChat } from "@mains/contracts/chat-mentions";
import { AtlasPageIcon } from "@/features/atlas/components/atlas-page-icon";
import { useOpenAtlasPage } from "@/features/atlas/hooks/use-open-atlas-page";
import { AssistantAvatar, assistantMentionTextColor } from "@/features/assistants/components/assistant-avatar";
import { cn } from "@/lib/cn";
import { isAbsoluteFilePath } from "@/lib/file-path";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import {
  useContext,
  useReducer,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useState,
  useMemo,
  type RefObject,
  type ReactNode,
} from "react";
import type { CommandInfo, SkillInfo } from "@/lib/redux/api/providersApi";
import type { RunTurn } from "@/lib/redux/api/runsApi";
import type { Run } from "../types";
import type { FileNode } from "@/features/workspace/types/file-explorer";
import type { ContextCodeSelection } from "@/features/workspace/lib/composer-context";
import { useComposerContext } from "../hooks/use-composer-context";
import { useRegisterCurrentChatDraft } from "../hooks/use-current-chat-draft";
import { useOpenFileInEditor } from "../hooks/use-open-file-in-editor";
import { useOpenChatMention } from "../hooks/use-open-chat-mention";
import { useOpenComposerMention } from "../hooks/use-open-composer-mention";
import { usePromptRecall } from "../hooks/use-prompt-recall";
import { chatMentionLabel, composerSkillDestination, skillMentionToken } from "../lib/composer-mention";
import type { SentPrompt } from "../lib/sent-prompts";
import {
  AsciiSpinner,
  Button,
  RichInputForm,
  Tooltip,
  toast,
  type UploadedFile,
  type RichInputFormHandle,
  type RichSkillChipData,
  type RichFileChipData,
  type RichCodeChipData,
} from "@/components/ui";
import { Close, ProjectFolder } from "@/components/ui/icons";
import { useSpaceProviderVariant } from "@/hooks/use-space-provider-variant";
import type { FloatingChatMode } from "../../../../shared/floating-chat";
import { useModeConfig } from "@/hooks/use-mode-config";
import { isElectron, useIsMobile } from "@/lib/platform";
import { appApi } from "@/lib/transport";
import { useRealtimeVoice } from "../hooks/use-realtime-voice";
import { useComposerDictation } from "../hooks/use-composer-dictation";
import { DictationLanguageHint } from "./dictation-language-hint";
import {
  UnifiedContextDropdown,
  type UnifiedContextTrigger,
} from "@/features/workspace/components/unified-context-dropdown";
import { ChatMentionIcon } from "./chat-mention-icon";
import { ContextChips } from "./context-chips";
import { ComposerQueueCard } from "./composer-run-queue";
import type { ComposerRunQueue } from "../hooks/use-composer-run-queue";
import { hasComposerMessage } from "../lib/composer-message";
import { composerControls, stopComposerActivity } from "../lib/composer-controls";
import { ComposerAttachments } from "./composer-attachments";
import { FollowUpSuggestion, type FollowUpAnchor } from "./follow-up-suggestion";
import { InputToolbar } from "./input-toolbar";
import { useHandoffPicker, type HandoffTargets } from "./handoff-model-select";
import type { ComposerHandoff } from "../lib/run-handoff";
import { ContextUsageRing } from "./context-usage-meter";
import { ProviderUsageContent } from "@/features/settings/components/provider-usage-tooltip";
import {
  ProviderAuthNotice,
  ProviderCliUpdateNotice,
} from "./provider-auth-notice";
import { useContextUsage } from "../hooks/use-context-usage";
import { useProviderModels } from "../hooks/use-provider-models";
import { getProviderVariantById } from "@/lib/provider-variants";
import { useGetProviderAccountInfoQuery } from "@/lib/redux/api";
import {
  VISUALIZATION_FOLLOW_UP_EVENT,
  type VisualizationFollowUpDetail,
} from "../lib/visualization-bridge";
import {
  useKeyboardShortcut,
  useKeyboardShortcutBinding,
} from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import type { RunSettingConfig, SettingsChangeSource } from "@mains/contracts/run-settings";
import type { ComposerSendTarget } from "../lib/composer-send-target";
import { ComposerSendTargetSelect } from "./composer-send-target-select";
import { addComposerUploads } from "../lib/composer-uploads";
import { CONTENT_COLUMN_WIDTH } from "../lib/content-column";

const EMPTY_UPLOADED_FILES: UploadedFile[] = [];
const EMPTY_DIRECTORIES: string[] = [];
const NO_SENT_PROMPTS: readonly SentPrompt[] = [];
const MENTION_SEARCH_DELAY_MS = 180;
const RECENT_CHAT_SUGGESTIONS = 3;
const MATCHING_CHAT_SUGGESTIONS = 5;
const NO_CHATS: readonly MentionableChat[] = [];

function assistantChip(token: string, name: string, id: string, avatar?: Assistant["avatar"]): RichSkillChipData {
  return { name: token, displayName: name, token, clickable: false, scope: "assistant", iconSize: "md",
    textColor: assistantMentionTextColor(avatar),
    icon: <AssistantAvatar avatar={avatar} seed={id} animated={false} className="size-5" /> };
}

function atlasPageChip(page: AtlasPageMention): RichSkillChipData {
  const token = atlasPageMentionToken(page.pageId);
  return {
    name: token,
    token,
    displayName: page.title,
    clickable: true,
    icon: <AtlasPageIcon icon={page.icon} className="size-3.5 text-sm" />,
  };
}

function chatChip(chat: ChatMention): RichSkillChipData {
  const token = chatMentionToken(chat.runId);
  return { name: token, token, displayName: chatMentionLabel(chat.title), clickable: true,
    icon: <ChatMentionIcon providerId={chat.providerId} /> };
}

function directoryName(folderPath: string): string {
  return folderPath.replace(/\/+$/, "").split("/").pop() || folderPath;
}

/**
 * When the dropdown steals focus, caret-based DOM replace fails. Rewrites `goal` by finding
 * the active mention token (same boundary rules as caret detection: start or whitespace before trigger).
 */
function replaceMentionInGoal(
  goal: string,
  trigger: string,
  filter: string,
  replacement: string,
): string | null {
  const suffix = trigger + filter;
  let idx = goal.lastIndexOf(suffix);
  while (idx >= 0) {
    const prev = idx === 0 ? "" : goal[idx - 1];
    if (idx === 0 || /\s/.test(prev)) {
      return goal.slice(0, idx) + replacement + goal.slice(idx + suffix.length);
    }
    idx = goal.lastIndexOf(suffix, idx - 1);
  }
  return null;
}

/** Serialized token identity for a code selection: `<path>#L<start>[-<end>]`. */
function codeSelectionChipKey(sel: ContextCodeSelection): string {
  return sel.startLine === sel.endLine
    ? `${sel.filePath}#L${sel.startLine}`
    : `${sel.filePath}#L${sel.startLine}-${sel.endLine}`;
}

function codeSelectionChipLabel(sel: ContextCodeSelection): string {
  return sel.startLine === sel.endLine
    ? `${sel.fileName}:${sel.startLine}`
    : `${sel.fileName}:${sel.startLine}-${sel.endLine}`;
}

interface UnifiedMenuState {
  visible: boolean;
  filter: string;
  trigger: UnifiedContextTrigger;
}

export type { ComposerSendTarget } from "../lib/composer-send-target";

interface WorkspaceInputProps {
  /** Minimal composer for an assistant with frozen settings. */
  assistantComposer?: boolean;
  mode?: Run["mode"];
  runQueue?: ComposerRunQueue;
  goal: string;
  onGoalChange: (value: string) => void;
  /** The target chat's typed prompts, oldest first. ↑ and ↓ step through them. */
  sentPrompts?: readonly SentPrompt[];
  onSubmit: (message?: string, options?: { handoff: ComposerHandoff }) => void | Promise<unknown>;
  handoffTargets?: HandoffTargets;
  disabled?: boolean;
  /** A blocking approval card is covering this composer. Keep the draft, ignore focus. */
  suspended?: boolean;
  sendDisabled?: boolean;
  allowVoice?: boolean;
  showGoalButton?: boolean;
  placeholder?: string;
  inputLabel?: string;
  sendLabel?: string;
  onCreateVoiceConversation?: () => Promise<string | null>;
  isLoading: boolean;
  activeRun: Run | undefined;
  followUpTurn?: Pick<RunTurn, "id" | "runId" | "status" | "endedAt" | "metadata">;
  followUpAnchor?: FollowUpAnchor | null;
  canResume?: boolean;
  providerId?: string;
  providerInactive?: boolean;
  onOpenProviderSettings?: () => void;
  renderProviders?: (close: () => void) => ReactNode;
  selectedModel?: string;
  onModelChange?: (model: string, source?: SettingsChangeSource) => void;
  settingsConfig?: RunSettingConfig;
  onSettingsConfigChange?: (patch: RunSettingConfig, source?: SettingsChangeSource) => unknown;
  settingsReady?: boolean;
  /** When set, shows the send-target pill (editor tab): which chat the next send continues. */
  sendTarget?: ComposerSendTarget | null;
  onSendTargetChange?: (runId: string | null) => void;
  workspacePath?: string;
  uploadedFiles?: UploadedFile[];
  onUploadedFilesChange?: (files: UploadedFile[]) => void;
  attachmentMode?: "all" | "images";
  uploadInputRef?: RefObject<HTMLInputElement | null>;
  additionalDirectories?: string[];
  onAdditionalDirectoriesChange?: (directories: string[]) => void;
  onStop?: () => void;
  /** When true (e.g. new-run draft tab active), focus the prompt after layout. */
  isNewRunTabActive?: boolean;
  /** A new visit can reopen the same draft without remounting the editor. */
  newChatFocusKey?: string;
  /** Empty-state stack: tighter outer margins so the bar sits vertically centered with the headline. */
  layout?: "default" | "centered" | "floating";
  providerNoticeClassName?: string;
  floatingChatMode?: FloatingChatMode;
  /** Use the full Work/Chat toolbar when this floating panel is expanded. */
  expandFloatingToolbar?: boolean;
  onFloatingFocus?: () => void;
  floatingAutoFocus?: boolean;
  /** Selected run activity shown in the compact floating composer while idle. */
  floatingStatusPlaceholder?: string | null;
}

export function WorkspaceInput({
  assistantComposer = false,
  mode,
  runQueue,
  goal,
  onGoalChange,
  sentPrompts = NO_SENT_PROMPTS,
  onSubmit,
  disabled = false,
  suspended = false,
  sendDisabled: externalSendDisabled = false,
  allowVoice = true,
  showGoalButton = true,
  placeholder,
  inputLabel,
  sendLabel = "Send prompt",
  onCreateVoiceConversation,
  isLoading,
  activeRun,
  followUpTurn,
  followUpAnchor,
  canResume = false,
  providerId,
  providerInactive = false,
  handoffTargets,
  onOpenProviderSettings,
  renderProviders,
  selectedModel: externalSelectedModel,
  onModelChange: externalOnModelChange,
  settingsConfig,
  onSettingsConfigChange,
  settingsReady: settingsLoaded = true,
  sendTarget = null,
  onSendTargetChange,
  workspacePath,
  uploadedFiles = EMPTY_UPLOADED_FILES,
  onUploadedFilesChange,
  attachmentMode = "all",
  uploadInputRef,
  additionalDirectories = EMPTY_DIRECTORIES,
  onAdditionalDirectoriesChange,
  onStop,
  isNewRunTabActive = false,
  newChatFocusKey,
  layout = "default",
  providerNoticeClassName,
  floatingChatMode,
  expandFloatingToolbar = false,
  onFloatingFocus,
  floatingAutoFocus = false,
  floatingStatusPlaceholder,
}: WorkspaceInputProps) {
  const assistantEditorRef = useRef<HTMLDivElement>(null);
  const [assistantMultiline, setAssistantMultiline] = useState(false);
  useLayoutEffect(() => {
    if (!assistantComposer) return;
    const editor = assistantEditorRef.current?.querySelector<HTMLElement>('[role="textbox"]');
    if (!editor) return;
    const measure = () => setAssistantMultiline(editor.offsetHeight > 40);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [assistantComposer]);
  const compactFloating = layout === "floating" && (!expandFloatingToolbar || floatingChatMode !== "details");
  const denseFloating = layout === "floating" && !compactFloating;
  const voice = useRealtimeVoice();
  const inputRef = useRef<RichInputFormHandle>(null);
  const sendingFollowUp = useRef(false);
  const focusedPane = useContext(PaneFocusContext);
  useEffect(() => {
    if (suspended || !focusedPane || layout !== "floating" || !floatingAutoFocus) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ caret: "end" }));
    return () => cancelAnimationFrame(frame);
  }, [focusedPane, suspended, layout, floatingAutoFocus]);
  const unifiedContextDropdownRef = useRef<HTMLDivElement>(null);
  const {
    files: contextFiles,
    items: contextItems,
    skills: contextSkills,
    assistants: contextAssistants,
    atlasPages: contextAtlasPages,
    chats: contextChats,
    chatSelections,
    codeSelections: contextCodeSelections,
    browserSelections: contextBrowserSelections,
    add: addContext,
    remove: removeContext,
  } = useComposerContext();

  const spaceProvider = useSpaceProviderVariant();
  const { composerPlaceholder, mode: effectiveMode } = useModeConfig(mode);
  const handoffPicker = useHandoffPicker(effectiveMode, activeRun?.id, providerInactive ? handoffTargets : undefined);
  const staged = handoffPicker?.choice;
  const handoffChoice = handoffPicker?.disabled || !settingsLoaded ? undefined : staged;
  // The run still belongs to its original provider until Send. The composer
  // can already use the staged model's controls, without writing to that run.
  const composerInactive = providerInactive && !staged;
  const activeProviderId = staged?.providerId ?? providerId ?? spaceProvider.providerId;
  const activeDescriptor = getProviderVariantById(activeProviderId) ?? spaceProvider;
  const providerVariant = activeDescriptor.variant;
  const settingsReady = settingsLoaded && !providerInactive;
  const openFile = useOpenFileInEditor();
  const openSkillMention = useOpenComposerMention(contextSkills, activeProviderId);
  const openAtlasPage = useOpenAtlasPage();
  const openChat = useOpenChatMention();
  const openInlineMention = useCallback((name: string) => {
    const page = contextAtlasPages.find((entry) => atlasPageMentionToken(entry.pageId) === name);
    if (page) return openAtlasPage(page.pageId);
    const chat = contextChats.find((entry) => chatMentionToken(entry.runId) === name);
    if (chat) return openChat(chat.runId);
    return openSkillMention(name);
  }, [contextAtlasPages, openAtlasPage, contextChats, openChat, openSkillMention]);
  const mentionRun = isNewRunTabActive ? undefined : activeRun;
  const canMentionMates = !assistantComposer && !mentionRun?.sideChatParentId && !mentionRun?.isReplica &&
    allowsAssistantMentions(mentionRun?.mode ?? effectiveMode, mentionRun?.assistantId);
  const { data: account, currentData: atlasAccount } = useGetAccountQuery();
  const { currentData: assistantOverview } = useAssistantOverviewQuery(account?.id ?? "", {
    skip: !account || suspended || (!canMentionMates && !contextAssistants.length),
  });

  // Built outside the JSX on purpose: calling the helper inline in `style`
  // makes the React Compiler bail on this component's manual memoization.



  const {
    selectedModelDisplayName,
    modelDisplayNames,
    modelEffortLevelsByDisplayName,
    isLoadingModels,
    isFetchingModels,
    handleModelChange,
    providerCommands,
    providerSkills,
    isLoadingSkills,
    modelsError,
    refetchModels,
    permissionMode,
    handlePermissionModeChange,
    thinkingMode,
    handleThinkingModeToggle,
    fastMode,
    handleFastModeToggle,
    serviceTier,
    serviceTiers,
    handleServiceTierChange,
    effortLevel,
    handleEffortLevelChange,
    supportsUltracode,
    selectedModelInfo,
    planMode,
    handlePlanModeToggle,
    goalMode,
    handleGoalModeToggle,
  } = useProviderModels(
    activeProviderId,
    providerVariant,
    staged?.selection.model ?? externalSelectedModel,
    staged ? undefined : externalOnModelChange,
    workspacePath,
    staged ? staged.selection.config : settingsConfig,
    staged ? handoffPicker.changeConfig : onSettingsConfigChange,
    settingsReady,
    composerInactive,
  );

  const contextUsage = useContextUsage(layout === "floating" ? null : (activeRun?.id ?? null));

  // Preflight auth probe: catches "signed out entirely" before the first run
  // is even sent. Refresh-token failures can't be predicted from local state —
  // those surface post-run via the transcript auth notice instead.
  const {
    currentData: accountInfo,
    refetch: refetchAccountInfo,
    isFetching: isFetchingAccountInfo,
  } = useGetProviderAccountInfoQuery(activeProviderId, {
    skip: !activeProviderId || composerInactive,
    refetchOnFocus: false,
  });
  const providerSignedOut = !!accountInfo && accountInfo.account === null;
  // An unsupported (too-old) CLI also fails the account probe, so it would
  // masquerade as "signed out" — detect it first and offer an update instead.
  const cliHealth = accountInfo?.cli;
  const cliUnsupported = cliHealth?.compatibility === "unsupported";
  useKeyboardShortcut(
    "app.focusComposer",
    () => inputRef.current?.focus(),
    { allowInEditable: true, enabled: !suspended && focusedPane },
  );
  const focusComposerShortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("app.focusComposer"),
  );

  useEffect(() => {
    if (disabled || suspended || !focusedPane || !isNewRunTabActive) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus({ caret: "end" }));
    return () => cancelAnimationFrame(id);
  }, [disabled, suspended, isNewRunTabActive, focusedPane, newChatFocusKey]);

  // Adding a passage only moves focus. The editor owns the draft and caret.
  const selectionCount = useRef(chatSelections.length);
  useEffect(() => {
    const added = chatSelections.length > selectionCount.current;
    selectionCount.current = chatSelections.length;
    if (added && focusedPane && !suspended && !disabled) inputRef.current?.focus();
  }, [chatSelections.length, focusedPane, suspended, disabled]);

  // Interactive visualizations never submit autonomously. A drill-down action
  // places its proposed follow-up in the composer so the user can review,
  // edit, and explicitly send it.
  useEffect(() => {
    if (!focusedPane) return;
    const handleVisualizationFollowUp = (event: Event) => {
      const detail = (event as CustomEvent<VisualizationFollowUpDetail>).detail;
      if (!detail?.prompt) return;
      onGoalChange(detail.prompt);
      if (suspended) return;
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener(
      VISUALIZATION_FOLLOW_UP_EVENT,
      handleVisualizationFollowUp,
    );
    return () => {
      window.removeEventListener(
        VISUALIZATION_FOLLOW_UP_EVENT,
        handleVisualizationFollowUp,
      );
    };
  }, [onGoalChange, suspended, focusedPane]);

  const [unifiedMenu, updateUnifiedMenu] = useReducer(
    (prev: UnifiedMenuState, next: Partial<UnifiedMenuState>) => ({ ...prev, ...next }),
    { visible: false, filter: "", trigger: "@" },
  );

  const liveAtlasPages = (mentionRun?.mode ?? effectiveMode) === "work" && activeDescriptor.supportsAtlas;
  const splitOwner = useContext(ComposerOwnerContext);
  const composerOwner = useAppSelector(state => state.workspace.composerContextKey);
  useRegisterCurrentChatDraft({
    accountId: atlasAccount?.id, ownerKey: splitOwner ?? composerOwner, liveAtlasPages,
    enabled: focusedPane && !disabled && !suspended && !mentionRun?.isReplica && attachmentMode === "all",
    goal, files: uploadedFiles, addContext, onGoalChange, onFilesChange: onUploadedFilesChange,
  });

  const searchesMentions = !!atlasAccount && !disabled && !suspended && !mentionRun?.isReplica &&
    unifiedMenu.visible && unifiedMenu.trigger === "@";
  const wantsAtlasPages = searchesMentions && liveAtlasPages;
  const wantsChats = searchesMentions && !assistantComposer && attachmentMode === "all";
  const mentionFilter = unifiedMenu.filter.trim();
  const [mentionQuery, setMentionQuery] = useState("");
  useEffect(() => {
    if (!searchesMentions || !mentionFilter || mentionQuery === mentionFilter) return;
    const timer = setTimeout(() => setMentionQuery(mentionFilter), MENTION_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchesMentions, mentionFilter, mentionQuery]);
  const waitingForMentionQuery = searchesMentions && !!mentionFilter && mentionFilter !== mentionQuery;
  const atlasLibrary = useAtlasLibraryQuery({
    accountId: atlasAccount?.id ?? "",
    type: "page",
    scope: "saved",
    query: mentionFilter || undefined,
  }, { skip: !wantsAtlasPages || waitingForMentionQuery });
  const atlasSuggestions = useMemo(() => wantsAtlasPages && !waitingForMentionQuery
    ? (atlasLibrary.currentData?.items ?? []).flatMap(({ saved }) => saved?.kind === "page"
      ? [{ pageId: saved.id, title: saved.title, icon: saved.metadata?.icon ?? undefined }]
      : [])
    : [], [wantsAtlasPages, waitingForMentionQuery, atlasLibrary.currentData]);

  const selectedCollectionId = useAppSelector(state => state.workspace.selectedCollectionId);
  const mentionableChats = useListMentionableChatsQuery({
    accountId: atlasAccount?.id ?? "",
    query: mentionFilter || undefined,
    // A chat knows its own project. A new one is placed by the open project or collection.
    ...(mentionRun ? { runId: mentionRun.id } : {
      workspacePath, collectionId: effectiveMode === "developer" ? undefined : selectedCollectionId ?? undefined,
    }),
    limit: mentionFilter ? MATCHING_CHAT_SUGGESTIONS : RECENT_CHAT_SUGGESTIONS,
  }, { skip: !wantsChats || waitingForMentionQuery });
  const chatSuggestions = wantsChats && !waitingForMentionQuery ? mentionableChats.currentData ?? NO_CHATS : NO_CHATS;

  const selectAtlasPage = (page: AtlasPageMention) => {
    const existing = contextAtlasPages.find((entry) => entry.pageId === page.pageId);
    const chip = atlasPageChip(existing ?? page);
    const replaced = inputRef.current?.replaceTokenWithSkillChip("@", chip, false);
    if (!replaced) {
      const next = replaceMentionInGoal(goal, "@", unifiedMenu.filter, `${chip.token} `);
      if (next === null) return;
      onGoalChange(next);
    }
    if (!existing) addContext({ kind: "atlas-page", ...page });
  };

  const selectChat = ({ runId, title, providerId: chatProviderId }: MentionableChat) => {
    const existing = contextChats.find((entry) => entry.runId === runId);
    if (!existing && contextChats.length >= MAX_CHAT_MENTIONS) {
      toast.error(CHAT_MENTION_LIMIT_ERROR);
      return;
    }
    const chat = { runId, title, providerId: chatProviderId };
    const chip = chatChip(existing ?? chat);
    const replaced = inputRef.current?.replaceTokenWithSkillChip("@", chip, false);
    if (!replaced) {
      const next = replaceMentionInGoal(goal, "@", unifiedMenu.filter, `${chip.token} `);
      if (next === null) return;
      onGoalChange(next);
    }
    if (!existing) addContext({ kind: "chat", ...chat });
  };

  const selectAssistant = (assistant: Assistant) => {
    const token = `@assistant-${assistant.id}`;
    if (!contextAssistants.some(a => a.assistantId === assistant.id)) addContext({ kind: "assistant", id: crypto.randomUUID(), assistantId: assistant.id, name: assistant.name, token });
    const replaced = inputRef.current?.replaceTokenWithSkillChip("@", assistantChip(token, assistant.name, assistant.id, assistant.avatar), false);
    if (!replaced) {
      const next = replaceMentionInGoal(goal, "@", unifiedMenu.filter, `${token} `);
      if (next !== null) onGoalChange(next);
    }
  };

  // Detect @ / context menu when goal is set externally (e.g. quick actions)
  useEffect(() => {
    if (suspended) return;
    if (/^\/add-dir\s+/.test(goal)) {
      updateUnifiedMenu({ visible: false, filter: "" });
      return;
    }
    const slashMatch = goal.match(/(?:^|\s)\/(\S*)$/);
    if (slashMatch) {
      updateUnifiedMenu({ filter: slashMatch[1], visible: true, trigger: "/" });
      inputRef.current?.focus();
      return;
    }
    const atMatch = goal.match(/(?:^|\s)@(\S*)$/);
    if (atMatch) {
      updateUnifiedMenu({ filter: atMatch[1], visible: true, trigger: "@" });
      inputRef.current?.focus();
    }
  }, [goal, suspended]);

  const handleGoalChange = useCallback(
    (value: string) => {
      onGoalChange(value);
    },
    [onGoalChange],
  );

  // Triggers fire based on the text BEFORE the caret, so users can insert mentions
  // mid-text — not just at the end of the prompt.
  const handleCaretContext = useCallback((before: string) => {
    if (/^\/add-dir\s+/.test(before)) {
      updateUnifiedMenu({ visible: false, filter: "" });
      return;
    }
    const match = before.match(
      effectiveMode === "work" ? /(?:^|\s)([/@])(\S*)$/ : /(?:^|\s)([/@$])(\S*)$/,
    );
    if (match) {
      updateUnifiedMenu({
        filter: match[2],
        visible: true,
        trigger: match[1] as UnifiedContextTrigger,
      });
    } else {
      updateUnifiedMenu({ visible: false, filter: "" });
    }
  }, [effectiveMode]);

  const addAdditionalDirectory = useCallback((folderPath: string) => {
    const normalized = folderPath.trim();
    if (!isAbsoluteFilePath(normalized)) {
      toast.error("Enter an absolute folder path on the computer running this backend.");
      return;
    }
    if (!additionalDirectories.includes(normalized)) {
      onAdditionalDirectoriesChange?.([...additionalDirectories, normalized]);
    }
  }, [additionalDirectories, onAdditionalDirectoriesChange]);

  const pickAdditionalDirectory = useCallback(async () => {
    try {
      const result = await window.api.workspace.selectDirectory();
      if (!result.success) {
        toast.error(result.error || "Could not open the folder picker. You can type /add-dir /absolute/path instead.");
        return;
      }
      if (result.data) addAdditionalDirectory(result.data);
    } catch {
      toast.error("Could not open the folder picker. You can type /add-dir /absolute/path instead.");
    }
  }, [addAdditionalDirectory]);

  const handleSlashCommandSelect = useCallback(
    (command: CommandInfo) => {
      if (command.name === "add-dir" &&
        activeDescriptor.supportsAdditionalDirectories) {
        const t = unifiedMenu.trigger;
        const ok = inputRef.current?.replaceTokenWithText(t, "") ?? false;
        if (!ok) {
          const next = replaceMentionInGoal(goal, t, unifiedMenu.filter, "");
          if (next !== null) onGoalChange(next);
        }
        updateUnifiedMenu({ visible: false, filter: "" });
        void pickAdditionalDirectory();
        return;
      }
      const replacement = `/${command.name} `;
      const t = unifiedMenu.trigger;
      const ok =
        inputRef.current?.replaceTokenWithText(t, replacement) ?? false;
      if (!ok) {
        const next = replaceMentionInGoal(
          goal,
          t,
          unifiedMenu.filter,
          replacement,
        );
        if (next !== null) onGoalChange(next);
      }
      updateUnifiedMenu({ visible: false, filter: "" });
    },
    [activeDescriptor.supportsAdditionalDirectories, goal, onGoalChange, pickAdditionalDirectory, unifiedMenu.filter, unifiedMenu.trigger],
  );

  const handleSkillSelect = useCallback(
    (skill: SkillInfo, trigger: UnifiedContextTrigger) => {
      updateUnifiedMenu({ visible: false, filter: "" });
      addContext({
        kind: "skill",
        name: skill.name,
        path: skill.path,
        mentionPath: skill.mentionPath,
        description: skill.description,
        displayName: skill.displayName,
        shortDescription: skill.shortDescription,
        iconSmall: skill.iconSmall,
        iconLarge: skill.iconLarge,
        brandColor: skill.brandColor,
        scope: skill.scope,
      });
      const token = skillMentionToken(skill);
      const replaced = inputRef.current?.replaceTokenWithSkillChip(trigger, {
        name: skill.name,
        clickable: composerSkillDestination(skill) !== null,
        displayName: skill.displayName,
        iconSmall: skill.iconSmall,
        iconLarge: skill.iconLarge,
        brandColor: skill.brandColor,
        token,
        scope: skill.scope,
      }, skill.scope !== "computer");
      if (skill.scope === "computer" && !replaced) {
        const next = replaceMentionInGoal(goal, trigger, unifiedMenu.filter, `${token} `);
        if (next !== null) onGoalChange(next);
      }
    },
    [addContext, goal, onGoalChange, unifiedMenu.filter],
  );

  const handleUnifiedSkillSelect = useCallback(
    (skill: SkillInfo) => {
      handleSkillSelect(skill, unifiedMenu.trigger);
    },
    [handleSkillSelect, unifiedMenu.trigger],
  );

  const contextSkillsRef = useRef(contextSkills);
  useEffect(() => {
    contextSkillsRef.current = contextSkills;
  }, [contextSkills]);

  const contextFilesRef = useRef(contextFiles);
  useEffect(() => {
    contextFilesRef.current = contextFiles;
  }, [contextFiles]);

  // When a file is added to context via a non-inline path (file explorer's "Add to context"),
  // there's no `@<path>` token in goal yet — append one so the chip renders and the agent sees
  // the file the same way it sees inline-mentioned ones. Inline picks already write `@<path>`
  // into goal themselves, so the check below skips them.
  const seenContextFilePathsRef = useRef<Set<string>>(
    new Set(contextFiles.map((f) => f.fullPath)),
  );
  useEffect(() => {
    const current = new Set(contextFiles.map((f) => f.fullPath));
    const additions: string[] = [];
    for (const f of contextFiles) {
      if (seenContextFilePathsRef.current.has(f.fullPath)) continue;
      const escaped = f.fullPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`@${escaped}(?![\\w./-])`).test(goal)) continue;
      additions.push(f.fullPath);
    }
    seenContextFilePathsRef.current = current;
    if (additions.length === 0) return;
    const sep = goal.length === 0 || /\s$/.test(goal) ? "" : " ";
    onGoalChange(goal + sep + additions.map((p) => `@${p}`).join(" ") + " ");
  }, [contextFiles, goal, onGoalChange]);

  // Code selections always arrive from outside the input (the code viewer's
  // "Add to chat"), so append their token here — same reveal path as context
  // files added from the file explorer.
  const seenCodeSelectionIdsRef = useRef<Set<string>>(
    new Set(contextCodeSelections.map((s) => s.id)),
  );
  useEffect(() => {
    const current = new Set(contextCodeSelections.map((s) => s.id));
    const additions: string[] = [];
    for (const s of contextCodeSelections) {
      if (seenCodeSelectionIdsRef.current.has(s.id)) continue;
      const key = codeSelectionChipKey(s);
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`@${escaped}(?![\\w-])`).test(goal)) continue;
      additions.push(key);
    }
    seenCodeSelectionIdsRef.current = current;
    if (additions.length === 0) return;
    const sep = goal.length === 0 || /\s$/.test(goal) ? "" : " ";
    onGoalChange(goal + sep + additions.map((k) => `@${k}`).join(" ") + " ");
  }, [contextCodeSelections, goal, onGoalChange]);

  const skillChipMap = useMemo(() => {
    const m = new Map<string, RichSkillChipData>();
    for (const assistant of contextAssistants) m.set(assistant.token, assistantChip(assistant.token, assistant.name, assistant.assistantId, assistantOverview?.assistants.find(a => a.id === assistant.assistantId)?.avatar));
    for (const page of contextAtlasPages) m.set(atlasPageMentionToken(page.pageId), atlasPageChip(page));
    for (const chat of contextChats) m.set(chatMentionToken(chat.runId), chatChip(chat));
    for (const s of contextSkills) {
      m.set(skillMentionToken(s), {
        name: s.name,
        clickable: composerSkillDestination(s) !== null,
        displayName: s.displayName,
        iconSmall: s.iconSmall,
        iconLarge: s.iconLarge,
        brandColor: s.brandColor,
        token: skillMentionToken(s),
        scope: s.scope,
      });
    }
    return m;
  }, [contextSkills, contextAssistants, contextAtlasPages, contextChats, assistantOverview]);

  const fileChipMap = useMemo(() => {
    const m = new Map<string, RichFileChipData>();
    for (const f of contextFiles) {
      m.set(f.fullPath, {
        path: f.fullPath,
        basename: f.name,
        isDirectory: f.type === "directory",
        clickable: f.type === "file",
      });
    }
    return m;
  }, [contextFiles]);

  const codeChipMap = useMemo(() => {
    const m = new Map<string, RichCodeChipData>();
    for (const s of contextCodeSelections) {
      const key = codeSelectionChipKey(s);
      m.set(key, {
        key,
        filePath: s.filePath,
        fileName: s.fileName,
        label: codeSelectionChipLabel(s),
      });
    }
    return m;
  }, [contextCodeSelections]);

  const contextCodeSelectionsRef = useRef(contextCodeSelections);
  useEffect(() => {
    contextCodeSelectionsRef.current = contextCodeSelections;
  }, [contextCodeSelections]);

  const handleCodeChipsChange = useCallback(
    (keys: string[]) => {
      const present = new Set(keys);
      for (const sel of contextCodeSelectionsRef.current) {
        if (!present.has(codeSelectionChipKey(sel))) removeContext(sel);
      }
    },
    [removeContext],
  );

  const handleSkillChipsChange = useCallback(
    (names: string[]) => {
      const present = new Set(names);
      for (const assistant of contextAssistants) if (!present.has(assistant.token)) removeContext(assistant);
      for (const page of contextAtlasPages) if (!present.has(atlasPageMentionToken(page.pageId))) removeContext(page);
      for (const chat of contextChats) if (!present.has(chatMentionToken(chat.runId))) removeContext(chat);
      for (const skill of contextSkillsRef.current) {
        if (!present.has(skill.name)) removeContext(skill);
      }
    },
    [removeContext, contextAssistants, contextAtlasPages, contextChats],
  );

  const handleFileChipsChange = useCallback(
    (paths: string[]) => {
      const present = new Set(paths);
      for (const file of contextFilesRef.current) {
        if (!present.has(file.fullPath)) removeContext(file);
      }
    },
    [removeContext],
  );

  const handleUnifiedFileSelect = useCallback(
    (node: FileNode) => {
      const t = unifiedMenu.trigger;
      if (t === "$") return;
      // Attach first so fileChipMap has the entry by the time the sync effect rebuilds the chip
      // from a rewritten goal string in the dropdown-focus fallback path.
      addContext({ kind: "file", ...node });
      const ok =
        inputRef.current?.replaceTokenWithFileChip(t, {
          path: node.fullPath,
          basename: node.name,
          isDirectory: node.type === "directory",
          clickable: node.type === "file",
        }) ?? false;
      if (!ok) {
        const next = replaceMentionInGoal(
          goal,
          t,
          unifiedMenu.filter,
          `@${node.fullPath} `,
        );
        if (next !== null) onGoalChange(next);
      }
      updateUnifiedMenu({ visible: false, filter: "" });
    },
    [addContext, goal, onGoalChange, unifiedMenu.filter, unifiedMenu.trigger],
  );

  const handleUnifiedFileNavigate = useCallback(
    (dirPath: string) => {
      const t = unifiedMenu.trigger;
      const replacement = `${t}${dirPath}`;
      const ok =
        inputRef.current?.replaceTokenWithText(t, replacement) ?? false;
      if (!ok) {
        const next = replaceMentionInGoal(
          goal,
          t,
          unifiedMenu.filter,
          replacement,
        );
        if (next !== null) onGoalChange(next);
      }
      updateUnifiedMenu({ filter: dirPath });
    },
    [goal, onGoalChange, unifiedMenu.filter, unifiedMenu.trigger],
  );

  const handleSubmit = useCallback(() => {
    if (providerInactive && !handoffChoice) return;
    if (voice.state.runId === activeRun?.id &&
        (voice.state.phase === "connecting" || voice.state.phase === "connected" || voice.state.phase === "ending" || voice.state.phase === "stop_failed")) return;
    if (activeDescriptor.supportsAdditionalDirectories) {
      const match = goal.trim().match(/^\/add-dir(?:\s+(.+))?$/);
      if (match) {
        if (match[1]) {
          const folderPath = match[1].trim().replace(/^(["'])(.*)\1$/, "$2");
          addAdditionalDirectory(folderPath);
        } else {
          void pickAdditionalDirectory();
        }
        onGoalChange("");
        return;
      }
    }
    if (unifiedMenu.visible) return;
    if (handoffChoice) {
      const { targetSpaceId, selection } = handoffChoice;
      // Apply the speed shown for this model, even when the previous model
      // offered tiers that this one doesn't.
      const config = { ...selection.config };
      if (activeDescriptor.fastMode.kind === "serviceTier") {
        config.serviceTier = serviceTiers.length === 1 && selectedModelInfo?.supportsFastMode && fastMode
          ? activeDescriptor.fastMode.on : serviceTier;
      } else {
        config.fastMode = !!selectedModelInfo?.supportsFastMode && fastMode;
      }
      onSubmit(undefined, { handoff: { targetSpaceId, selection: { ...selection, config } } });
    } else {
      onSubmit();
    }
  }, [providerInactive, handoffChoice, serviceTier, serviceTiers, fastMode, selectedModelInfo, activeDescriptor,
    voice.state.runId, voice.state.phase, activeRun?.id, unifiedMenu.visible, goal, addAdditionalDirectory,
    pickAdditionalDirectory, onGoalChange, onSubmit]);

  const draftKey = `${splitOwner ?? composerOwner}:${isNewRunTabActive ? "new" : activeRun?.id ?? "new"}`;
  const dictation = useComposerDictation({
    goal, onGoalChange, onSubmit: handleSubmit, editor: inputRef, draftKey,
    enabled: !disabled && !suspended && layout !== "floating",
  });
  const dictating = dictation.phase !== "idle";
  const submitDraft = dictating ? dictation.submit : handleSubmit;
  const { release: releaseDictation } = dictation;
  const handleEditorChange = useCallback((value: string) => {
    releaseDictation();
    handleGoalChange(value);
  }, [releaseDictation, handleGoalChange]);

  const handleRecall = useCallback((prompt: SentPrompt | null) => {
    // Text first: a mention that arrives before its token would be appended.
    onGoalChange(prompt?.text ?? "");
    prompt?.mentions.forEach(addContext);
  }, [onGoalChange, addContext]);
  const recallPrompt = usePromptRecall({
    prompts: sentPrompts, draftKey, goal, onRecall: handleRecall,
    enabled: !suspended && !dictating && !runQueue?.editing,
  });

  const [isFileDragOver, setIsFileDragOver] = useState(false);

  const previousFloatingChatMode = useRef(floatingChatMode);
  useLayoutEffect(() => {
    const previousMode = previousFloatingChatMode.current;
    previousFloatingChatMode.current = floatingChatMode;
    if (layout !== "floating" || previousMode === floatingChatMode) return;
    updateUnifiedMenu({ visible: false, filter: "" });
  }, [floatingChatMode, layout]);


  const handleWrapperDragEnter = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setIsFileDragOver(true);
    },
    [],
  );

  const handleWrapperDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const next = e.relatedTarget as Node | null;
      if (next && e.currentTarget.contains(next)) return;
      setIsFileDragOver(false);
    },
    [],
  );

  const handleWrapperDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
    },
    [],
  );

  const handleWrapperDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsFileDragOver(false);
      addComposerUploads(e.dataTransfer.files, uploadedFiles, onUploadedFilesChange, attachmentMode);
    },
    [uploadedFiles, onUploadedFilesChange, attachmentMode],
  );

  const handlePasteFiles = useCallback(
    (clipboardFiles: File[]): boolean => {
      return addComposerUploads(clipboardFiles, uploadedFiles, onUploadedFilesChange, attachmentMode);
    },
    [uploadedFiles, onUploadedFilesChange, attachmentMode],
  );

  const handleRemoveUploadedFile = useCallback(
    (index: number) => {
      onUploadedFilesChange?.(uploadedFiles.filter((_, i) => i !== index));
    },
    [uploadedFiles, onUploadedFilesChange],
  );

  const isMobile = useIsMobile();
  const contextBrowserSelectionCount = contextBrowserSelections.filter(
    (selection) => !selection.elements?.length,
  ).length;
  const inputPlaceholder = useMemo(() => {
    if (isFileDragOver) {
      return "Drop images or documents here";
    }
    // Short, calm placeholder on mobile — the long hint wraps to 2–3 lines on a phone.
    const baseHint = placeholder ?? (isMobile
      ? "Do anything"
      : canResume
        ? composerPlaceholder.followUp
        : composerPlaceholder.initial);

    const imageCount =
      uploadedFiles.filter((file) => file.type === "image").length +
      contextBrowserSelectionCount;
    const documentCount = uploadedFiles.filter(
      (file) => file.type === "document",
    ).length;

    if (imageCount === 0 && documentCount === 0) {
      return baseHint;
    }

    if (imageCount > 0 && documentCount > 0) {
      return "Ask about your attachments";
    }
    if (imageCount > 0) {
      return imageCount === 1 ? "Ask about this image" : "Ask about these images";
    }
    return documentCount === 1 ? "Ask about this document" : "Ask about these documents";
  }, [
    isFileDragOver,
    uploadedFiles,
    contextBrowserSelectionCount,
    canResume,
    isMobile,
    composerPlaceholder,
    placeholder,
  ]);
  const floatingRunStatus = layout === "floating" && !isFileDragOver
    ? floatingStatusPlaceholder
    : null;

  const authErrorMessage = (() => {
    if (!modelsError) return null;
    const msg =
      typeof modelsError === "string"
        ? modelsError
        : typeof modelsError === "object" && "error" in modelsError
          ? String((modelsError as any).error)
          : null;
    if (
      msg &&
      /not authenticated|gh auth login|cursor login|agent login/i.test(msg)
    )
      return msg;
    return null;
  })();

  const hasMessage = hasComposerMessage(goal, uploadedFiles.length, contextItems);
  const voiceStartingRef = useRef(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const voiceEnabled = !providerInactive && allowVoice && isElectron && activeDescriptor.supportsRealtime && layout !== "floating";
  const voiceBusy = voice.state.phase === "connecting" || voice.state.phase === "connected" || voice.state.phase === "ending" || voice.state.phase === "stop_failed";
  const voiceForThisRun = voiceBusy && voice.state.runId === activeRun?.id;
  const startVoice = async () => {
    if (voiceStartingRef.current) return;
    if (voiceBusy) return;
    dictation.closeMicrophone();
    voiceStartingRef.current = true;
    setVoiceStarting(true);
    try {
      const run = isNewRunTabActive ? undefined : activeRun;
      const runId = run?.id ?? await onCreateVoiceConversation?.();
      if (!runId) return;
      const account = await appApi.account.get();
      if (!account.success || !account.data) { toast.error("Could not load your account for voice chat."); return; }
      // The controller owns cancellation as soon as media preparation starts.
      // Keep the end button available while microphone permission is pending.
      voiceStartingRef.current = false;
      setVoiceStarting(false);
      await voice.start({ runId, accountId: account.data.id,
        label: run?.title || run?.goal || "Codex",
        conversationSettings: { model: selectedModelInfo?.id ?? externalSelectedModel ?? "", config: settingsConfig ?? {} },
      });
    } finally {
      voiceStartingRef.current = false;
      setVoiceStarting(false);
    }
  };
  const isRunning = !isNewRunTabActive && (activeRun?.status === "running" || activeRun?.status === "queued");
  const compactContext = !isNewRunTabActive && activeRun?.providerId === "codex" && activeRun.sessionId &&
    !activeRun.isReplica && !activeRun.isArchived && atlasAccount ? {
      disabled: isRunning || isLoading || disabled || suspended || providerInactive || voiceForThisRun,
      async onSelect() {
        try {
          const result = await appApi.runs.compactContext({
            runId: activeRun.id,
            accountId: atlasAccount.id,
            expectedTarget: { providerId: activeRun.providerId, spaceId: activeRun.spaceId ?? null },
          });
          if (!result.success) toast.error(result.error);
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Could not compact context.");
        }
      },
    } : undefined;
  const canShowSampledFollowUp = activeDescriptor.supportsFollowUpSuggestions && activeRun?.status === "succeeded" &&
    followUpTurn?.runId === activeRun.id && followUpTurn.status === "completed" &&
    (!activeRun.endedAt || new Date(followUpTurn.endedAt ?? 0) >= new Date(activeRun.endedAt)) &&
    typeof followUpTurn.metadata?.providerTurnId === "string" && followUpTurn.metadata?.inputSource !== "voice" &&
    !hasMessage;
  const followUpSource = followUpAnchor?.suggestions && activeDescriptor.supportsStoredSuggestionActions
    ? { suggestions: followUpAnchor.suggestions }
    : canShowSampledFollowUp ? { runId: followUpTurn.runId, turnId: followUpTurn.id } : undefined;
  const showFollowUp = !providerInactive && isElectron && !!activeRun && !activeRun.isReplica && !isRunning &&
    !isLoading && !disabled && !suspended && (layout !== "floating" || floatingChatMode === "details") &&
    !voiceForThisRun && !voiceStarting &&
    !runQueue?.editing && !runQueue?.queue?.messages.length;
  const canSendDuringRun = activeDescriptor.supportsTurnSteer && !!runQueue;
  const steerPending = runQueue?.queue?.mode === "steer" && runQueue.queue.messages.some((message) => message.status === "sending");
  const sendBlocked = disabled || isLoading || voiceStarting || voiceForThisRun || !!steerPending ||
    (isRunning && !canSendDuringRun) || externalSendDisabled || !!authErrorMessage || (providerInactive
      ? !handoffChoice
      : !settingsReady || (!isLoadingModels && modelDisplayNames.length === 0));
  const sendDisabled = sendBlocked || !hasMessage;
  const controls = composerControls({
    state: voice.state, runId: activeRun?.id, isNewRun: !activeRun || isNewRunTabActive,
    isRunning, canSendDuringRun, voiceEnabled, sendDisabled,
    sendLabel: runQueue?.editing ? "Save queued message"
      : isRunning && canSendDuringRun ? runQueue?.queue?.mode === "steer" && !contextAssistants.length ? "Steer active turn" : "Queue message"
      : sendLabel,
    hasMessage, preparing: voiceStarting,
    startDisabled: disabled || suspended || ((!activeRun || isNewRunTabActive) && !onCreateVoiceConversation) || !settingsReady || isLoading ||
      !!runQueue?.queue?.messages.length || !!providerSignedOut || cliUnsupported || !!authErrorMessage,
  });
  const reportActionError = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  const sendFollowUp = async (text: string) => {
    if (sendingFollowUp.current) return;
    sendingFollowUp.current = true;
    try { await onSubmit(text); }
    catch (error) { reportActionError(error); }
    finally { sendingFollowUp.current = false; }
  };
  const handlePrimaryAction = controls.primary.kind === "stop"
    ? () => { void stopComposerActivity({ stopVoice: controls.voiceActive ? voice.stop : undefined,
        stopRun: isRunning ? onStop : undefined }).catch(reportActionError); }
    : controls.primary.kind === "voice"
      ? () => { void startVoice().catch(reportActionError); }
      : submitDraft;
  const toolbar = (
    <InputToolbar
      assistantComposer={assistantComposer}
      assistantMultiline={assistantMultiline}
      primaryAction={{ ...controls.primary, onClick: handlePrimaryAction }}
      voiceMute={controls.mute && { ...controls.mute, onToggle: voice.toggleMute }}
      dictation={dictation.available && layout !== "floating" ? {
        phase: dictation.phase, progress: dictation.progress, onLevel: dictation.onLevel, toggle: dictation.toggle,
        disabled: disabled || suspended || dictation.busy || voiceBusy || voiceStarting,
      } : undefined}
      floatingChatMode={floatingChatMode}
      mode={effectiveMode}
      variant={providerVariant}
      providerInactive={composerInactive}
      handoffPicker={handoffPicker}
      renderProviders={renderProviders ?? (providerInactive ? (close) => (
        <Link to={`/settings?section=${providerVariant}`} onClick={(event) => {
          close();
          if (onOpenProviderSettings) {
            event.preventDefault();
            onOpenProviderSettings();
          }
        }}
          className="block whitespace-nowrap px-4 py-3 text-s text-primary-950 dark:text-primary">
          Enable a provider
        </Link>
      ) : undefined)}
      isLoading={isLoading}
      selectedModelDisplayName={selectedModelDisplayName}
      modelDisplayNames={modelDisplayNames}
      modelEffortLevelsByDisplayName={modelEffortLevelsByDisplayName}
      onModelChange={handleModelChange}
      isLoadingModels={isLoadingModels}
      workspacePath={workspacePath}
      permissionMode={permissionMode}
      onPermissionModeChange={handlePermissionModeChange}
      planMode={planMode}
      onPlanModeToggle={handlePlanModeToggle}
      goalMode={goalMode}
      onGoalModeToggle={showGoalButton ? handleGoalModeToggle : undefined}
      thinkingMode={thinkingMode}
      onThinkingModeToggle={handleThinkingModeToggle}
      fastMode={fastMode}
      onFastModeToggle={handleFastModeToggle}
      serviceTier={serviceTier}
      serviceTiers={serviceTiers}
      onServiceTierChange={handleServiceTierChange}
      supportsFastMode={selectedModelInfo?.supportsFastMode ?? false}
      effortLevel={effortLevel}
      onEffortLevelChange={handleEffortLevelChange}
      supportedEffortLevels={selectedModelInfo?.supportedEffortLevels}
      supportsUltracode={supportsUltracode}
      uploadedFiles={uploadedFiles}
      onUploadedFilesChange={onUploadedFilesChange ?? (() => {})}
      attachmentMode={attachmentMode}
      uploadInputRef={uploadInputRef}
      layout={compactFloating ? "floating" : "default"}
      dense={denseFloating}
    />
  );
  const noticeClassName = cn("w-full", CONTENT_COLUMN_WIDTH, providerNoticeClassName);

  return (
    <>
      {!composerInactive && (cliUnsupported ? (
        <ProviderCliUpdateNotice
          providerId={activeProviderId}
          message={`${activeDescriptor.label} CLI ${cliHealth?.version ?? ""} is not supported — Mains requires ${cliHealth?.minimumVersion ?? "a newer version"} or newer`}
          onUpdated={() => {
            void refetchModels();
            void refetchAccountInfo();
          }}
          className={noticeClassName}
        />
      ) : (
        (authErrorMessage || providerSignedOut) && (
          <ProviderAuthNotice
            variant={activeDescriptor.variant}
            title="Auth required"
            message={
              authErrorMessage ??
              `${activeDescriptor.label} CLI is not signed in`
            }
            onRecheck={() => {
              void refetchModels();
              void refetchAccountInfo();
            }}
            isRechecking={isFetchingModels || isFetchingAccountInfo}
            className={noticeClassName}
          />
        )
      ))}

      {layout !== "floating" && runQueue && <ComposerQueueCard controls={runQueue} isRunning={isRunning} />}
      {showFollowUp && followUpSource && followUpAnchor?.element.isConnected && followUpAnchor.runId === activeRun?.id && createPortal(
        <FollowUpSuggestion
          source={followUpSource}
          providerId={activeRun.providerId}
          mateBubble={assistantComposer}
          sendDisabled={sendBlocked || !canResume || unifiedMenu.visible || providerSignedOut || cliUnsupported}
          shortcutEnabled={!hasMessage}
          selectEditsDraft={assistantComposer && !!followUpAnchor.suggestions}
          onSend={sendFollowUp}
          onEdit={(text) => {
            onGoalChange(goal.trim() ? `${goal.trimEnd()}\n\n${text}` : text);
            requestAnimationFrame(() => inputRef.current?.focus({ caret: "end" }));
          }}
        />,
        followUpAnchor.element,
      )}
      <div
        className={`@container/composer relative flex min-w-0 w-full ${CONTENT_COLUMN_WIDTH} flex-col cursor-pointer transition-all
        ${layout === "floating"
          ? `rounded-[28px] text-primary-950 dark:text-primary-50 ${compactFloating ? "" : "pb-2"}`
          : assistantComposer ? "rounded-[28px] glass-surface" : "rounded-[28px] glass-surface pb-2"}
        ${layout === "default" ? "mb-4" : ""}
        ${isFileDragOver ? "ring dark:ring-primary/50 ring-primary-950/50 ring-offset-2 " : ""}`}
        onFocusCapture={(event) => {
          if (layout === "floating" && event.target instanceof HTMLElement && event.target.getAttribute("role") === "textbox") {
            onFloatingFocus?.();
          }
        }}
        onClickCapture={(event) => {
          if (layout === "floating" && event.target instanceof HTMLElement && event.target.closest('[role="textbox"]')) {
            onFloatingFocus?.();
          }
        }}
        onDragEnter={handleWrapperDragEnter}
        onDragLeave={handleWrapperDragLeave}
        onDragOver={handleWrapperDragOver}
        onDrop={handleWrapperDrop}
      >
        {layout !== "floating" && contextUsage && (
          <div className="absolute left-full bottom-2.5 ml-3 z-10">
            <ContextUsageRing key={activeRun?.id} usage={contextUsage} compactContext={compactContext}
              detailsFooter={activeRun?.providerId === "antigravity" ? <ProviderUsageContent providerId="antigravity" /> : undefined} />
          </div>
        )}
        {sendTarget && (
          <div className="flex px-4 pt-3 -mb-1">
            <ComposerSendTargetSelect target={sendTarget} onChange={onSendTargetChange} />
          </div>
        )}
        {runQueue?.editing && <div className="flex items-center justify-between gap-2 px-4 pt-3 text-xs text-primary-500">
          <span>Editing queued message</span>
          <Button onClick={runQueue.onCancelEdit} className="rounded-lg px-2 py-1 text-primary-800 hover:bg-primary-200/50 dark:text-primary-200 dark:hover:bg-primary/5">Cancel edit</Button>
        </div>}
        <ContextChips />
        {activeDescriptor.supportsAdditionalDirectories && additionalDirectories.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-4 pt-3">
            {additionalDirectories.map((folderPath) => (
              <Tooltip
                key={folderPath}
                content={folderPath}
                hideOnClick
                className="max-w-xs whitespace-normal wrap-break-word"
              >
                <Button
                  type="button"
                  aria-label={`Remove access to ${folderPath}`}
                  onClick={() => onAdditionalDirectoriesChange?.(
                    additionalDirectories.filter((entry) => entry !== folderPath),
                  )}
                  className="group/directory flex min-w-0 max-w-64 items-center gap-1.5 rounded-full button-neutral border-0 inset-ring-[0.5px] inset-ring-primary-950/10 px-2.5 py-1 text-xs text-primary-700 dark:inset-ring-primary/12 dark:text-primary-300"
                >
                  <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center">
                    <ProjectFolder className="size-3.5 group-hover/directory:hidden group-focus-visible/directory:hidden" />
                    <Close className="hidden size-3 group-hover/directory:block group-focus-visible/directory:block" />
                  </span>
                  <span className="min-w-0 truncate">{directoryName(folderPath)}</span>
                </Button>
              </Tooltip>
            ))}
          </div>
        )}
        <ComposerAttachments
          files={uploadedFiles}
          onRemove={handleRemoveUploadedFile}
          className={compactFloating ? "pl-8 pr-3" : undefined}
        />
        {/* The compact row reserves each control's actual width, including speed labels. */}
        <div className={assistantComposer ? "relative grid grid-cols-[2rem_minmax(0,1fr)_minmax(2rem,auto)] items-end gap-x-2 px-2 py-2" : compactFloating
          ? "relative grid grid-cols-[2rem_minmax(0,1fr)_auto] items-end gap-x-1 px-3 py-2"
          : "relative"}>
          <div ref={assistantEditorRef} className={assistantComposer
            ? assistantMultiline ? "relative col-span-3 col-start-1 row-start-1 min-w-0 ml-2 mr-18" : "relative col-start-2 row-start-1 min-w-0"
            : compactFloating ? "relative col-start-2 row-start-1 min-w-0" : "contents"}>
            <RichInputForm
              ref={inputRef}
              query={goal}
              onQueryChange={handleEditorChange}
              onSubmit={submitDraft}
              submitDisabled={sendDisabled}
              disabled={disabled}
              ariaLabel={inputLabel}
              onSkillChipsChange={handleSkillChipsChange}
              onFileChipsChange={handleFileChipsChange}
              onCodeChipsChange={handleCodeChipsChange}
              onFileChipClick={openFile}
              onSkillChipClick={openInlineMention}
              onCaretContextChange={handleCaretContext}
              onPasteFiles={handlePasteFiles}
              onRecall={recallPrompt}
              skillChipMap={skillChipMap}
              fileChipMap={fileChipMap}
              codeChipMap={codeChipMap}
              placeholder={floatingRunStatus || inputPlaceholder}
              placeholderTone={assistantComposer ? "subtle" : "faint"}
              placeholderIcon={floatingRunStatus
                ? <AsciiSpinner
                    variant={providerVariant}
                    kind={activeRun?.status === "queued" ? "circle" : "square"}
                  />
                : undefined}
              focusShortcutLabel={assistantComposer || layout === "floating" ? undefined : focusComposerShortcut}
              compact={compactFloating || assistantComposer}
              dense={denseFloating}
            />
            <UnifiedContextDropdown
              isOpen={unifiedMenu.visible}
              trigger={unifiedMenu.trigger}
              providerId={activeProviderId}
              filterText={unifiedMenu.filter}
              workspacePath={workspacePath}
              commands={providerCommands}
              assistantOverview={canMentionMates ? assistantOverview : undefined}
              onSelectAssistant={canMentionMates ? selectAssistant : undefined}
              atlasPages={atlasSuggestions}
              isLoadingAtlasPages={wantsAtlasPages && (waitingForMentionQuery || atlasLibrary.isFetching)}
              onSelectAtlasPage={selectAtlasPage}
              chats={chatSuggestions}
              isLoadingChats={wantsChats && (waitingForMentionQuery || mentionableChats.isFetching)}
              onSelectChat={selectChat}
              skills={providerSkills}
              isLoadingSkills={isLoadingSkills}
              onSelectCommand={handleSlashCommandSelect}
              onSelectSkill={handleUnifiedSkillSelect}
              onSelectFile={handleUnifiedFileSelect}
              onNavigateFile={handleUnifiedFileNavigate}
              onClose={() => updateUnifiedMenu({ visible: false, filter: "" })}
              dropdownRef={unifiedContextDropdownRef}
            />
          </div>
          {(compactFloating || assistantComposer) && toolbar}
        </div>
        {!compactFloating && !assistantComposer && toolbar}
      </div>
      {dictation.hint && <DictationLanguageHint {...dictation.hint} />}
    </>
  );
}
