import type { CSSProperties } from "react";
import {
  paintedPalette,
  resolveAppearance,
  type AppearanceChoice,
} from "@/lib/app-themes";
import { getProviderVariant } from "@/lib/provider-variants";
import { ONBOARDING_AGENT_IDS } from "../onboarding-agents";
import { RisoBackdrop } from "./riso-backdrop";

export function WelcomeIntroStep({ darkAppearance }: { darkAppearance: AppearanceChoice }) {
  const palette = paintedPalette(resolveAppearance(darkAppearance, "dark"), "dark");
  const markStyle = {
    "--onboarding-surface": palette.background,
    "--onboarding-accent": palette.accent,
    "--onboarding-ink": palette.foreground,
  } as CSSProperties;

  return (
    <div className="onboarding-welcome" aria-hidden="true">
      <RisoBackdrop className="onboarding-welcome-riso" />
      <div className="onboarding-welcome-mark glass-outline" style={markStyle}>
        <img
          src={"./icon-no-bg.png"}
          alt={"Mains"}
          width={256}
          height={256}
          className="h-20 w-auto  object-cover"
        />
      </div>
      <div className="onboarding-welcome-providers">
        {ONBOARDING_AGENT_IDS.map((variant) => {
          const provider = getProviderVariant(variant);
          const Icon = provider.icon;
          return (
            <span key={variant} className="glass-outline">
              <Icon className={`size-5 `} />
            </span>
          );
        })}
      </div>
      <span className="onboarding-welcome-caption">
        All your agents.
        <br />A space of your own.
      </span>
    </div>
  );
}
