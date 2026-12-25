import { useEffect, useRef, useState } from "react";
import { CODEX_CONNECTION_STEPS, type CodexConnectionStep } from "@mains/contracts/codex-connection";
import { Button, StatusBadge, Text } from "@/components/ui";
import { Check, Minus, Warning } from "@/components/ui/icons";
import { useTestCodexConnectionMutation } from "@/lib/redux/api";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { onTransportChange } from "@/lib/transport/registry";
import { withMinDelay } from "@/lib/with-min-delay";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { SettingsDivider, SettingsRow, SettingsSection } from "./settings-layout";

const MIN_TEST_LOADING_MS = 650;

const stepLabels: Record<CodexConnectionStep, string> = {
  cli: "Codex CLI",
  appServer: "App Server",
  account: "Sign-in",
  models: "Model catalog",
};

const stepBadges = {
  passed: { tone: "success", label: "Passed", icon: Check },
  failed: { tone: "danger", label: "Failed", icon: Warning },
  notRun: { tone: "neutral", label: "Not run", icon: Minus },
} as const;

export function CodexConnectionSettings({ providerEnabled }: { providerEnabled: boolean }) {
  const [testConnection, { data, error, isLoading }] = useTestCodexConnectionMutation();
  const pending = useRef<Promise<unknown> | null>(null);
  const [showLoading, setShowLoading] = useState(false);
  const isTesting = isLoading || showLoading;
  const failed = data?.steps.find((check) => check.status === "failed");

  useEffect(() => {
    const unsubscribe = onTransportChange(() => {
      pending.current = null;
      setShowLoading(false);
    });
    return () => {
      pending.current = null;
      unsubscribe();
    };
  }, []);

  async function runTest() {
    if (!providerEnabled || pending.current) return;
    // The mutation trigger resolves to a result even when the request fails.
    const work = withMinDelay(testConnection(), MIN_TEST_LOADING_MS);
    pending.current = work;
    setShowLoading(true);
    try {
      await work;
    } finally {
      if (pending.current === work) {
        pending.current = null;
        setShowLoading(false);
      }
    }
  }

  return (
    <SettingsSection>
      <SettingsRow
        {...SETTINGS_SEARCH.codex.connection}
        description="Check the CLI, App Server, sign-in and model catalog."
      >
        <Button variant="secondary" isLoading={isTesting} disabled={!providerEnabled}
          aria-label="Test connection" onClick={() => void runTest()}>
          Test connection
        </Button>
      </SettingsRow>
      {isTesting && <div className="pb-3" role="status">
        <StatusBadge tone="progress">Testing Codex connection…</StatusBadge>
      </div>}
      {!isTesting && error != null && <Text as="p" size="xs" tone="danger" className="pb-3" role="alert">
        <strong>Mains backend</strong>{" · "}
        {extractErrorMessage(error, "Could not reach the backend to test the Codex connection.")}
      </Text>}
      {!isTesting && data && (
        <>
          <SettingsDivider />
          <div className="py-3">
            <Text as="p" size="xs" weight="medium" tone={failed ? "danger" : "default"} role="status">
              {failed ? `Connection test stopped at ${stepLabels[failed.step]}.` : "Connection checks passed."}
            </Text>
            <ul className="mt-2 space-y-2">
              {CODEX_CONNECTION_STEPS.map((step) => {
                const check = data.steps.find((entry) => entry.step === step);
                const badge = stepBadges[check?.status ?? "notRun"];
                return (
                  <li key={step} className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <Text as="p" size="xs" weight="medium">{stepLabels[step]}</Text>
                      {check && <Text as="p" size="xs" tone="subtle" className="wrap-break-word">{check.detail}</Text>}
                    </div>
                    <StatusBadge tone={badge.tone} icon={badge.icon}>{badge.label}</StatusBadge>
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </SettingsSection>
  );
}
