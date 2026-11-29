import { Check, Clipboard } from "@/components/ui/icons";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { Button, type ButtonVariant } from "./button";

interface CopyButtonProps {
  text: string;
  tooltip?: string;
  /** Tooltip shown while the post-copy check mark is visible (e.g. "Copied!"). */
  copiedTooltip?: string;
  variant?: ButtonVariant;
  className?: string;
  disabled?: boolean;
  canCopy?: () => boolean;
  onError?: (error: Error) => void;
}

export function CopyButton({
  text,
  tooltip = "Copy to clipboard",
  copiedTooltip,
  variant = "icon",
  className = "shrink-0",
  disabled,
  canCopy,
  onError,
}: CopyButtonProps) {
  const { copy, isCopied } = useCopyToClipboard({ onError });
  return (
    <Button
      type="button"
      variant={variant}
      aria-label={tooltip}
      tooltip={isCopied && copiedTooltip ? copiedTooltip : tooltip}
      disabled={disabled}
      onClick={() => { if (!canCopy || canCopy()) void copy(text); }}
      className={className}
    >
      {isCopied ? <Check className="size-3.5" /> : <Clipboard className="size-3.5" />}
    </Button>
  );
}
