import type { WorkspaceSetupStatus as SetupStatus } from "@mains/contracts/workspace-intake";
import { AsciiSpinner, Button, Text, toast } from "@/components/ui";
import { Warning } from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useRetryWorkspaceSetupMutation } from "@/lib/redux/api/workspaceApi";
import { CONTENT_COLUMN_WIDTH } from "../lib/content-column";

export function WorkspaceSetupStatus({ workspaceId, setup }: { workspaceId: string; setup: SetupStatus }) {
  const [retry, { isLoading }] = useRetryWorkspaceSetupMutation();
  const failed = setup.state === "failed";
  const retrySetup = async () => {
    try {
      await retry({ workspaceId, attemptId: setup.attemptId }).unwrap();
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not retry workspace setup"));
    }
  };

  return (
    <div className={`${CONTENT_COLUMN_WIDTH} flex min-h-8 items-center justify-center gap-2 pb-1`} role={failed ? "alert" : "status"}>
      {failed ? <Warning aria-hidden="true" className="size-4 shrink-0 text-warning" /> : <AsciiSpinner variant="null" kind="circle" />}
      <Text as="span" size="xs" tone={failed ? "secondary" : "muted"}>
        {failed ? "Workspace setup failed" : "Setting up workspace…"}
      </Text>
      {failed && (
        <Button variant="ghost" type="button" className="shrink-0" isLoading={isLoading} disabled={isLoading} onClick={retrySetup}>
          Retry setup
        </Button>
      )}
    </div>
  );
}
