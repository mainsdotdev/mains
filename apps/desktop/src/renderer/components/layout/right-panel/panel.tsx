import { PANEL_COMPONENTS, DEFAULT_PANEL_COMPONENT } from "./panel-components";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { Button } from "@/components/ui";
import { Close } from "@/components/ui/icons";
import { useAppSelector, useAppDispatch } from "@/lib/redux/hooks";
import { setRightPanelOpen, setRightPanelWidth } from "@/lib/redux/slices/appSettingsSlice";
import { setLayoutWidthVar } from "@/hooks/use-layout-width-vars";
import { useIsMobile } from "@/lib/platform";
import {
  PANEL_WIDTH_VAR,
  PANEL_WIDTH_MIN,
  PANEL_WIDTH_MAX,
  PANEL_WIDTH_DEFAULT,
} from "@/lib/layout";

interface PanelProps {
  isVisible: boolean;
  isAnimatedIn: boolean;
  width: string;
  component: string;
}

export function Panel({ isVisible, isAnimatedIn, width, component }: PanelProps) {
  const PanelContent = PANEL_COMPONENTS[component] || DEFAULT_PANEL_COMPONENT;
  const dispatch = useAppDispatch();
  const rightPanelWidth = useAppSelector((s) => s.appSettings.rightPanelWidth);
  const isMobile = useIsMobile();

  if (!isVisible) return null;

  return (
    <div
      className="fixed inset-y-0 right-0 z-(--z-overlay) overflow-hidden transition-[transform,opacity] duration-150 ease-out will-change-transform"
      style={{
        // Full-width overlay on mobile; resizable column on desktop.
        width: isMobile ? "100vw" : width,
        transform: isAnimatedIn ? "translate3d(0,0,0)" : "translate3d(100%,0,0)",
        opacity: isAnimatedIn ? 1 : 0,
      }}
      role="complementary"
      aria-label="Right panel"
    >
      <ResizeHandle
        edge="left"
        value={rightPanelWidth}
        min={PANEL_WIDTH_MIN}
        max={PANEL_WIDTH_MAX}
        computeWidth={(clientX) => window.innerWidth - clientX}
        onPreview={(w) => setLayoutWidthVar(PANEL_WIDTH_VAR, w)}
        onCommit={(w) => dispatch(setRightPanelWidth(w))}
        onReset={() => dispatch(setRightPanelWidth(PANEL_WIDTH_DEFAULT))}
        ariaLabel="Resize panel"
      />
      <div className="absolute inset-1.25 overflow-hidden rounded-2xl bg-primary dark:bg-primary-950">
        <PanelContent />
        <div className="absolute top-0 left-2 flex h-(--shell-header-height) items-center">
          <Button variant="icon" aria-label="Close workspace panel" tooltip="Close workspace panel" tooltipPosition="bottom"
            onClick={() => dispatch(setRightPanelOpen(false))}>
            <Close className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}
