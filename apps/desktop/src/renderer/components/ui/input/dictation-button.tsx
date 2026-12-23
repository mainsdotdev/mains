import { useEffect, useRef } from "react";
import { cn } from "../../../lib/cn";
import { Button } from "../button";
import { MicrophoneToggle } from "../icons";

interface DictationButtonProps {
  phase: "idle" | "preparing" | "downloading" | "listening" | "finishing";
  /** Download progress, from 0 to 1. */
  progress: number;
  disabled?: boolean;
  onToggle: () => void;
  /** Subscribe to the input's loudness, from 0 to 1. */
  onLevel: (listener: (level: number) => void) => () => void;
  className?: string;
}

const LABELS = {
  idle: "Dictate",
  preparing: "Starting dictation",
  downloading: "Downloading dictation language",
  listening: "Stop dictation",
  finishing: "Finishing dictation",
};

/** Bar heights at full volume, so quiet speech still reads as a voice. */
const BARS = [0.45, 0.8, 1, 0.65];

/** Fills clockwise from the top. Apple reports progress about every two seconds, so the arc glides between steps. */
function DownloadRing({ progress }: { progress: number }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true"
      className={cn("-rotate-90", progress === 0 && "animate-pulse motion-reduce:animate-none")}>
      <circle cx="9" cy="9" r="7.5" fill="none" strokeWidth="2.5" className="stroke-primary-200/70 dark:stroke-primary-700/60" />
      <circle cx="9" cy="9" r="7.5" fill="none" strokeWidth="2.5" strokeLinecap="round" stroke="currentColor"
        pathLength="100" strokeDasharray={`${progress * 100} 100`}
        className="transition-[stroke-dasharray] duration-2000 ease-linear motion-reduce:transition-none" />
    </svg>
  );
}

export function DictationButton({ phase, progress, disabled = false, onToggle, onLevel, className }: DictationButtonProps) {
  const meter = useRef<HTMLSpanElement>(null);
  const listening = phase === "listening";
  const waiting = phase === "preparing" || phase === "downloading" || phase === "finishing";

  useEffect(() => {
    if (!listening) return;
    return onLevel((level) => meter.current?.style.setProperty("--level", level.toFixed(2)));
  }, [listening, onLevel]);

  return (
    <Button
      variant="icon"
      tooltip={LABELS[phase]}
      aria-label={LABELS[phase]}
      aria-busy={waiting || undefined}
      disabled={disabled || phase === "finishing"}
      // Keep the caret where the words should go.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
      className={cn("mr-2 size-7.5 [&>svg]:size-4.5",
        phase === "downloading" ? "text-primary-900 dark:text-primary-100" : phase !== "idle" && "text-accent dark:text-accent",
        className)}
    >
      {listening ? (
        <span ref={meter} aria-hidden="true" className="flex size-4.5 items-center justify-center gap-0.5">
          {BARS.map((height, index) => (
            <span
              key={index}
              className="h-full w-0.5 rounded-full bg-current transition-transform duration-100 ease-out motion-reduce:transition-none"
              style={{ transform: `scaleY(calc(0.2 + var(--level, 0) * ${height * 0.8}))` }}
            />
          ))}
        </span>
      ) : phase === "downloading" ? (
        <DownloadRing progress={progress} />
      ) : (
        <MicrophoneToggle aria-hidden="true" className={cn(waiting && "animate-pulse motion-reduce:animate-none")} />
      )}
    </Button>
  );
}
