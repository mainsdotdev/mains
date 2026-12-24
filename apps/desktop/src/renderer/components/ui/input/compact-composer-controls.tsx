import { formatEffortLevel } from "@/lib/format";
import { useRef, useState, type ReactNode } from "react";
import { ModelMenu } from "./model-menu";
import { Button } from "../button";
import Text from "../text";
import { ArrowUp, Brain, BoltFill, Check } from "../icons";
import { Bolt } from "../icons/space";
import { useClickOutside } from "@/hooks/use-click-outside";
import { getModelIcon } from "@/lib/model-icons";
import { formatComposerModelName, formatModelDisplayName, hasProviderQualifiedModels, groupModelsByOpenCodeProvider, openCodeModelParts, selectableModelNames } from "@/lib/model-display";
import type { ProviderVariant } from "@/lib/provider-variants";
import { ULTRACODE_GRADIENT_TEXT } from "./ultracode-styles";
import type { EffortLevel } from "@mains/contracts/effort-levels";
import type { ModelServiceTier } from "@mains/contracts/run-settings";

interface CompactComposerControlsProps {
  variant: ProviderVariant;
  renderProviders?: (close: () => void) => ReactNode;
  model: string;
  models: string[];
  onModelChange: (model: string) => void;
  isLoadingModels: boolean;
  thinkingMode: boolean;
  effortLevel: string;
  onEffortLevelChange: (level: string) => void;
  onThinkingModeToggle: () => void;
  supportedEffortLevels?: EffortLevel[];
  supportsUltracode?: boolean;
  fastMode: boolean;
  onFastModeToggle: () => void;
  supportsFastMode: boolean;
  serviceTier?: string;
  serviceTiers?: ModelServiceTier[];
  onServiceTierChange?: (id: string) => void;
}

/** A heading between groups of rows in the menu. */
const Section = ({ children }: { children: ReactNode }) => (
  <Text
    as="div"
    size="xxs"
    tone="subtle"
    className="px-2.5 pt-2.5 pb-1 uppercase tracking-wide"
  >
    {children}
  </Text>
);

const ROW =
  "w-full flex items-center gap-2 text-left px-2.5 py-2 text-sm cursor-pointer transition-colors";
const ROW_ACTIVE =
  "bg-primary-200/60 dark:bg-primary-200/10 text-primary-950 dark:text-primary";
const ROW_IDLE =
  "hover:bg-primary-200/30 dark:hover:bg-primary-800 text-primary-700 dark:text-primary-300";

/**
 * Mobile-only: merges model + reasoning effort + fast (speed) into a single flat
 * dropdown so the composer toolbar doesn't overflow with separate chips. Flat
 * sections (not hover flyouts) because the shared {@link DropdownMenuSub} opens on
 * hover and flies out sideways — neither works on touch / narrow screens.
 * Desktop keeps the individual chips.
 */
export function CompactComposerControls({
  variant,
  renderProviders,
  model,
  models,
  onModelChange,
  isLoadingModels,
  thinkingMode,
  effortLevel,
  onEffortLevelChange,
  onThinkingModeToggle,
  supportedEffortLevels,
  supportsUltracode,
  fastMode,
  onFastModeToggle,
  supportsFastMode,
  serviceTier,
  serviceTiers,
  onServiceTierChange,
}: CompactComposerControlsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  useClickOutside(containerRef, () => setIsOpen(false));

  const modelList = selectableModelNames(models, variant);
  const displayModel = formatComposerModelName(model, variant);
  const hasEffortLevels =
    !!supportedEffortLevels && supportedEffortLevels.length > 0;
  const selectedEffortLabel =
    thinkingMode && effortLevel ? formatEffortLevel(effortLevel) : "";
  const selectedSpeedLabel = serviceTier && serviceTier !== "default"
    ? serviceTiers?.find((tier) => tier.id === serviceTier)?.name : undefined;

  return (
    <div className="relative min-w-0 max-w-full animate-blur-reveal" ref={containerRef}>
      <Button
        type="button"
        tooltip="Model & thinking"
        onClick={() => setIsOpen((o) => !o)}
        className="flex min-w-0 max-w-full items-center gap-1 px-2 py-1 rounded-full text-sm cursor-pointer text-primary-950 dark:text-primary hover:bg-primary-200/30 dark:hover:bg-primary-800 transition-colors"
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <span className="inline-flex shrink-0">{getModelIcon(displayModel, variant)}</span>
        <span className="min-w-0 max-w-36 truncate @max-[360px]/composer:max-w-20">
          {isLoadingModels && !displayModel ? "…" : displayModel}
          {selectedEffortLabel && (
            <span
              className={`capitalize @max-[480px]/composer:hidden ${
                effortLevel === "ultracode"
                  ? `font-medium ${ULTRACODE_GRADIENT_TEXT}`
                  : "font-normal text-primary-600 dark:text-primary-400"
              }`}
            >
              {" "}
              {selectedEffortLabel}
            </span>
          )}
        </span>
        {selectedSpeedLabel && <span className="text-xs font-medium text-accent">{selectedSpeedLabel}</span>}
        <ArrowUp className="size-3.5 shrink-0 rotate-180" />
      </Button>

      <ModelMenu
        isOpen={isOpen}
        triggerRef={containerRef}
        openUpward
        compact
        renderProviders={renderProviders}
        onClose={() => setIsOpen(false)}
      >
        <div key={variant} className={`${renderProviders ? "h-full" : "max-h-[60vh]"} overflow-y-auto overscroll-contain noscrollbar rounded-2xl py-1`}>
          {renderProviders && !modelList.length && (
            <Text as="div" size="s" tone="muted" role="status" className="px-3 py-2">
              {isLoadingModels ? "Loading models…" : "No models available"}
            </Text>
          )}
          {modelList.length > 0 && (
            <>
              {!hasProviderQualifiedModels(variant) && <Section>Model</Section>}
              {(hasProviderQualifiedModels(variant) ? groupModelsByOpenCodeProvider(modelList) : [{ provider: "", models: modelList }]).map((group) => (
                <div key={group.provider || "models"}>
                  {group.provider && <Section>{group.provider}</Section>}
              {group.models.map((m) => {
                const parts = hasProviderQualifiedModels(variant) ? openCodeModelParts(m) : null;
                const name = parts?.name ?? formatModelDisplayName(m, variant);
                const active = model === m;
                return (
                  <Button
                    key={m}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      onModelChange(m);
                      setIsOpen(false);
                    }}
                    className={`${ROW} ${active ? ROW_ACTIVE : ROW_IDLE}`}
                  >
                    {getModelIcon(name, variant)}
                    <span className="flex-1 truncate">{name}</span>
                    {active && <Check className="size-3.5 shrink-0" />}
                  </Button>
                );
              })}
                </div>
              ))}
            </>
          )}

          {hasEffortLevels ? (
            <>
              <Section>{variant === "pi" ? "Thinking Level" : "Reasoning"}</Section>
              {variant !== "codex" && variant !== "pi" && (
                <Button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!thinkingMode}
                  onClick={() => {
                    onEffortLevelChange("");
                    setIsOpen(false);
                  }}
                  className={`${ROW} ${!thinkingMode ? ROW_ACTIVE : ROW_IDLE}`}
                >
                  <span className="flex-1">Off</span>
                  {!thinkingMode && <Check className="size-3.5 shrink-0" />}
                </Button>
              )}
              {supportedEffortLevels!.map((level) => {
                const active = thinkingMode && effortLevel === level;
                return (
                  <Button
                    key={level}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      onEffortLevelChange(level);
                      setIsOpen(false);
                    }}
                    className={`${ROW} capitalize ${active ? ROW_ACTIVE : ROW_IDLE}`}
                  >
                    <Brain className="size-3.5 shrink-0" />
                    <span className="flex-1">{formatEffortLevel(level)}</span>
                    {active && <Check className="size-3.5 shrink-0" />}
                  </Button>
                );
              })}
              {supportsUltracode && variant === "claude" && (
                <Button
                  type="button"
                  role="menuitemradio"
                  aria-checked={thinkingMode && effortLevel === "ultracode"}
                  onClick={() => {
                    onEffortLevelChange("ultracode");
                    setIsOpen(false);
                  }}
                  className={`${ROW} ${thinkingMode && effortLevel === "ultracode" ? ROW_ACTIVE : ROW_IDLE}`}
                >
                  <Brain
                    className={`size-3.5 shrink-0 ${
                      thinkingMode && effortLevel === "ultracode"
                        ? "text-accent"
                        : ""
                    }`}
                  />
                  <span
                    className={`flex-1 ${
                      thinkingMode && effortLevel === "ultracode"
                        ? `font-medium ${ULTRACODE_GRADIENT_TEXT}`
                        : ""
                    }`}
                  >
                    Ultracode
                  </span>
                  {thinkingMode && effortLevel === "ultracode" && (
                    <Check className="size-3.5 shrink-0" />
                  )}
                </Button>
              )}
            </>
          ) : variant === "claude" ? (
            <>
              <Section>Thinking</Section>
              <Button
                type="button"
                role="menuitemcheckbox"
                aria-checked={thinkingMode}
                onClick={() => {
                  onThinkingModeToggle();
                  setIsOpen(false);
                }}
                className={`${ROW} ${thinkingMode ? ROW_ACTIVE : ROW_IDLE}`}
              >
                <Brain className="size-3.5 shrink-0" />
                <span className="flex-1">{thinkingMode ? "On" : "Off"}</span>
                {thinkingMode && <Check className="size-3.5 shrink-0" />}
              </Button>
            </>
          ) : null}

          {serviceTiers && serviceTiers.length > 1 && onServiceTierChange ? (
            <>
              <Section>Speed</Section>
              {serviceTiers.map((tier) => (
                <Button key={tier.id} type="button" role="menuitemradio" aria-checked={serviceTier === tier.id}
                  onClick={() => { onServiceTierChange(tier.id); setIsOpen(false); }}
                  className={`${ROW} ${serviceTier === tier.id ? ROW_ACTIVE : ROW_IDLE}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block">{tier.name}</span>
                    {tier.description && <span className="block text-xs text-primary-500">{tier.description}</span>}
                  </span>
                  {serviceTier === tier.id && <Check className="size-3.5 shrink-0" />}
                </Button>
              ))}
            </>
          ) : supportsFastMode && (
            <>
              <Section>Speed</Section>
              <Button
                type="button"
                role="menuitemcheckbox"
                aria-checked={fastMode}
                onClick={() => {
                  onFastModeToggle();
                  setIsOpen(false);
                }}
                className={`${ROW} ${fastMode ? ROW_ACTIVE : ROW_IDLE}`}
              >
                {fastMode ? (
                  <BoltFill className="size-4 shrink-0 text-violet-500 dark:text-violet-400" />
                ) : (
                  <Bolt className="size-4 shrink-0" />
                )}
                <span className="flex-1">Fast</span>
                {fastMode && <Check className="size-3.5 shrink-0" />}
              </Button>
            </>
          )}
        </div>
      </ModelMenu>
    </div>
  );
}
