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
      <div className="onboarding-welcome-mark" aria-hidden="true" />
      <h1 className="font-sf-expanded" id="welcome-title" ref={headingRef} tabIndex={-1}>Welcome to Mains.</h1>
      <p>All your agents. A space of your own.</p>
      <Button variant="primary" className="onboarding-next" onClick={onBegin} disabled={disabled}>
        Let’s begin
      </Button>
    </section>
  );
}
