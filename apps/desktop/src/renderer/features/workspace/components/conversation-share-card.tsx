import { animate, domAnimation, LazyMotion, m, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { useLayoutEffect } from "react";
import { CONVERSATION_SHARE_PREVIEW_THEMES, type ConversationSharePreviewTheme } from "@mains/contracts/conversation-share";
import { Button } from "@/components/ui";
import { ChevronLeft } from "@/components/ui/icons";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { cn } from "@/lib/cn";
import aura from "../../../../../../shares/public/share-previews/v2/layers/aura.jpg";
import daybreak from "../../../../../../shares/public/share-previews/v2/layers/daybreak.jpg";
import midnight from "../../../../../../shares/public/share-previews/v2/layers/midnight.jpg";
import card from "../../../../../../shares/public/share-previews/v2/layers/card.png";
import "./conversation-share-card.css";

const backgrounds = {
  aura: { label: "Koruluk", image: aura },
  midnight: { label: "Deniz", image: midnight },
  daybreak: { label: "Gün Batımı", image: daybreak },
} satisfies Record<ConversationSharePreviewTheme, { label: string; image: string }>;

const themes = CONVERSATION_SHARE_PREVIEW_THEMES;

function wrapPosition(position: number) {
  return ((position % themes.length) + themes.length) % themes.length;
}

export function sharePreviewThemeAt(position: number) {
  return themes[wrapPosition(position)];
}

function BackgroundImage({ index, image, position }: { index: number; image: string; position: MotionValue<number> }) {
  // Each image wraps after it has moved outside the clipped preview.
  const x = useTransform(position, (value) => `${(wrapPosition(index - value + 1) - 1) * 100}%`);
  return <m.img src={image} alt="" draggable={false} className="absolute inset-0 size-full" style={{ x }} />;
}

const arrowClass = "absolute top-1/2 grid size-[clamp(1.5rem,10cqw,2rem)] -translate-y-1/2 place-items-center rounded-full bg-primary-950/65 text-primary-50 enabled:hover:bg-primary-950/85";

export function ConversationShareCard({ title, position, disabled, onStep }: {
  title: string;
  position: number;
  disabled: boolean;
  onStep: (step: -1 | 1) => void;
}) {
  const reduceMotion = usePrefersReducedMotion();
  const visiblePosition = useMotionValue(position);

  useLayoutEffect(() => {
    if (reduceMotion) {
      visiblePosition.jump(position);
      return;
    }
    if (visiblePosition.get() === position) return;
    const slide = animate(visiblePosition, position, { duration: 0.28, ease: [0.25, 0.8, 0.25, 1] });
    return () => slide.stop();
  }, [position, reduceMotion, visiblePosition]);

  return (
    <div className="conversation-share-card isolate overflow-hidden rounded-xl bg-primary-900" onKeyDown={(event) => {
      if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      onStep(event.key === "ArrowLeft" ? -1 : 1);
    }}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <LazyMotion features={domAnimation}>
          {themes.map((theme, index) => (
            <BackgroundImage key={theme} image={backgrounds[theme].image} index={index} position={visiblePosition} />
          ))}
        </LazyMotion>
      </div>
      <img src={card} alt="" className="pointer-events-none absolute inset-0 size-full" />
      <p className="conversation-share-card__title" dir="auto" title={title}>{title}</p>
      <Button aria-label="Previous background" className={cn(arrowClass, "left-[clamp(.125rem,1.1cqw,.375rem)]")}
        disabled={disabled} onClick={() => onStep(-1)}>
        <ChevronLeft aria-hidden="true" className="size-4" />
      </Button>
      <Button aria-label="Next background" className={cn(arrowClass, "right-[clamp(.125rem,1.1cqw,.375rem)]")}
        disabled={disabled} onClick={() => onStep(1)}>
        <ChevronLeft aria-hidden="true" className="size-4 rotate-180" />
      </Button>
      <span role="status" aria-label="Selected background" className="sr-only">
        {backgrounds[sharePreviewThemeAt(position)].label}
      </span>
    </div>
  );
}
