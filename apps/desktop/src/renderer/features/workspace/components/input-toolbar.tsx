import { useState, useRef, useCallback, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { getProviderVariant } from "@/lib/provider-variants";
import { HandoffModelSelect, type HandoffPicker } from "./handoff-model-select";
import { ComposerPermissionDropdown } from "./composer-permission-dropdown";
import { useIsMobile } from "@/lib/platform";
import { useModeConfig } from "@/hooks/use-mode-config";
import {
  CompactComposerControls,
  DictationButton,
  SendButton,
  ModelSelectDropdown,
  FileUploadDropdown,
  FastModeButton,
  ServiceTierSelect,
  GoalButton,
  FILE_TYPES,
  type UploadedFile,
  Input,
  Button,
} from "@/components/ui";
import { useClickOutside } from "@/hooks/use-click-outside";
import type { FloatingChatMode } from "../../../../shared/floating-chat";
import type { EffortLevel } from "@mains/contracts/effort-levels";
import type { ModeId } from "@mains/contracts/modes";
import { Microphone, Plus } from "@/components/ui/icons";
import { VoiceMuteButton } from "./voice-mute-button";
import type { ComposerPrimaryAction } from "../lib/composer-controls";
import type { ComposerDictation } from "../hooks/use-composer-dictation";
import type { ModelServiceTier } from "@mains/contracts/run-settings";
import type { ProviderVariant } from "@/lib/provider-variants";

interface InputToolbarProps {
  assistantComposer?: boolean;
  assistantMultiline?: boolean;
  primaryAction: ComposerPrimaryAction & { onClick: () => void };
  voiceMute?: { muted: boolean; disabled: boolean; onToggle: () => void };
  /** Absent where dictation is unavailable. */
  dictation?: Pick<ComposerDictation, "phase" | "progress" | "onLevel" | "toggle"> & { disabled: boolean };
  variant: ProviderVariant;
  mode?: ModeId;
  providerInactive?: boolean;
  handoffPicker?: HandoffPicker;
  renderProviders?: (close: () => void) => ReactNode;
  isLoading: boolean;
  // Model
  selectedModelDisplayName: string;
  modelDisplayNames: string[];
  modelEffortLevelsByDisplayName: Record<
    string,
    EffortLevel[] | undefined
  >;
  onModelChange: (displayName: string) => void;
  isLoadingModels: boolean;
  // Permission mode (Claude only)
  workspacePath?: string;
  permissionMode: string;
  onPermissionModeChange: (mode: string) => void;
  // Plan mode (Codex only) — runs alongside the sandbox mode
  planMode?: boolean;
  onPlanModeToggle?: () => void;
  // Goal mode (Codex only) — registers the prompt as the thread's tracked goal
  goalMode?: boolean;
  onGoalModeToggle?: () => void;
  // Thinking mode (Claude only)
  thinkingMode: boolean;
  onThinkingModeToggle: () => void;
  // Fast mode (Claude only)
  fastMode: boolean;
  onFastModeToggle: () => void;
  supportsFastMode: boolean;
  serviceTier?: string;
  serviceTiers?: ModelServiceTier[];
  onServiceTierChange?: (id: string) => void;
  // Effort level (Claude only)
  effortLevel: string;
  onEffortLevelChange: (level: string) => void;
  supportedEffortLevels?: EffortLevel[];
  // Ultracode (Claude only) — bottom entry of the effort dropdown
  supportsUltracode?: boolean;
  // File uploads
  uploadedFiles: UploadedFile[];
  onUploadedFilesChange: (files: UploadedFile[]) => void;
  attachmentMode?: "all" | "images";
  uploadInputRef?: RefObject<HTMLInputElement | null>;
  layout?: "default" | "floating";
  dense?: boolean;
  floatingChatMode?: FloatingChatMode;
}

export function InputToolbar({
  assistantComposer = false,
  assistantMultiline = false,
  primaryAction,
  voiceMute,
  dictation,
  variant,
  mode,
  providerInactive,
  handoffPicker,
  renderProviders,
  isLoading,
  selectedModelDisplayName,
  modelDisplayNames,
  modelEffortLevelsByDisplayName,
  onModelChange,
  isLoadingModels,
  workspacePath,
  permissionMode,
  onPermissionModeChange,
  planMode,
  onPlanModeToggle,
  goalMode,
  onGoalModeToggle,
  thinkingMode,
  onThinkingModeToggle,
  fastMode,
  onFastModeToggle,
  supportsFastMode,
  serviceTier,
  serviceTiers,
  onServiceTierChange,
  effortLevel,
  onEffortLevelChange,
  supportedEffortLevels,
  supportsUltracode,
  uploadedFiles,
  onUploadedFilesChange,
  attachmentMode = "all",
  uploadInputRef,
  layout = "default",
  dense = false,
  floatingChatMode,
}: InputToolbarProps) {
  const isMobile = useIsMobile();
  const modeConfig = useModeConfig(mode);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [showFileDropdown, setShowFileDropdown] = useState(false);
  const [showPermissionDropdown, setShowPermissionDropdown] = useState(false);
  const permissionDropdownRef = useRef<HTMLDivElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const fileDropdownRef = useRef<HTMLDivElement>(null);
  const internalFileInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = uploadInputRef ?? internalFileInputRef;
  const previousFloatingChatMode = useRef(floatingChatMode);

  useLayoutEffect(() => {
    const previousMode = previousFloatingChatMode.current;
    previousFloatingChatMode.current = floatingChatMode;
    if (layout !== "floating" || previousMode === floatingChatMode) return;
    setShowModelDropdown(false);
    setShowFileDropdown(false);
    setShowPermissionDropdown(false);
  }, [floatingChatMode, layout]);

  useClickOutside(fileDropdownRef, () => {
    if (showFileDropdown) setShowFileDropdown(false);
  });

  useClickOutside(permissionDropdownRef, () => {
    if (showPermissionDropdown) setShowPermissionDropdown(false);
  });

  const openFilePicker = (accept: string) => {
    if (fileInputRef.current) {
      fileInputRef.current.accept = accept;
      fileInputRef.current.click();
    }
    setShowFileDropdown(false);
  };

  const handleImageUpload = () => {
    openFilePicker(FILE_TYPES.IMAGE);
  };

  const handleDocumentUpload = () => {
    openFilePicker(FILE_TYPES.DOCUMENT);
  };

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      const newFiles: UploadedFile[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const isImage = file.type.startsWith("image/");
        if (attachmentMode === "images" && !isImage) continue;
        const uploaded: UploadedFile = {
          file,
          type: isImage ? "image" : "document",
          preview: isImage ? URL.createObjectURL(file) : undefined,
        };
        newFiles.push(uploaded);
      }

      onUploadedFilesChange([...uploadedFiles, ...newFiles]);
      // Reset so the same file can be selected again
      e.target.value = "";
    },
    [uploadedFiles, onUploadedFilesChange, attachmentMode],
  );

  const uploadButton = attachmentMode === "images" ? (
    <Button aria-label="Upload image" onClick={handleImageUpload}
      className="flex size-8 items-center justify-center rounded-full text-primary-600 hover:bg-primary/5 dark:text-primary-300">
      <Plus className="size-5" />
    </Button>
  ) : (
    <FileUploadDropdown isOpen={showFileDropdown} onToggle={() => setShowFileDropdown(!showFileDropdown)}
      onImageUpload={handleImageUpload} onDocumentUpload={handleDocumentUpload} dropdownRef={fileDropdownRef}
      openUpward compact={layout === "floating" || assistantComposer}
      triggerIcon={assistantComposer ? <Plus className="size-5" aria-hidden="true" /> : undefined} />
  );
  const uploadInput = <Input variant="bare" ref={fileInputRef} type="file" className="hidden"
    aria-label={attachmentMode === "images" ? "Upload images" : "Upload files"}
    accept={attachmentMode === "images" ? FILE_TYPES.IMAGE : undefined} multiple onChange={handleFileChange} />;

  const mateColor = assistantComposer
    ? "text-[color:color-mix(in_srgb,var(--mate-color)_60%,var(--color-primary-950))] dark:text-[color:var(--mate-color)]"
    : undefined;
  const actionButtons = (
    <>
      {dictation && <DictationButton phase={dictation.phase} progress={dictation.progress} disabled={dictation.disabled}
        onToggle={dictation.toggle} onLevel={dictation.onLevel} className={mateColor} />}
      {voiceMute && <VoiceMuteButton {...voiceMute} className={mateColor} />}
      <SendButton
        loading={primaryAction.kind === "send" && isLoading}
        showStop={primaryAction.kind === "stop"}
        label={primaryAction.label}
        stopLabel={primaryAction.label}
        onSubmit={primaryAction.onClick}
        onStop={primaryAction.onClick}
        disabled={primaryAction.disabled}
        stopDisabled={primaryAction.disabled}
        icon={<Microphone aria-hidden="true" />}
        showCustomIcon={primaryAction.kind === "voice"}
        compact={layout === "floating" || assistantComposer}
        className={assistantComposer ? "bg-(--mate-color) text-action-foreground dark:bg-(--mate-color) dark:text-action-foreground" : undefined}
      />
    </>
  );

  const speedControl = serviceTiers && serviceTiers.length > 1 && onServiceTierChange
    ? <ServiceTierSelect value={serviceTier ?? "default"} options={serviceTiers} onChange={onServiceTierChange} compact={layout === "floating" || assistantComposer} />
    : supportsFastMode ? <FastModeButton fastMode={fastMode} onToggle={onFastModeToggle} compact={layout === "floating" || assistantComposer} /> : null;

  if (assistantComposer) {
    return <div className="contents">
      <div className={`col-start-1 flex h-8 items-center ${assistantMultiline ? "row-start-2 mt-2" : "row-start-1"}`}>
        {uploadButton}{uploadInput}
      </div>
      <div className={`col-start-3 flex h-8 items-center justify-end ${assistantMultiline ? "row-start-2 mt-2" : "row-start-1"}`}>
        {actionButtons}
      </div>
    </div>;
  }

  const dropdown = {
    isOpen: showModelDropdown,
    onToggle: () => setShowModelDropdown(!showModelDropdown),
    onClose: () => setShowModelDropdown(false),
    dropdownRef: modelDropdownRef,
    openUpward: true,
    iconOnly: layout === "floating",
  };
  const modelPicker = handoffPicker ? (
    <HandoffModelSelect {...dropdown} picker={handoffPicker}
      trigger={{ model: selectedModelDisplayName, variant, effortLevel, thinkingMode }} />
  ) : (
    <ModelSelectDropdown {...dropdown}
      providerInactive={providerInactive}
      renderProviders={renderProviders}
      model={selectedModelDisplayName}
      models={modelDisplayNames}
      modelEffortLevelsByModel={modelEffortLevelsByDisplayName}
      onModelChange={onModelChange}
      thinkingMode={thinkingMode}
      effortLevel={effortLevel}
      onEffortLevelChange={onEffortLevelChange}
      onThinkingModeToggle={onThinkingModeToggle}
      isLoading={isLoadingModels}
      variant={variant}
    />
  );

  if (layout === "floating") {
    return (
      <div className="contents">
        <div className="col-start-1 row-start-1 flex h-8 items-center">
          {uploadButton}
          {uploadInput}
        </div>
        <div className="col-start-3 row-start-1 flex h-8 items-center gap-0 *:shrink-0">
          {modelPicker}
          {!providerInactive && speedControl}
          {!providerInactive && modeConfig.showPermissionControls && <ComposerPermissionDropdown workspacePath={workspacePath}
            permissionMode={permissionMode}
            onPermissionModeChange={onPermissionModeChange}
            isOpen={showPermissionDropdown}
            onToggle={() => setShowPermissionDropdown(!showPermissionDropdown)}
            dropdownRef={permissionDropdownRef}
            variant={variant}
            planMode={modeConfig.showPlanControls ? planMode : false}
            onPlanModeToggle={modeConfig.showPlanControls ? onPlanModeToggle : undefined}
            goalMode={goalMode}
            iconOnly
          />}
          {/* Balance the visible gap beside the filled circle with the icon buttons' inset. */}
          <div className="ml-1 flex items-center gap-1">
            {actionButtons}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-w-0 px-3 ${dense ? "pt-1" : "pt-6"}`}>
      <div className="flex min-w-0 w-full items-end justify-between">
        {/* Wrap within the chat pane, leaving send/stop its own fixed space. */}
        <div className="relative ml-1 flex min-w-0 flex-1 flex-wrap items-center gap-0.5 gap-y-1.5 pr-2 *:max-w-full *:shrink-0">
          {uploadButton}
          {uploadInput}
          {isMobile && !providerInactive && !handoffPicker ? (
            <CompactComposerControls
              renderProviders={renderProviders}
              variant={variant}
              model={selectedModelDisplayName}
              models={modelDisplayNames}
              onModelChange={onModelChange}
              isLoadingModels={isLoadingModels}
              thinkingMode={thinkingMode}
              effortLevel={effortLevel}
              onEffortLevelChange={onEffortLevelChange}
              onThinkingModeToggle={onThinkingModeToggle}
              supportedEffortLevels={supportedEffortLevels}
              supportsUltracode={supportsUltracode}
              fastMode={fastMode}
              onFastModeToggle={onFastModeToggle}
              supportsFastMode={supportsFastMode}
              serviceTier={serviceTier}
              serviceTiers={serviceTiers}
              onServiceTierChange={onServiceTierChange}
            />
          ) : (
            <>
              {modelPicker}
              {!providerInactive && speedControl}
            </>
          )}
          {!providerInactive && modeConfig.showPermissionControls && (
            <ComposerPermissionDropdown workspacePath={workspacePath}
              permissionMode={permissionMode}
              onPermissionModeChange={onPermissionModeChange}
              isOpen={showPermissionDropdown}
              onToggle={() => setShowPermissionDropdown(!showPermissionDropdown)}
              dropdownRef={permissionDropdownRef}
              variant={variant}
              // The plan row lives inside this dropdown, so it needs its own
              // gate: a mode may keep the permission menu and still have no
              // plan (the harness pins it off there).
              planMode={modeConfig.showPlanControls ? planMode : false}
              onPlanModeToggle={
                modeConfig.showPlanControls ? onPlanModeToggle : undefined
              }
              goalMode={goalMode}
            />
          )}
          {!providerInactive && getProviderVariant(variant).supportsGoalMode &&
            modeConfig.showGoalControls &&
            onGoalModeToggle && (
              <GoalButton goalMode={!!goalMode} onToggle={onGoalModeToggle} />
            )}
        </div>
        <div className="flex shrink-0 items-center pb-0.5">
          {actionButtons}
        </div>
      </div>
    </div>
  );
}
