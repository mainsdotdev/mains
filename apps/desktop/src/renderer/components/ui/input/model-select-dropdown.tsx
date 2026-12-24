import {
  RefObject,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "../button";
import { moveMenuFocus } from "../dropdown-menu";
import { Input } from "../input";
import Text from "../text";
import { MODEL_MENU_GAP, ModelMenu, PROVIDER_MENU_HEIGHT } from "./model-menu";
import { useClickOutside } from "@/hooks/use-click-outside";
import { cn } from "@/lib/cn";
import { getModelIcon } from "@/lib/model-icons";
import { formatComposerModelName, formatModelDisplayName, hasProviderQualifiedModels, groupModelsByOpenCodeProvider, selectableModelNames } from "@/lib/model-display";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";
import { formatEffortLevel } from "@/lib/format";
import { ArrowUp, Brain, Check } from "../icons";
import { ULTRACODE_GRADIENT_TEXT } from "./ultracode-styles";
import type { EffortLevel } from "@mains/contracts/effort-levels";

// ─────────────────────────────────────────────────────────────
// Submenu travel ("safe triangle")
//
// The effort submenu is bottom-aligned to the model menu and taller than it,
// so reaching an entry near its top means moving diagonally up-and-right —
// straight across the model rows above the anchor. Plain `mouseenter` rebinds
// the submenu to every row crossed, and the effort click then lands on the
// wrong model (pick Sonnet's effort, end up on Fable).
//
// Fix: while the pointer is inside the corridor between where the submenu
// opened and the submenu's near edge, treat a row it crosses as travel rather
// than intent — the row only takes over if the pointer settles on it.
// ─────────────────────────────────────────────────────────────

interface Point {
  x: number;
  y: number;
}

interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** How long the pointer must rest on a crossed row before it takes over. */
const SUBMENU_TRAVEL_DWELL_MS = 90;

/** Vertical slack on the corridor's base, in px. */
const SAFE_TRIANGLE_PADDING = 12;

function triangleSide(p: Point, a: Point, b: Point): number {
  return (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
}

/**
 * Is `pointer` inside the triangle spanned by `anchor` (where the pointer was
 * when the submenu opened) and the submenu's near edge?
 *
 * Inside means "on its way to the submenu"; outside means the pointer is
 * genuinely browsing the model list. Exported for tests — no DOM access.
 */
export function isPointerHeadingToSubmenu(
  pointer: Point,
  anchor: Point,
  submenu: Edges,
  padding: number = SAFE_TRIANGLE_PADDING,
): boolean {
  // The submenu flips to the left of the model menu when it doesn't fit on the
  // right; the near edge is whichever side faces the anchor.
  const edgeX = submenu.left >= anchor.x ? submenu.left : submenu.right;
  const top: Point = { x: edgeX, y: submenu.top - padding };
  const bottom: Point = { x: edgeX, y: submenu.bottom + padding };

  const d1 = triangleSide(pointer, anchor, top);
  const d2 = triangleSide(pointer, top, bottom);
  const d3 = triangleSide(pointer, bottom, anchor);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

export function effortSubmenuLeft(
  menu: Pick<Edges, "left" | "right">,
  panelWidth: number,
  viewportWidth: number,
  preferLeft: boolean,
): number {
  const gap = MODEL_MENU_GAP;
  if (preferLeft || menu.right + gap + panelWidth > viewportWidth - 8) {
    return Math.max(8, menu.left - panelWidth - gap);
  }
  return menu.right + gap;
}

type ModelSelectDropdownProps = {
  model: string;
  /** Keep the current choice visible while browsing another provider's catalog. */
  trigger?: { model: string; variant: ProviderVariant; thinkingMode: boolean; effortLevel: string };
  providerInactive?: boolean;
  renderProviders?: (close: () => void) => ReactNode;
  models: string[];
  modelEffortLevelsByModel: Record<string, EffortLevel[] | undefined>;
  /** With no separate effort handler, commit a hovered model and level together. */
  onModelChange: (model: string, effort?: string) => void;
  thinkingMode: boolean;
  effortLevel: string;
  isOpen: boolean;
  onToggle: () => void;
  onClose?: () => void;
  dropdownRef: RefObject<HTMLDivElement | null>;
  openUpward?: boolean;
  isLoading?: boolean;
  variant?: ProviderVariant;
  iconOnly?: boolean;
  triggerClassName?: string;
  allowUltracode?: boolean;
  /** Bound both model and effort lists; compact forms can use a shorter menu. */
  maxMenuHeight?: number;
} & (
  | {
      field?: never;
      onEffortLevelChange: (level: string) => void;
      onThinkingModeToggle: () => void;
    }
  | {
      /** Form fields anchor a searchable menu outside their scroll container. */
      field: { label: string; placeholder: string; disabled?: boolean; alignRight?: boolean };
      onEffortLevelChange?: never;
      onThinkingModeToggle?: never;
    }
);

type ModelSelectFieldProps = Pick<ModelSelectDropdownProps,
  "model" | "models" | "modelEffortLevelsByModel" | "effortLevel" | "onModelChange" | "variant" | "triggerClassName"
> & { "aria-label": string; placeholder: string; disabled?: boolean };

/** A single form value, even when an effort is picked without clicking its model first. */
export function ModelSelectField({ "aria-label": label, placeholder, disabled, ...props }: ModelSelectFieldProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ upward: boolean; right: boolean; height: number }>();
  // A portaled menu must not stay behind when the form scrolls away.
  useEffect(() => {
    if (!placement) return;
    const close = () => setPlacement(undefined);
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(dropdownRef.current)) close();
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [placement]);

  const toggle = () => {
    const bounds = dropdownRef.current?.getBoundingClientRect();
    if (placement || !bounds) return setPlacement(undefined);
    const below = window.innerHeight - bounds.bottom;
    const heightLimit = 320;
    const gap = 8;
    const menuWidth = 224; // w-56 in ModelMenu
    const upward = below < heightLimit + 2 * gap && bounds.top > below;
    setPlacement({
      upward,
      right: bounds.left + menuWidth + gap > window.innerWidth,
      height: Math.min(heightLimit, (upward ? bounds.top : below) - 2 * gap),
    });
  };
  return <ModelSelectDropdown {...props}
    field={{ label, placeholder, disabled, alignRight: placement?.right }}
    dropdownRef={dropdownRef} isOpen={!!placement && !disabled} openUpward={placement?.upward}
    maxMenuHeight={placement?.height} onToggle={toggle} onClose={() => setPlacement(undefined)}
    thinkingMode={!!props.effortLevel} allowUltracode={false} />;
}

export function ModelSelectDropdown({
  model,
  field,
  trigger,
  providerInactive = false,
  renderProviders,
  models,
  modelEffortLevelsByModel,
  onModelChange,
  thinkingMode,
  effortLevel,
  onEffortLevelChange,
  onThinkingModeToggle,
  isOpen,
  onToggle,
  onClose,
  dropdownRef,
  openUpward = false,
  isLoading = false,
  variant,
  iconOnly = false,
  triggerClassName,
  allowUltracode = true,
  maxMenuHeight = renderProviders ? PROVIDER_MENU_HEIGHT : 320,
}: ModelSelectDropdownProps) {
  const [search, setSearch] = useState("");
  const catalog = selectableModelNames(models, variant);
  const query = search.trim().toLowerCase();
  const modelList = query ? catalog.filter(name =>
    formatModelDisplayName(name, variant).toLowerCase().includes(query)) : catalog;
  const noModels = !trigger && !providerInactive && !isLoading && catalog.length === 0;
  const current = trigger ?? { model, variant, thinkingMode, effortLevel };
  const displayModel = formatComposerModelName(current.model, current.variant);
  const unavailable = !renderProviders && (noModels || (isLoading && !displayModel));
  const selectedModelUsesThinkingToggle =
    current.variant === "claude" && (trigger ? !current.effortLevel : !modelEffortLevelsByModel[model]?.length);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const effortMenuRef = useRef<HTMLDivElement>(null);
  /** The submenu's "<model> · Effort" caption — measured to offset the panel. */
  const effortMenuHeaderRef = useRef<HTMLDivElement>(null);
  const effortCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Latest pointer position over the model list, for the safe-triangle test. */
  const pointerRef = useRef<Point | null>(null);
  /** Where the pointer was when the open submenu was bound — the corridor apex. */
  const travelAnchorRef = useRef<Point | null>(null);
  /** A row crossed mid-travel, waiting to see whether the pointer settles. */
  const pendingRowRef = useRef<{
    model: string;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const [hoveredModel, setHoveredModel] = useState<string | null>(null);
  const [effortMenuPosition, setEffortMenuPosition] = useState<{
    /** Top of the anchor row — the line the first selectable entry lines up with. */
    anchorTop: number;
    /**
     * Applied top: `anchorTop` lifted by the caption's height and clamped into
     * the viewport, both resolved from measurements once the submenu renders.
     */
    top: number;
    left: number;
  } | null>(null);
  const [previousIsOpen, setPreviousIsOpen] = useState(isOpen);
  if (previousIsOpen !== isOpen) {
    setPreviousIsOpen(isOpen);
    if (!isOpen) {
      setSearch("");
      setHoveredModel(null);
      setEffortMenuPosition(null);
    }
  }
  /**
   * Whether choosing this model opens the effort / thinking submenu.
   *
   * This decides what a click on the model row means. With a submenu the click
   * is only the first half of the interaction — the menu stays open so the
   * follow-up choice can be made, and that branch closes it. Without one the
   * click is the whole interaction, so leaving the menu open just strands it.
   *
   * Claude models without levels can still expose a separate thinking toggle
   * in composers that support it.
   */
  const modelHasEffortMenu = (candidate: string) =>
    !!modelEffortLevelsByModel[candidate]?.length || (variant === "claude" && !!onThinkingModeToggle);

  const hoveredModelEffortLevels = hoveredModel
    ? (modelEffortLevelsByModel[hoveredModel] ?? [])
    : [];
  const hoveredModelDisplayName = hoveredModel
    ? formatComposerModelName(hoveredModel, variant)
    : "";
  const hoveredModelHasEffortMenu =
    !!hoveredModel && modelHasEffortMenu(hoveredModel);
  const effortTitle = variant === "pi" ? "Thinking Level" : "Effort";
  const effortLabel = variant === "pi" ? "thinking level" : "effort level";
  const hoveredModelSupportsUltracode =
    allowUltracode && variant === "claude" &&
    hoveredModelEffortLevels.includes("xhigh");
  const hoveredModelHasSelectedUltracode =
    hoveredModel === model &&
    thinkingMode &&
    effortLevel === "ultracode";
  const selectedEffortLabel =
    current.thinkingMode && current.effortLevel
      ? formatEffortLevel(current.effortLevel)
      : selectedModelUsesThinkingToggle && current.thinkingMode
        ? "On"
        : "";

  const modelLabel = `${formatModelDisplayName(current.model, current.variant)}${selectedEffortLabel ? ` · ${selectedEffortLabel}` : ""}`;
  const tooltip = providerInactive
    ? `${current.variant ? getProviderVariant(current.variant).label : "Provider"} is disabled. Choose another provider or enable it in Settings.`
    : noModels ? "No models available" : modelLabel;

  useClickOutside(
    dropdownRef,
    () => {
      if (isOpen && onClose) {
        setHoveredModel(null);
        onClose();
      }
    },
    effortMenuRef,
  );

  const clearEffortCloseTimer = () => {
    if (!effortCloseTimerRef.current) return;
    clearTimeout(effortCloseTimerRef.current);
    effortCloseTimerRef.current = null;
  };

  const clearPendingRow = () => {
    if (!pendingRowRef.current) return;
    clearTimeout(pendingRowRef.current.timer);
    pendingRowRef.current = null;
  };

  const closeEffortMenu = () => {
    clearEffortCloseTimer();
    clearPendingRow();
    travelAnchorRef.current = null;
    setHoveredModel(null);
  };

  useEffect(() => {
    if (isOpen) return;
    if (effortCloseTimerRef.current) {
      clearTimeout(effortCloseTimerRef.current);
      effortCloseTimerRef.current = null;
    }
    if (pendingRowRef.current) {
      clearTimeout(pendingRowRef.current.timer);
      pendingRowRef.current = null;
    }
    travelAnchorRef.current = null;
  }, [isOpen]);

  const scheduleEffortMenuClose = () => {
    clearEffortCloseTimer();
    effortCloseTimerRef.current = setTimeout(() => {
      clearPendingRow();
      travelAnchorRef.current = null;
      setHoveredModel(null);
      effortCloseTimerRef.current = null;
    }, 140);
  };

  const openEffortMenu = (hovered: string, rowTop?: number) => {
    clearEffortCloseTimer();
    clearPendingRow();
    travelAnchorRef.current = pointerRef.current;
    if (!modelHasEffortMenu(hovered)) {
      setHoveredModel(null);
      return;
    }

    // Use the same outer edge as the provider panel, including the glass rim.
    const menuRect = modelMenuRef.current?.getBoundingClientRect();
    if (!menuRect) return;

    const panelWidth = field ? 192 : iconOnly ? 160 : 144;

    setHoveredModel(hovered);
    setEffortMenuPosition({
      // Anchored to the row, not the menu. Bottom-aligning the submenu to the
      // whole menu put a short submenu (Cursor's low/medium/high) at the very
      // bottom while its row sat at the top, so reaching it meant a long
      // diagonal down across every row in between. Row-aligned travel is short
      // and roughly horizontal.
      anchorTop: rowTop ?? menuRect.top,
      top: Math.max(8, rowTop ?? menuRect.top),
      left: effortSubmenuLeft(menuRect, panelWidth, window.innerWidth, iconOnly),
    });
  };

  // Both offsets depend on rendered geometry — the panel's height varies with
  // the model's effort levels, and the caption's height with the type scale —
  // so they can only be applied once the submenu exists. Layout effect: runs
  // before paint, so the correction is never visible.
  useLayoutEffect(() => {
    const element = effortMenuRef.current;
    if (!element || !effortMenuPosition) return;
    // Lift the panel by its caption so the row lines up with the first
    // *selectable* entry; landing on the caption means moving right from the
    // model row hits dead space.
    const captionHeight = effortMenuHeaderRef.current?.offsetHeight ?? 0;
    // offsetHeight, not getBoundingClientRect: the open animation scales the
    // panel from 0.85, and a transformed rect would measure ~15% short on the
    // first frame and clamp the panel off the bottom of the screen.
    const maxTop = Math.max(8, window.innerHeight - 8 - element.offsetHeight);
    const desired = effortMenuPosition.anchorTop - captionHeight;
    const clamped = Math.min(Math.max(8, desired), maxTop);
    if (Math.abs(clamped - effortMenuPosition.top) > 0.5) {
      setEffortMenuPosition({ ...effortMenuPosition, top: clamped });
    }
  }, [effortMenuPosition, hoveredModel]);

  /** True while the pointer is travelling from the anchor row to the submenu. */
  const isTravellingToSubmenu = () => {
    const pointer = pointerRef.current;
    const anchor = travelAnchorRef.current;
    const submenu = effortMenuRef.current?.getBoundingClientRect();
    if (!pointer || !anchor || !submenu) return false;
    return isPointerHeadingToSubmenu(pointer, anchor, submenu);
  };

  /**
   * Hover entry point for a model row. While a submenu is open, a row only
   * takes it over once the pointer settles there — either because the pointer
   * is travelling to the submenu, or because the row would tear the submenu
   * down (a model with no effort levels, like Cursor's Auto or Composer). Both
   * cases used to fire on the way past and hijack the gesture.
   */
  const requestEffortMenu = (candidate: string, rowTop: number, pointer?: Point) => {
    if (pointer) pointerRef.current = pointer;
    // Crossed rows leave their own close timers behind; keep the submenu alive
    // for the whole trip.
    clearEffortCloseTimer();

    if (candidate === hoveredModel) {
      clearPendingRow();
      return;
    }

    const wouldCloseSubmenu = !modelHasEffortMenu(candidate);
    const isTravel = isTravellingToSubmenu() || wouldCloseSubmenu;
    if (!hoveredModel || !isTravel) {
      openEffortMenu(candidate, rowTop);
      return;
    }
    if (pendingRowRef.current?.model === candidate) return;

    clearPendingRow();
    pendingRowRef.current = {
      model: candidate,
      timer: setTimeout(() => {
        pendingRowRef.current = null;
        openEffortMenu(candidate, rowTop);
      }, SUBMENU_TRAVEL_DWELL_MS),
    };
  };

  const finishSelection = () => {
    closeEffortMenu();
    onClose?.();
    if (field) dropdownRef.current?.querySelector("button")?.focus({ preventScroll: true });
  };

  const handleFieldKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { currentTarget, key, target } = event;
    const inEffort = currentTarget === effortMenuRef.current;
    const searching = target instanceof HTMLInputElement;
    if (searching && (key === "Home" || key === "End")) return;
    if (moveMenuFocus(event, currentTarget)) return;
    if (key === "Tab") {
      finishSelection();
      return;
    }
    if (key === "Escape") {
      finishSelection();
    } else if (key === "Enter" && searching) {
      const first = currentTarget.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
      first?.focus();
      first?.click();
    } else if (key === "ArrowRight" && !searching && !inEffort && effortMenuRef.current) {
      const menu = effortMenuRef.current;
      (menu.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu.querySelector("button"))?.focus();
    } else if (key === "ArrowLeft" && inEffort) {
      modelMenuRef.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    } else return;
    event.stopPropagation();
    event.preventDefault();
  };

  const selectModel = (candidate: string) => {
    onModelChange(candidate);
    // Models with a submenu keep the menu open so the effort/thinking choice can
    // follow; that branch closes it on selection.
    if (modelHasEffortMenu(candidate)) return;
    finishSelection();
  };

  const selectEffortForHoveredModel = (level: string) => {
    if (!hoveredModel) return;
    if (onEffortLevelChange) {
      if (hoveredModel !== model) onModelChange(hoveredModel);
      onEffortLevelChange(level);
    } else {
      onModelChange(hoveredModel, level);
    }
    finishSelection();
  };

  const selectThinkingForHoveredModel = (enabled: boolean) => {
    if (hoveredModel && hoveredModel !== model) {
      onModelChange(hoveredModel);
    }
    if (thinkingMode !== enabled) {
      onThinkingModeToggle?.();
    }
    finishSelection();
  };

  useEffect(
    () => () => {
      if (effortCloseTimerRef.current) {
        clearTimeout(effortCloseTimerRef.current);
      }
      if (pendingRowRef.current) {
        clearTimeout(pendingRowRef.current.timer);
      }
    },
    [],
  );

  return (
    <div className="relative min-w-0 max-w-full" ref={dropdownRef}>
      {field ? (
        <Button
          type="button"
          variant="bare"
          aria-label={field.label}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          disabled={field.disabled || isLoading}
          title={displayModel ? modelLabel : undefined}
          className={cn(
            "glass-outline flex w-full min-w-0 items-center gap-2 rounded-xl border-[0.5px] border-transparent bg-[color:color-mix(in_srgb,currentColor_6%,transparent)] py-2 pl-4.5 pr-2.5 text-xs text-primary-900 dark:text-primary",
            triggerClassName,
          )}
          onClick={onToggle}
        >
          {displayModel && getModelIcon(displayModel, current.variant)}
          <span className={cn("truncate", !displayModel && "text-primary-500")}>
            {displayModel || field.placeholder}
          </span>
          {selectedEffortLabel && (
            <span className="shrink-0 text-primary-600 dark:text-primary-400">{selectedEffortLabel}</span>
          )}
          <ArrowUp aria-hidden className="ml-auto size-3.5 shrink-0 rotate-180" />
        </Button>
      ) : <div className={cn(
        "flex min-w-0 max-w-full cursor-pointer items-center hover:bg-primary-200/30 animate-blur-reveal dark:hover:bg-primary-800 transition-colors",
        iconOnly ? "rounded-full" : "rounded-2xl",
        triggerClassName,
      )}>
        <Button
          tooltip={providerInactive && iconOnly ? `${modelLabel} · ${tooltip}` : tooltip}
          tooltipPosition="top"
          type="button"
          onClick={
            unavailable
              ? undefined
              : () => {
                  if (isOpen) closeEffortMenu();
                  onToggle();
                }
          }
          className={`text-s flex min-w-0 max-w-full items-center gap-1 ${providerInactive ? "opacity-60" : ""} ${iconOnly ? "size-8 justify-center rounded-full p-0" : "px-2 py-1.5"} ${
            unavailable
              ? "text-primary-600 dark:text-primary-400 cursor-not-allowed"
              : "cursor-pointer text-primary-950 dark:text-primary"
          }`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-label={iconOnly ? "Model and effort" : undefined}
          disabled={unavailable}
        >
          {iconOnly ? (
            providerInactive || trigger ? getModelIcon(displayModel, current.variant) : <Brain className="size-4" />
          ) : isLoading && !displayModel ? (
            <span className="min-w-0 truncate">
              <Text as="span" tone="inherit" className="shine-text">
                Loading models...
              </Text>
            </span>
          ) : noModels ? (
            <span className="min-w-0 truncate">No models found</span>
          ) : (
            <>
              <span className="inline-flex shrink-0">{getModelIcon(displayModel, current.variant)}</span>
              <span className="min-w-0 max-w-48 truncate @max-[480px]/composer:max-w-32 @max-[360px]/composer:max-w-20">{displayModel}</span>
              {selectedEffortLabel && (
                <span
                  className={`shrink-0 capitalize @max-[480px]/composer:hidden ${
                    current.effortLevel === "ultracode"
                      ? `font-medium ${ULTRACODE_GRADIENT_TEXT}`
                      : "font-normal text-primary-600 dark:text-primary-400"
                  }`}
                >
                  {selectedEffortLabel}
                </span>
              )}
              <ArrowUp className={`size-3.5 shrink-0 rotate-180 ${current.effortLevel === "ultracode" ? "text-indigo-500 dark:text-indigo-400" : ""}`} />
            </>
          )}
        </Button>
      </div>}

      <ModelMenu
        isOpen={isOpen}
        triggerRef={dropdownRef}
        menuRef={modelMenuRef}
        openUpward={openUpward}
        portaled={!!field}
        alignRight={iconOnly || field?.alignRight}
        maxMenuHeight={maxMenuHeight}
        providersOnly={providerInactive && !trigger}
        renderProviders={renderProviders}
        onProviderFocus={closeEffortMenu}
        onClose={() => {
          closeEffortMenu();
          onClose?.();
        }}
      >
        <div key={variant}
          data-dropdown-portal={field ? "true" : undefined}
          onMouseDown={field ? (event) => event.stopPropagation() : undefined}
          onKeyDown={field ? handleFieldKeyDown : undefined}
          className="h-full overflow-y-auto overscroll-contain noscrollbar rounded-2xl p-1"
          style={renderProviders ? undefined : { maxHeight: `min(${maxMenuHeight}px, calc(100dvh - 6rem))` }}
          onScroll={closeEffortMenu}
          onMouseMove={(e) => {
            pointerRef.current = { x: e.clientX, y: e.clientY };
          }}
        >
          {field && (
            <Input type="search" autoFocus aria-label="Search models" placeholder="Search models"
              className="mb-1 h-8 rounded-lg text-xs"
              value={search} onChange={event => {
                closeEffortMenu();
                setSearch(event.target.value);
              }} />
          )}
          {(field || renderProviders) && !modelList.length && (
            <Text as="div" size="s" tone="muted" role="status" className="px-3 py-2">
              {isLoading ? "Loading models…" : query ? "No matching models" : "No models available"}
            </Text>
          )}
          {(hasProviderQualifiedModels(variant) ? groupModelsByOpenCodeProvider(modelList) : [{ provider: "", models: modelList }]).map((group, groupIndex) => (
            <div key={group.provider || "models"}>
              {group.provider && (
                <Text
                  as="div"
                  size="xxs"
                  tone="subtle"
                  className={`px-3 pb-1 uppercase tracking-wide ${groupIndex === 0 ? "pt-1" : "pt-2.5"}`}
                >
                  {group.provider}
                </Text>
              )}
          {group.models.map((m) => {
            const displayName = formatComposerModelName(m, variant);
            const isSelected = model === m;
            const isEffortMenuAnchor =
              hoveredModel === m && hoveredModelHasEffortMenu;
            return (
              <Button
                key={m}
                type="button"
                onClick={() => selectModel(m)}
                onMouseEnter={(e) =>
                  requestEffortMenu(
                    m,
                    e.currentTarget.getBoundingClientRect().top,
                    { x: e.clientX, y: e.clientY },
                  )
                }
                onMouseLeave={() => {
                  clearPendingRow();
                  scheduleEffortMenuClose();
                }}
                // Keyboard navigation has no travel path — bind immediately.
                onFocus={(e) =>
                  openEffortMenu(m, e.currentTarget.getBoundingClientRect().top)
                }
                onBlur={scheduleEffortMenuClose}
                className={`w-full text-left px-3 py-1.5 rounded-xl cursor-pointer text-s transition-colors flex items-center gap-2 my-0.5 ${
                  isEffortMenuAnchor
                    ? "bg-primary-200/70 dark:bg-primary-800 text-primary-950 dark:text-primary "
                    : isSelected
                    ? "bg-primary-200/60 dark:bg-primary-200/10 text-primary-950 dark:text-primary "
                    : "hover:bg-primary-200/30 dark:hover:bg-primary-800 text-primary-700 dark:text-primary-300"
                }`}
                role="menuitemradio"
                aria-checked={isSelected}
                aria-haspopup={isEffortMenuAnchor ? "menu" : undefined}
                aria-expanded={isEffortMenuAnchor || undefined}
              >
                {getModelIcon(displayName, variant)}
                <span className="min-w-0 flex-1 truncate">{displayName}</span>
                {isSelected && <Check className="size-3.5 shrink-0" />}
              </Button>
            );
          })}
            </div>
          ))}
        </div>
      </ModelMenu>

      {isOpen &&
        hoveredModelHasEffortMenu &&
        hoveredModel &&
        effortMenuPosition &&
        createPortal(
          <div
            ref={effortMenuRef}
            data-dropdown-portal={field ? "true" : undefined}
            onMouseDown={field ? (event) => event.stopPropagation() : undefined}
            onKeyDown={field ? handleFieldKeyDown : undefined}
            onFocusCapture={clearEffortCloseTimer}
            onMouseEnter={() => {
              // Arrived — any row crossed on the way was travel, not intent.
              clearPendingRow();
              clearEffortCloseTimer();
            }}
            onMouseLeave={scheduleEffortMenuClose}
            className={cn("fixed overflow-y-auto overscroll-contain noscrollbar rounded-2xl glass-menu shadow-lg animate-dropdown-in p-1",
              field ? "z-(--z-modal-critical) w-48" : "z-(--z-dropdown-sub)", iconOnly ? "w-40" : "min-w-36")}
            style={{
              top: effortMenuPosition.top,
              left: effortMenuPosition.left,
              maxHeight: `min(${maxMenuHeight}px, calc(100dvh - 1rem))`,
            }}
            role="menu"
            aria-label={`${hoveredModelDisplayName} ${
              hoveredModelEffortLevels.length > 0
                ? effortLabel
                : "thinking mode"
            }`}
          >
            <Text
              as="div"
              ref={effortMenuHeaderRef}
              size="xxs"
              tone="subtle"
              weight="medium"
              className="flex items-center gap-1.5 px-2 pb-1 pt-1 tracking-wide"
            >
              <span className="shrink-0">
                {getModelIcon(hoveredModelDisplayName, variant)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {hoveredModelDisplayName}
              </span>
              <span className="shrink-0">
                {hoveredModelEffortLevels.length > 0 ? effortTitle : "Thinking"}
              </span>
            </Text>

            {hoveredModelEffortLevels.length > 0 ? (
              <>
                {hoveredModelEffortLevels.map((level) => {
                  const isSelected =
                    hoveredModel === model &&
                    thinkingMode &&
                    effortLevel === level;
                  return (
                    <Button
                      key={level}
                      type="button"
                      onClick={() => selectEffortForHoveredModel(level)}
                      className={`w-full flex items-center gap-3 px-3 py-1.5 rounded-xl text-left text-s capitalize transition-colors my-0.5 ${
                        isSelected
                          ? "bg-primary-200/60 text-primary-950 dark:bg-primary-200/10 dark:text-primary"
                          : "text-primary-700 hover:bg-primary-200/30 dark:text-primary-300 dark:hover:bg-primary-800"
                      }`}
                      role="menuitemradio"
                      aria-checked={isSelected}
                    >
                      <span className="flex-1">
                        {formatEffortLevel(level)}
                      </span>
                      {isSelected && <Check className="size-3.5 shrink-0" />}
                    </Button>
                  );
                })}

                {hoveredModelSupportsUltracode && (
                  <Button
                    type="button"
                    onClick={() =>
                      selectEffortForHoveredModel("ultracode")
                    }
                    className={`w-full flex items-center gap-3 px-3 py-1.5 rounded-xl text-left text-s transition-colors ${
                      hoveredModelHasSelectedUltracode
                        ? "bg-primary-200/60 dark:bg-primary-200/10"
                        : "hover:bg-primary-200/30 dark:hover:bg-primary-800"
                    }`}
                    role="menuitemradio"
                    aria-checked={hoveredModelHasSelectedUltracode}
                  >
                    <span
                      className={`flex-1 ${
                        hoveredModelHasSelectedUltracode
                          ? `font-medium ${ULTRACODE_GRADIENT_TEXT}`
                          : "text-primary-700 dark:text-primary-300"
                      }`}
                    >
                      Ultracode
                    </span>
                    {hoveredModelHasSelectedUltracode && (
                      <Check className="size-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                    )}
                  </Button>
                )}
              </>
            ) : (
              <>
                {[true, false].map((enabled) => {
                  const isSelected =
                    hoveredModel === model && thinkingMode === enabled;
                  return (
                    <Button
                      key={enabled ? "on" : "off"}
                      type="button"
                      onClick={() =>
                        selectThinkingForHoveredModel(enabled)
                      }
                      className={`w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-left text-s transition-colors ${
                        isSelected
                          ? "bg-primary-200/60 text-primary-950 dark:bg-primary-200/10 dark:text-primary"
                          : "text-primary-700 hover:bg-primary-200/30 dark:text-primary-300 dark:hover:bg-primary-800"
                      }`}
                      role="menuitemradio"
                      aria-checked={isSelected}
                    >
                      <Brain className="size-4 shrink-0" />
                      <span className="flex-1">
                        {enabled ? "On" : "Off"}
                      </span>
                      {isSelected && (
                        <Check className="size-3.5 shrink-0" />
                      )}
                    </Button>
                  );
                })}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
