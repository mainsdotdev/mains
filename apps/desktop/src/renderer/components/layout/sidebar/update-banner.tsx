import { useState } from "react";
import { useAutoUpdate } from "@/hooks/use-auto-update";
import { AsciiSpinner, Button, Text } from "@/components/ui";
import { Close } from "@/components/ui/icons";

export function UpdateBanner() {
  const { state, install } = useAutoUpdate();
  const [dismissed, setDismissed] = useState(false);

  if (
    dismissed ||
    state.status === "idle" ||
    state.status === "checking" ||
    state.status === "not-available" ||
    state.status === "error"
  ) {
    return null;
  }

  return (
    <div className="mx-3 mb-2 rounded-xl glass-outline overflow-hidden animate-in slide-in-from-bottom-2 duration-300">
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <div />
          <Text size="xs">
            {(state.status === "available" ||
              state.status === "downloading") && (
              <>
                <AsciiSpinner variant="null" kind="download" />
                {` Downloading update${state.info?.version ? ` ${state.info.version}` : ""}`}
              </>
            )}
            {state.status === "downloaded" &&
              (state.info?.version
                ? `${state.info.version} ready`
                : "Update ready")}
          </Text>
          <Button
            variant="icon"
            type="button"
            onClick={() => setDismissed(true)}
          >
            <Close className="size-3" />
          </Button>
        </div>

        {state.status === "downloaded" && (
          <>
            {state.error && (
              <Text size="xs" tone="danger" role="alert">
                {state.error}
              </Text>
            )}
            <Button variant="primary" fullWidth onClick={install}>
              Restart & Update
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
