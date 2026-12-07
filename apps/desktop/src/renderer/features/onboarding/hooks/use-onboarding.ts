import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useNavigate } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  appSettingsApi,
  useCompleteOnboardingMutation,
  useGetAppSettingsQuery,
} from "@/lib/redux/api/appSettingsApi";
import { spaceApi, useGetSpacesQuery } from "@/lib/redux/api/spaceApi";
import { useGetGitHubCliStatusQuery } from "@/lib/redux/api/gitFlowApi";
import {
  useDetectInstalledClisQuery,
  useGetEnabledProvidersQuery,
} from "@/lib/redux/api/providersApi";
import {
  setOnboardingCompleted,
  setTheme,
  setThemeChoice,
} from "@/lib/redux/slices/appSettingsSlice";
import { getSpaceDefaultRoute } from "@/lib/route-utils";
import type { ProviderVariant } from "@/lib/provider-variants";
import type { ThemeAppearance } from "@/lib/app-themes";
import {
  chooseOnboardingPreset,
  onboardingProviders,
} from "../lib/onboarding-state";
import { revealOnboardingWorkspace } from "../lib/onboarding-completion";
import { createOnboardingCompletionLifecycle } from "../../../../shared/window-lifecycle";
import { onTransportChange } from "@/lib/transport";

const ALL_ONBOARDING_STEPS = [
  "welcome",
  "providers",
  "github-cli",
  "theme",
  "worktrees",
  "notifications",
  "ready",
] as const;
export type OnboardingStepId = (typeof ALL_ONBOARDING_STEPS)[number];

// Keep the final card available until its content is ready.
const SHOW_READY_STEP = false;
export const ONBOARDING_STEPS = ALL_ONBOARDING_STEPS.filter(
  (step) => step !== "ready" || SHOW_READY_STEP,
);

const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";
const systemIsDark = () => window.matchMedia(SYSTEM_DARK_QUERY).matches;
const subscribeAppearance = (callback: () => void) => {
  const media = window.matchMedia(SYSTEM_DARK_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
};

/** Draft all choices locally. Only Finish changes persisted settings. */
export function useOnboarding(beforeComplete?: () => Promise<void>) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const savedTheme = useAppSelector((state) => state.appSettings.theme);
  const savedPalettes = useAppSelector(
    (state) => state.appSettings.appTheme.default,
  );
  const settingsQuery = useGetAppSettingsQuery();
  const spacesQuery = useGetSpacesQuery();
  const providersQuery = useGetEnabledProvidersQuery();
  const cliQuery = useDetectInstalledClisQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const [completeOnboarding, { isLoading: isSaving }] =
    useCompleteOnboardingMutation();
  const [completion] = useState(createOnboardingCompletionLifecycle);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isCompleting, setIsCompleting] = useState(false);
  useLayoutEffect(() => {
    completion.mount();
    const off = onTransportChange(() => {
      completion.mount();
      setIsCompleting(false);
      setSaveError(null);
    });
    return () => { off(); completion.close(); };
  }, [completion]);
  const [{ index: storedIndex, direction }, setStep] = useState({
    index: 0,
    direction: 1,
  });
  // Retained step state can point past the end after an optional step is hidden.
  const index = Math.min(storedIndex, ONBOARDING_STEPS.length - 1);
  const step = ONBOARDING_STEPS[index];
  const gitHubCliQuery = useGetGitHubCliStatusQuery(undefined, {
    skip: step !== "github-cli",
    refetchOnMountOrArgChange: true,
    refetchOnFocus: true,
  });
  const gitHubCliStatus = gitHubCliQuery.isError
    ? { status: "unavailable" as const }
    : gitHubCliQuery.currentData;
  const [selectedProviders, setSelectedProviders] = useState<ReadonlySet<ProviderVariant>>(
    () => new Set(),
  );
  const [theme, changeTheme] = useState(savedTheme);
  const [palettes, changePalettes] = useState(savedPalettes);
  const [enableWorktrees, changeWorktrees] = useState(false);
  const [notifications, changeNotifications] = useState<boolean>();
  const osDark = useSyncExternalStore(
    subscribeAppearance,
    systemIsDark,
    () => false,
  );
  const appearance: ThemeAppearance =
    theme === "dark" || (theme === "system" && osDark) ? "dark" : "light";
  const options = onboardingProviders(
    providersQuery.data ?? [],
    spacesQuery.data ?? [],
    cliQuery.isError ? undefined : cliQuery.data,
    settingsQuery.data?.activeSpaceId ?? null,
  );
  const selectedOptions = options.filter((option) => selectedProviders.has(option.variant));
  const selectionReady = selectedOptions.length > 0 && selectedOptions.every((option) => option.available);
  const notifyOnRunComplete =
    notifications ?? settingsQuery.data?.notifyOnRunComplete ?? false;
  const isLastStep = index === ONBOARDING_STEPS.length - 1;
  const canContinue =
    !isSaving &&
    !isCompleting &&
    (isLastStep
      ? !!settingsQuery.data &&
        !!spacesQuery.data &&
        selectionReady
      : step === "providers"
        ? selectionReady
        : step === "worktrees" || step === "notifications"
          ? !!settingsQuery.data
          : true);
  const providerError =
    cliQuery.isError || spacesQuery.isError || providersQuery.isError;
  const isDetecting =
    cliQuery.isFetching || spacesQuery.isLoading || providersQuery.isLoading;
  const { refetch: refetchClis } = cliQuery;
  const { refetch: refetchSpaces } = spacesQuery;
  const { refetch: refetchProviders } = providersQuery;

  const recheckProviders = useCallback(() => {
    void refetchClis();
    void refetchSpaces();
    void refetchProviders();
  }, [refetchClis, refetchSpaces, refetchProviders]);

  useEffect(() => {
    const recheck = () => {
      if (step === "providers") recheckProviders();
    };
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [step, recheckProviders]);

  const goTo = (next: number) => {
    if (completion.busy() || isCompleting || next < 0 || next >= ONBOARDING_STEPS.length) return;
    setSaveError(null);
    setStep({ index: next, direction: next > index ? 1 : -1 });
  };

  const finish = async () => {
    if (
      completion.busy() ||
      !canContinue ||
      !settingsQuery.data ||
      !spacesQuery.data
    )
      return;
    const attempt = completion.begin();
    if (!attempt) return;
    setSaveError(null);
    try {
      const { settings: saved, spaceVisibility } = await completeOnboarding({
        enableWorktrees,
        notifyOnRunComplete,
        providerSpaces: Object.fromEntries(
          selectedOptions.map((option) => [option.variant, option.space?.id]),
        ),
      }).unwrap();
      if (!attempt.saved()) return;
      setIsCompleting(true);
      // Publish the committed Space selection before the shell mounts.
      dispatch(
        appSettingsApi.util.updateQueryData(
          "getAppSettings",
          undefined,
          () => saved,
        ),
      );
      if (spaceVisibility.length) {
        dispatch(spaceApi.util.updateQueryData("getSpaces", undefined, (spaces) => {
          for (const { id, isArchived } of spaceVisibility) {
            const space = spaces.find((candidate) => candidate.id === id);
            if (space) space.isArchived = isArchived;
          }
        }));
      }
      await beforeComplete?.();
      if (!attempt.current()) return;
      revealOnboardingWorkspace(() => {
        if (!attempt.commit()) return;
        dispatch(
          setThemeChoice({
            providerId: null,
            appearance: "light",
            choice: palettes.light,
          }),
        );
        dispatch(
          setThemeChoice({
            providerId: null,
            appearance: "dark",
            choice: palettes.dark,
          }),
        );
        dispatch(setTheme(theme));
        const space = spacesQuery.data!.find(
          (candidate) => candidate.id === saved.activeSpaceId,
        );
        navigate(space ? getSpaceDefaultRoute(space) : "/", { replace: true });
        dispatch(setOnboardingCompleted(true));
      });
    } catch {
      if (!attempt.fail()) return;
      setIsCompleting(false);
      setSaveError(
        "Couldn’t save your setup. Your choices are still here — try again.",
      );
    }
  };

  return {
    index,
    direction,
    step,
    isLastStep,
    canContinue,
    isSaving: isSaving || isCompleting,
    isCompleting,
    saveError,
    goBack: () => goTo(index - 1),
    goNext: () => {
      if (!canContinue) return;
      if (isLastStep) void finish();
      else goTo(index + 1);
    },
    setProviderSelected: (variant: ProviderVariant, selected: boolean) => {
      setSelectedProviders((current) => {
        const next = new Set(current);
        if (selected) next.add(variant);
        else next.delete(variant);
        return next;
      });
    },
    selectedProviders,
    startingProvider: selectedOptions[0]?.variant ?? null,
    options,
    isDetecting,
    providerError,
    recheckProviders,
    gitHubCliStatus,
    isCheckingGitHubCli: gitHubCliQuery.isFetching,
    recheckGitHubCli: gitHubCliQuery.refetch,
    settingsReady: !!settingsQuery.data,
    settingsError: settingsQuery.isError || spacesQuery.isError,
    retrySettings: () => {
      void settingsQuery.refetch();
      void spacesQuery.refetch();
    },
    returnToProviders: () => goTo(1),
    providerNeedsAttention: isLastStep && !selectionReady,
    theme,
    changeTheme,
    palettes,
    appearance,
    choosePreset: (id: string) =>
      changePalettes((choice) =>
        chooseOnboardingPreset(choice, id, appearance),
      ),
    enableWorktrees,
    changeWorktrees,
    notifyOnRunComplete,
    changeNotifications,
  };
}
