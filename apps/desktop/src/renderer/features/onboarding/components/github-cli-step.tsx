import type { GitHubCliStatus } from "@mains/contracts/github-cli";
import { Button, CopyButton } from "@/components/ui";
import { Github, Refresh } from "@/components/ui/icons";

const LOGIN_COMMAND = "gh auth login";

const HEADINGS = {
  ready: "GitHub CLI is ready",
  missing: "GitHub CLI not found",
  "signed-out": "Sign in to GitHub CLI",
  unavailable: "Couldn’t verify GitHub CLI",
};

export function GitHubCliStep({
  status,
  isChecking,
  onRecheck,
}: {
  status: GitHubCliStatus | undefined;
  isChecking: boolean;
  onRecheck: () => void;
}) {
  const checking = isChecking || !status;
  const needsInstall = status?.status === "missing";
  const needsLogin = needsInstall || status?.status === "signed-out";

  return (
    <section className="onboarding-install" aria-label="GitHub CLI setup">
      <Github className="onboarding-install-icon" aria-hidden="true" />
      <h2>{checking ? "GitHub CLI" : HEADINGS[status.status]}</h2>
      <p role="status">
        {checking
          ? "Checking GitHub CLI…"
          : status.status === "ready"
            ? `Signed in as @${status.login}.`
            : status.status === "missing"
              ? "Install GitHub CLI, then run this command in your terminal."
              : status.status === "signed-out"
                ? "Run this command in your terminal, then recheck here."
                : "Check your connection and run gh auth status in your terminal, then recheck here."}
      </p>
      {needsLogin && (
        <div className="onboarding-command glass-outline">
          <code>{LOGIN_COMMAND}</code>
          <CopyButton variant="icon" tooltip="Copy command" text={LOGIN_COMMAND} />
        </div>
      )}
      <div className="onboarding-install-actions">
        {needsInstall && (
          <Button
            variant="subtle"
            className="onboarding-text-button"
            onClick={() => void window.api.shell.openExternal("https://cli.github.com/")}
          >
            Install GitHub CLI
          </Button>
        )}
        <Button
          className="onboarding-recheck ml-auto"
          onClick={onRecheck}
          isLoading={checking}
        >
          <Refresh className="size-3.5" /> Recheck
        </Button>
      </div>
    </section>
  );
}
