import type { GitHubCliStatus } from "@mains/contracts/github-cli";
import { Button, CopyButton } from "@/components/ui";
import { Github, Refresh } from "@/components/ui/icons";

const LOGIN_COMMAND = "gh auth login";

const HEADINGS = {
  checking: "Checking connection…",
  ready: "Connected",
  missing: "Installation required",
  "signed-out": "Sign in to GitHub",
  unavailable: "Couldn’t verify the connection",
};

const INSTRUCTIONS = {
  missing: "Install the CLI, then run this command in your terminal.",
  "signed-out": "Run this command in your terminal, then recheck here.",
  unavailable: "Check your connection and run gh auth status in your terminal, then recheck here.",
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
  const state = status?.status ?? "checking";
  const needsInstall = state === "missing";
  const needsLogin = needsInstall || state === "signed-out";
  const instructions = state === "ready" || state === "checking" ? null : INSTRUCTIONS[state];

  return (
    <section className="onboarding-github" aria-label="GitHub connection">
      <div className="onboarding-github-header">
        <span className="onboarding-github-mark" aria-hidden="true">
          <Github className="size-6" />
        </span>
        <div className="onboarding-github-status" role="status">
          <h2>{HEADINGS[state]}</h2>
          {status?.status === "ready" && <p>Signed in as @{status.login}.</p>}
        </div>
        <Button
          variant="secondary"
          className="onboarding-recheck"
          aria-label="Recheck"
          onClick={onRecheck}
          isLoading={isChecking || state === "checking"}
        >
          <Refresh className="size-3.5" /> Recheck
        </Button>
      </div>
      {instructions && (
        <div className="onboarding-github-setup">
          <p>{instructions}</p>
          {needsInstall && (
            <Button
              variant="secondary"
              className="onboarding-github-install"
              onClick={() => void window.api.shell.openExternal("https://cli.github.com/")}
            >
              Install CLI
            </Button>
          )}
          {needsLogin && (
            <div className="onboarding-command glass-outline">
              <code>{LOGIN_COMMAND}</code>
              <CopyButton variant="icon" tooltip="Copy command" text={LOGIN_COMMAND} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
