import type { Ref } from "react";
import { Button } from "@/components/ui";

interface WelcomeIntroStepProps {
  headingRef: Ref<HTMLHeadingElement>;
  onBegin: () => void;
  disabled: boolean;
}

export function WelcomeIntroStep({ headingRef, onBegin, disabled }: WelcomeIntroStepProps) {
  return (
    <section className="onboarding-welcome" aria-labelledby="welcome-title">
      <h1 className="onboarding-slogan" id="welcome-title" ref={headingRef} tabIndex={-1}>A home for agents.</h1>
      <Button className="onboarding-begin" aria-label="Let’s begin" onClick={onBegin} disabled={disabled}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12h15m-6.5-6.5L19 12l-6.5 6.5" />
        </svg>
      </Button>
    </section>
  );
}
