import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import {
  AnimatePresence,
  LazyMotion,
  domAnimation,
  m,
  useIsPresent,
} from "motion/react";
import { MainLayout } from "@/components/layout/main";
import { Button } from "@/components/ui";
import { ChevronUp } from "@/components/ui/icons";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { useCapabilities } from "@/lib/platform";
import {
  deriveThemeTokens,
  paintedPalette,
  resolveAppearance,
} from "@/lib/app-themes";
import {
  ONBOARDING_STEPS,
  useOnboarding,
  type OnboardingStepId,
} from "../hooks/use-onboarding";
import { AgentsStep } from "./agents-step";
import { ChoiceStep } from "./choice-step";
import { GitHubCliStep } from "./github-cli-step";
import { ThemeStep } from "./theme-step";
import { WelcomeIntroStep } from "./welcome-intro-step";
import { useOnboardingWindow } from "../hooks/use-onboarding-window";
import { prepareWorkspaceWindow } from "../lib/onboarding-completion";
import "../onboarding.css";

const COPY: Record<Exclude<OnboardingStepId, "welcome">, { title: string; description: string }> = {
  providers: {
    title: "Who’s on\nyour team?",
    description:
      "Choose the providers you want to use. Mains opens the first checked provider in the list.",
  },
  "github-cli": {
    title: "GitHub CLI",
    description:
      "Push changes, publish repositories, and open pull requests from Mains.",
  },
  theme: {
    title: "A little more\nyou.",
    description:
      "Find your colors. Set the mood. Make this a place you’ll love coming back to.",
  },
  worktrees: {
    title: "Stay where\nyou are?",
    description:
      "Use your current checkout for new coding sessions, or give each session a separate worktree.",
  },
  notifications: {
    title: "Know when\nit’s done.",
    description:
      "Get a desktop notification when your agent finishes a run.",
  },
  ready: {
    title: "All set.\nMake it happen.",
    description:
      "Your workspace is ready. A new idea is a good place to start.",
  },
};
const panelVariants = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 22 }),
  visible: { opacity: 1, x: 0 },
  exit: (direction: number) => ({ opacity: 0, x: direction * -16 }),
};

function panelTransition(reducedMotion: boolean) {
  return {
    duration: reducedMotion ? 0.12 : 0.3,
    ease: [0.22, 1, 0.36, 1] as const,
  };
}

function StepPanel({
  className = "onboarding-step-panel",
  children,
  direction,
  reducedMotion,
}: {
  className?: string;
  children: ReactNode;
  direction: number;
  reducedMotion: boolean;
}) {
  const isPresent = useIsPresent();
  return (
    <m.div
      className={className}
      inert={!isPresent}
      aria-hidden={!isPresent || undefined}
      custom={reducedMotion ? 0 : direction}
      variants={panelVariants}
      initial="enter"
      animate="visible"
      exit="exit"
      transition={panelTransition(reducedMotion)}
    >
      {children}
    </m.div>
  );
}

export function OnboardingScreen() {
  const { windowChrome } = useCapabilities();
  const reducedMotion = usePrefersReducedMotion();
  const frameRef = useRef<HTMLElement>(null);
  useOnboardingWindow(true);
  const flow = useOnboarding(() =>
    prepareWorkspaceWindow(frameRef.current, windowChrome, reducedMotion),
  );
  const { step, goNext, goBack } = flow;
  const welcome = step === "welcome";
  // Both headings can stay mounted when a slide is reversed mid-transition.
  const welcomeHeading = useRef<HTMLHeadingElement>(null);
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);
  const stepNumber = flow.index + 1;
  const stepCount = ONBOARDING_STEPS.length;
  const nextLabel = flow.isLastStep
    ? "Get started"
    : step === "github-cli" && flow.gitHubCliStatus?.status !== "ready"
      ? "Set up later"
      : "Continue";
  const palette = paintedPalette(
    resolveAppearance(flow.palettes[flow.appearance], flow.appearance),
    flow.appearance,
  );
  const themeStyle = {
    ...deriveThemeTokens(palette, flow.appearance),
    "--onboarding-surface":
      flow.appearance === "dark"
        ? "var(--color-primary-950)"
        : "var(--color-primary)",
    "--onboarding-ink":
      flow.appearance === "dark"
        ? "var(--color-primary)"
        : "var(--color-primary-950)",
    "--onboarding-accent": "var(--color-accent)",
  } as CSSProperties;

  useEffect(() => {
    const heading = welcome ? welcomeHeading : setupHeading;
    if (started.current) heading.current?.focus({ preventScroll: true });
    started.current = true;
  }, [step, welcome]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        event.defaultPrevented
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(
          "button, input, select, textarea, a, [contenteditable], fieldset",
        )
      )
        return;
      if (event.key === "ArrowRight" || event.key === "Enter") {
        event.preventDefault();
        goNext();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goBack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goNext, goBack]);

  let panel: ReactNode;
  switch (step) {
    case "welcome":
      panel = (
        <WelcomeIntroStep
          headingRef={welcomeHeading}
          onBegin={goNext}
          disabled={!flow.canContinue}
        />
      );
      break;
    case "providers":
      panel = (
        <AgentsStep
          options={flow.options}
          selectedProviders={flow.selectedProviders}
          onChange={flow.setProviderSelected}
          isDetecting={flow.isDetecting}
          hasError={flow.providerError}
          onRecheck={flow.recheckProviders}
        />
      );
      break;
    case "github-cli":
      panel = (
        <GitHubCliStep
          status={flow.gitHubCliStatus}
          isChecking={flow.isCheckingGitHubCli}
          onRecheck={flow.recheckGitHubCli}
        />
      );
      break;
    case "theme":
      panel = (
        <ThemeStep
          theme={flow.theme}
          onThemeChange={flow.changeTheme}
          palettes={flow.palettes}
          appearance={flow.appearance}
          onPresetChange={flow.choosePreset}
          provider={flow.startingProvider}
        />
      );
      break;
    case "worktrees":
      panel = (
        <ChoiceStep
          name="default-worktrees"
          label="Use the current checkout by default?"
          value={!flow.enableWorktrees}
          onChange={(useCurrentCheckout) =>
            flow.changeWorktrees(!useCurrentCheckout)
          }
          disabled={!flow.settingsReady}
          yes={{
            title: "Yes, use my current checkout.",
            description: "Start new sessions in my existing project folder.",
          }}
          no={{
            title: "No, use separate worktrees.",
            description: "Give each new session its own working copy.",
          }}
          note="Applies to new coding sessions in Git repositories."
        />
      );
      break;
    case "notifications":
      panel = (
        <ChoiceStep
          name="run-notifications"
          label="Notify when a run finishes?"
          value={flow.notifyOnRunComplete}
          onChange={flow.changeNotifications}
          disabled={!flow.settingsReady}
          yes={{
            title: "Yes, let me know.",
            description: "Notify me when my agent finishes.",
          }}
          no={{
            title: "No, I’ll check in.",
            description: "Keep run completion notifications off.",
          }}
          note="You can adjust notifications in Settings anytime."
        />
      );
      break;
    case "ready":
      panel = (
        <div className="onboarding-ready">
          <div
            className="onboarding-blank-card glass-outline"
            aria-label="Reserved card"
          />
        </div>
      );
      break;
  }

  const content = welcome ? panel : (
    <section
      ref={frameRef}
      className="onboarding-frame"
      aria-label="Set up your workspace"
      aria-busy={flow.isSaving}
    >
      <aside className="onboarding-copy">
        <div className="onboarding-navigation">
          <Button
            variant="subtle"
            className="onboarding-back"
            onClick={flow.goBack}
            disabled={flow.isSaving}
          >
            <ChevronUp className="size-3.5 -rotate-90" /> Back
          </Button>
        </div>
        <div className="onboarding-story">
          <AnimatePresence
            initial={false}
            custom={reducedMotion ? 0 : flow.direction}
          >
            <StepPanel
              key={step}
              direction={flow.direction}
              reducedMotion={reducedMotion}
            >
              <h1
                className="font-sf-expanded"
                ref={setupHeading}
                tabIndex={-1}
              >
                {COPY[step].title}
              </h1>
              <p>{COPY[step].description}</p>
            </StepPanel>
          </AnimatePresence>
        </div>
        <footer className="onboarding-footer">
          {flow.saveError && (
            <p className="onboarding-error" role="alert">
              {flow.saveError}
            </p>
          )}
          {(step === "worktrees" ||
            step === "notifications" ||
            flow.isLastStep) &&
            flow.settingsError && (
              <p className="onboarding-error" role="alert">
                Couldn’t load your preferences.{" "}
                <Button
                  variant="subtle"
                  className="onboarding-text-button"
                  onClick={flow.retrySettings}
                >
                  Retry
                </Button>
              </p>
            )}
          {flow.providerNeedsAttention && (
            <p className="onboarding-error">
              A selected provider needs another look.{" "}
              <Button
                variant="subtle"
                className="onboarding-text-button"
                onClick={flow.returnToProviders}
              >
                Review providers
              </Button>
            </p>
          )}

          <Button
            variant="primary"
            className="onboarding-next"
            onClick={flow.goNext}
            disabled={!flow.canContinue}
            isLoading={flow.isSaving}
          >
            {nextLabel}
          </Button>
          <div className="onboarding-footer-note">
            {step !== "providers" && step !== "github-cli" && (
              <span>You can change these later in Settings.</span>
            )}
          </div>
        </footer>
      </aside>
      <div className="onboarding-visual">
        <AnimatePresence
          initial={false}
          custom={reducedMotion ? 0 : flow.direction}
        >
          <StepPanel
            key={step}
            direction={flow.direction}
            reducedMotion={reducedMotion}
          >
            {panel}
          </StepPanel>
        </AnimatePresence>
      </div>
      <div
        className="onboarding-progress"
        data-complete={flow.isLastStep || undefined}
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={stepCount}
        aria-valuenow={stepNumber}
        aria-valuetext={`Step ${stepNumber} of ${stepCount}`}
        style={{ "--step-progress": `${(stepNumber / stepCount) * 100}%` } as CSSProperties}
      >
        <span />
      </div>
    </section>
  );

  return (
    <MainLayout>
      <LazyMotion features={domAnimation}>
        <main
          className={welcome ? "onboarding-root onboarding-intro" : "onboarding-root"}
          inert={flow.isCompleting}
          style={themeStyle}
          data-appearance={flow.appearance}
          data-reduced-motion={reducedMotion || undefined}
          aria-label="Welcome to Mains"
        >
          <AnimatePresence initial={false} custom={reducedMotion ? 0 : flow.direction}>
            {welcome && (
              <m.div
                key="artwork"
                className="onboarding-artwork"
                aria-hidden="true"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={panelTransition(reducedMotion)}
              />
            )}
            <StepPanel
              key={welcome ? "welcome" : "setup"}
              className="onboarding-page"
              direction={flow.direction}
              reducedMotion={reducedMotion}
            >
              {content}
            </StepPanel>
          </AnimatePresence>
        </main>
      </LazyMotion>
    </MainLayout>
  );
}
