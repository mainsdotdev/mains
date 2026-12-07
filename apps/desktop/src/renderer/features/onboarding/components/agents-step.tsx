import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, CopyButton } from "@/components/ui";
import { ChevronUp, Refresh } from "@/components/ui/icons";
import {
  getProviderVariant,
  type ProviderVariant,
} from "@/lib/provider-variants";
import type { OnboardingProvider } from "../lib/onboarding-state";
import { useGetProviderAccountInfoQuery } from "@/lib/redux/api/providersApi";
import { useProviderAuthTerminal } from "@/features/workspace/hooks/use-provider-auth-terminal";
import { TerminalSection } from "@/features/workspace/components/terminal-section";

interface AgentsStepProps {
  options: OnboardingProvider[];
  selectedProviders: ReadonlySet<ProviderVariant>;
  onChange: (variant: ProviderVariant, selected: boolean) => void;
  isDetecting: boolean;
  hasError: boolean;
  onRecheck: () => void;
}

export function AgentsStep({
  options,
  selectedProviders,
  onChange,
  isDetecting,
  hasError,
  onRecheck,
}: AgentsStepProps) {
  const [setup, setSetup] = useState<ProviderVariant | null>(null);
  const claude = getProviderVariant("claude");
  const copilot = getProviderVariant("copilot");
  const antigravity = getProviderVariant("antigravity");
  const claudeOption = options.find((option) => option.variant === claude.variant);
  const copilotOption = options.find((option) => option.variant === copilot.variant);
  const antigravityOption = options.find((option) => option.variant === antigravity.variant);
  const claudeAccountQuery = useGetProviderAccountInfoQuery(claude.providerId, {
    skip: !claudeOption?.available,
    refetchOnFocus: true,
    refetchOnMountOrArgChange: true,
  });
  const copilotAccountQuery = useGetProviderAccountInfoQuery(copilot.providerId, {
    skip: !copilotOption?.available,
    refetchOnFocus: true,
    refetchOnMountOrArgChange: true,
  });
  const antigravityAccountQuery = useGetProviderAccountInfoQuery(antigravity.providerId, {
    skip: !antigravityOption?.available,
    refetchOnFocus: true,
    refetchOnMountOrArgChange: true,
  });
  const accountQueries: Partial<Record<ProviderVariant, typeof claudeAccountQuery>> = {
    claude: claudeAccountQuery,
    copilot: copilotAccountQuery,
    antigravity: antigravityAccountQuery,
  };
  const setupProvider = setup ? getProviderVariant(setup) : null;
  const setupOption = options.find((option) => option.variant === setup);
  const setupQuery = setup ? accountQueries[setup] : undefined;
  const connectedAccount = setupOption?.available ? setupQuery?.data?.account : null;
  const isSignedIn = !!connectedAccount;
  const isCheckingAccount = setupQuery?.isFetching ?? false;
  const authTerminal = useProviderAuthTerminal();
  const closeAuthTerminal = authTerminal.close;
  const authTerminalProviderId = authTerminal.session?.providerId;
  useEffect(() => closeAuthTerminal, [closeAuthTerminal]);
  const recheck = () => {
    onRecheck();
    for (const option of options) {
      if (option.available) void accountQueries[option.variant]?.refetch();
    }
  };
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const setupTriggers = useRef<
    Partial<Record<ProviderVariant, HTMLButtonElement | null>>
  >({});
  const providerChoices = useRef<
    Partial<Record<ProviderVariant, HTMLInputElement | null>>
  >({});
  useEffect(() => {
    if (setup) setupHeading.current?.focus({ preventScroll: true });
  }, [setup]);
  useEffect(() => {
    if (
      isSignedIn &&
      authTerminalProviderId === setupProvider?.providerId
    ) {
      closeAuthTerminal();
      setupHeading.current?.focus({ preventScroll: true });
    }
  }, [
    setupProvider?.providerId,
    isSignedIn,
    authTerminalProviderId,
    closeAuthTerminal,
  ]);
  const closeSetup = () => {
    const previous = setup;
    setSetup(null);
    authTerminal.close();
    recheck();
    requestAnimationFrame(() => {
      if (previous) {
        (setupTriggers.current[previous] ?? providerChoices.current[previous])?.focus();
      }
    });
  };

  if (setup) {
    const provider = getProviderVariant(setup);
    const Icon = provider.accentIcon ?? provider.icon;
    const option = options.find((option) => option.variant === setup);
    const installCommand = !option?.installed ? provider.installCommand : null;
    const loginCommand = setupQuery?.data?.cli?.authLoginCommand ??
      (provider.installCommand === null ? undefined : provider.authLoginCommand);
    const activeTerminal = authTerminal.session?.providerId === provider.providerId
      ? authTerminal.session
      : null;
    return (
      <section
        className="onboarding-install"
        aria-label={`${provider.label} setup`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            closeSetup();
          }
        }}
      >
        <Button
          variant="subtle"
          className="onboarding-text-button"
          onClick={closeSetup}
        >
          <ChevronUp className="size-3.5 -rotate-90" /> All providers
        </Button>
        <Icon
          className={`onboarding-install-icon ${provider.accentClassName ?? ""}`}
        />
        <h2 ref={setupHeading} tabIndex={-1}>
          {isSignedIn ? "Signed in to" : option?.available ? "Sign in to" : "Set up"} {provider.label}
        </h2>
        <p>
          {isSignedIn
            ? connectedAccount?.type === "claude"
              ? `Signed in as ${connectedAccount.email}.`
              : connectedAccount?.type === "copilot" && connectedAccount.login
                ? `Signed in as ${connectedAccount.login}.`
                : `${provider.label} is ready to use.`
            : installCommand
              ? "Install the CLI in your terminal, then sign in to your account."
              : option?.installed
                ? provider.installCommand
                  ? `Sign in to connect your ${provider.label} account.`
                  : `Sign in to connect your ${provider.label} account. No separate installation is needed.`
                : `${provider.label} is included with Mains. Reinstall Mains to restore it, then recheck.`}
        </p>
        {installCommand && (
          <div className="onboarding-command glass-outline">
            <code>{installCommand}</code>
            <CopyButton
              variant="icon"
              tooltip="Copy install command"
              text={installCommand}
            />
          </div>
        )}
        {installCommand && <span className="onboarding-command-label">Sign in</span>}
        {provider.installCommand && !isSignedIn && (
          <div className="onboarding-command glass-outline">
            <code>{loginCommand ?? provider.authLoginCommand}</code>
            <CopyButton
              variant="icon"
              tooltip="Copy sign-in command"
              text={loginCommand ?? provider.authLoginCommand}
            />
          </div>
        )}
        <div className="onboarding-install-actions">
          <div className="onboarding-install-primary-actions">
            {isSignedIn ? (
              <Button
                variant="primary"
                onClick={() => {
                  onChange(provider.variant, true);
                  closeSetup();
                }}
              >
                Use {provider.label}
              </Button>
            ) : option?.available && loginCommand && (
              <Button
                variant="primary"
                onClick={() => authTerminal.open(provider.providerId, loginCommand)}
              >
                Sign in
              </Button>
            )}
            {!isSignedIn && (
              <Button
                variant="subtle"
                className="onboarding-text-button mt-2"
                onClick={() =>
                  void window.api.shell.openExternal(provider.setupGuideUrl)
                }
              >
                Open setup guide <ChevronUp className="size-3.5 rotate-90" />
              </Button>
            )}
          </div>
          <Button
            variant="secondary"
            className="onboarding-recheck"
            onClick={recheck}
            isLoading={isDetecting || isCheckingAccount}
          >
            <Refresh className="size-3.5" />{" "}
            Recheck
          </Button>
        </div>
        {activeTerminal && !isSignedIn && (
          <TerminalSection
            id={`auth-${activeTerminal.id}`}
            isOpen
            title={`Sign in to ${provider.label}`}
            pendingCommand={activeTerminal.pendingCommand}
            onPendingCommandSent={authTerminal.markCommandSent}
            onClose={() => {
              authTerminal.close();
              recheck();
            }}
          />
        )}
        <p className="onboarding-panel-note" role="status">
          {isSignedIn
            ? "Your account is connected. You can continue setup."
            : option?.installed
              ? option.enabled
                ? "Go back to choose your providers. You can also sign in from your first chat."
                : "You can enable this provider in Settings after setup."
              : "Mains checks for the CLI here. Account access is checked when you start an agent."}
        </p>
      </section>
    );
  }

  return (
    <div className="onboarding-providers">
      <div className="onboarding-provider-toolbar">
        <span role="status">
          {isDetecting ? "Checking this computer…" : "On this computer"}
        </span>
        <Button
          variant="subtle"
          className="onboarding-text-button"
          onClick={recheck}
          disabled={isDetecting}
        >
          <Refresh className="size-3.5" /> Recheck
        </Button>
      </div>
      <fieldset className="onboarding-provider-list">
        <legend className="sr-only">Providers to use</legend>
        {options.map((option) => {
          const provider = getProviderVariant(option.variant);
          const Icon = provider.accentIcon ?? provider.icon;
          const needsSignIn = option.available &&
            accountQueries[option.variant]?.data?.account === null;
          const selected = selectedProviders.has(option.variant);
          const disabled = !option.available && !selected;
          return (
            <div className="onboarding-provider-row" key={option.variant}>
              <label
                className="onboarding-provider-choice glass-outline"
                data-unavailable={disabled || undefined}
              >
                <Checkbox
                  ref={(node) => {
                    providerChoices.current[option.variant] = node;
                  }}
                  className="shrink-0"
                  name="onboarding-provider"
                  value={option.variant}
                  aria-label={provider.label}
                  checked={selected}
                  disabled={disabled}
                  onChange={(checked) => onChange(option.variant, checked)}
                />
                <span className="onboarding-provider-copy">
                  <span className="onboarding-choice-title">
                    {provider.label}
                  </span>
                  <span className="onboarding-choice-description">
                    {!option.enabled
                      ? "Unavailable in Mains"
                      : option.installed === undefined
                        ? "Waiting for CLI detection"
                        : option.installed
                          ? needsSignIn
                            ? "Sign in required"
                            : option.source === "bundled"
                              ? "Included with Mains"
                              : "CLI detected"
                          : "CLI not found"}
                  </span>
                </span>
                <span className="onboarding-provider-icon" aria-hidden="true">
                  <Icon
                    className={`size-7 ${provider.accentClassName ?? ""}`}
                  />
                </span>
              </label>
              {(!option.available || needsSignIn) && (
                <Button
                  ref={(node) => {
                    setupTriggers.current[option.variant] = node;
                  }}
                  className="onboarding-setup-button"
                  onClick={() => setSetup(option.variant)}
                  aria-label={`${needsSignIn ? "Sign in to" : "Set up"} ${provider.label}`}
                >
                  {needsSignIn ? "Sign in" : "Set up"}
                </Button>
              )}
            </div>
          );
        })}
      </fieldset>
      <p className="onboarding-panel-note" role="status">
        {hasError
          ? "Couldn’t check your providers. Recheck to try again."
          : !isDetecting && options.some((option) => selectedProviders.has(option.variant) && !option.available)
            ? "Set up or uncheck unavailable providers to continue."
            : !isDetecting && !options.some((option) => option.available)
              ? "No active CLI found. Set one up, then recheck to continue."
              : "You can sign in here or from your first chat."}
      </p>
    </div>
  );
}
