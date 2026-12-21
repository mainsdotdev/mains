import { Button } from "@/components/ui";
import { Close } from "@/components/ui/icons";

export function ClosePaneButton({ title, onClose }: { title: string; onClose(): void }) {
  return (
    <Button variant="icon" aria-label={`Close ${title}`} tooltip="Close" tooltipPosition="bottom-left" onClick={onClose}>
      <Close className="size-3.5" />
    </Button>
  );
}
