import { useEffect, useRef } from "react";
import { Button, toast } from "@/components/ui";
import { Restart } from "@/components/ui/icons";
import { useAutoUpdate } from "@/hooks/use-auto-update";

export function SidebarUpdateButton() {
  const { state, install } = useAutoUpdate();
  const requested = useRef(false);

  // Only report failures from this button, not an old error on remount.
  useEffect(() => {
    if (requested.current && state.error) {
      requested.current = false;
      toast.error(state.error);
    }
  }, [state]);

  if (state.status !== "downloaded") return null;

  return (
    <Button
      variant="ghost"
      className="gap-1.5 whitespace-nowrap text-[0.78125rem] text-primary-800 md:ml-auto dark:text-primary-200"
      tooltip={state.info?.version ? `Mains ${state.info.version}` : undefined}
      onClick={() => {
        requested.current = true;
        install();
      }}
    >
      <Restart className="size-3.75" aria-hidden />
      Restart to update
    </Button>
  );
}
