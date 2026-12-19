import { Button, toast } from "@/components/ui";
import { Plus } from "@/components/ui/icons";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useCapabilities } from "@/lib/platform";

export function PreviewNewTabButton() {
  const browser = useBrowserPanel();
  const { embeddedBrowser } = useCapabilities();
  return (
    <Button variant="icon" tooltip="New browser tab" tooltipPosition="bottom"
      className="p-1! rounded-lg hover:bg-primary/5!"
      aria-label="New browser tab" disabled={!embeddedBrowser}
      onClick={() => {
        void browser.newTab().catch((error) => {
          toast.error(error instanceof Error ? error.message : String(error));
        });
      }}>
      <Plus className="size-4" />
    </Button>
  );
}
