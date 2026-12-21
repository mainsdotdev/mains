import { app, BrowserWindow, screen, type Input } from "electron";
import path from "node:path";
import type { OnboardingIntroTarget } from "../../shared/onboarding-intro";

// Measure the mounted welcome, including renderer zoom and native titlebar
// insets. A recovery page or a different setup step must never play the intro.
const measureWelcome = `(() => {
  const root = document.querySelector(".onboarding-intro");
  const rect = root?.querySelector(".onboarding-welcome-mark")?.getBoundingClientRect();
  if (!rect?.width || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  const style = getComputedStyle(root);
  return {
    surface: style.getPropertyValue("--onboarding-surface").trim(),
    ink: style.getPropertyValue("--onboarding-ink").trim(),
    dark: root.dataset.appearance === "dark",
    x: (rect.x + rect.width / 2) / innerWidth,
    y: (rect.y + rect.height / 2) / innerHeight,
    width: rect.width / innerWidth
  };
})()`;

type Welcome = OnboardingIntroTarget["mark"] & Pick<OnboardingIntroTarget, "dark" | "surface" | "ink">;
type Play = () => void;

/** Prepare a non-key child, keeping the real onboarding window as keyboard
 * owner. Both preparation and playback have independent fail-open deadlines. */
export async function prepareOnboardingIntro(owner: BrowserWindow, devServerUrl: string): Promise<Play | undefined> {
  let overlay: BrowserWindow | undefined;
  let disposed = false;
  let playbackTimer: ReturnType<typeof setTimeout> | undefined;
  const skip = (event: Electron.Event, input: Input) => {
    if (input.type !== "keyDown" || !["Escape", "Enter", " ", "ArrowRight", "Tab"].includes(input.key)) return;
    if (input.key !== "Tab") event.preventDefault();
    dispose();
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(playbackTimer);
    owner.removeListener("closed", dispose);
    owner.removeListener("hide", dispose);
    owner.removeListener("blur", dispose);
    owner.removeListener("resize", dispose);
    owner.removeListener("move", dispose);
    if (!owner.isDestroyed()) owner.webContents.removeListener("before-input-event", skip);
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
  }

  async function prepare(): Promise<Play | undefined> {
    const welcome: Welcome | null = await owner.webContents.executeJavaScript(measureWelcome);
    if (!welcome || disposed || owner.isDestroyed() || owner.isVisible()) return;
    const bounds = owner.getBounds();
    const content = owner.getContentBounds();
    const intro = new BrowserWindow({
      ...screen.getDisplayMatching(bounds).bounds,
      parent: owner, show: false, frame: false, transparent: true, hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, focusable: false, skipTaskbar: true, roundedCorners: false,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, devTools: !app.isPackaged,
      },
    });
    overlay = intro;
    intro.once("closed", dispose);
    intro.webContents.once("render-process-gone", dispose);
    intro.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    intro.webContents.on("will-navigate", (event) => event.preventDefault());
    if (app.isPackaged) await intro.loadFile(path.join(__dirname, "../renderer/onboarding-intro.html"));
    else await intro.loadURL(new URL("/onboarding-intro.html", devServerUrl).href);
    if (disposed) return;
    // Use the compositor's actual origin. A menu bar or a secondary display
    // can shift it away from the requested full-display rectangle.
    const display = intro.getContentBounds();
    const target: OnboardingIntroTarget = {
      dark: welcome.dark,
      surface: welcome.surface,
      ink: welcome.ink,
      display: { width: display.width, height: display.height },
      frame: { ...bounds, x: bounds.x - display.x, y: bounds.y - display.y },
      mark: {
        x: content.x - display.x + content.width * welcome.x,
        y: content.y - display.y + content.height * welcome.y,
        width: content.width * welcome.width,
      },
    };
    const painted = await intro.webContents.executeJavaScript(`window.prepareIntro(${JSON.stringify(target)})`);
    if (!painted || disposed || owner.isVisible()) return;
    return () => {
      if (disposed) return;
      try {
        owner.once("hide", dispose);
        owner.once("blur", dispose);
        owner.once("resize", dispose);
        owner.once("move", dispose);
        owner.webContents.on("before-input-event", skip);
        playbackTimer = setTimeout(dispose, 4200);
        intro.showInactive();
        void intro.webContents.executeJavaScript("window.playIntro()").then(dispose, dispose);
      } catch {
        dispose();
      }
    };
  }

  owner.once("closed", dispose);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<undefined>((resolve) => {
      timeout = setTimeout(() => resolve(undefined), 1500);
    });
    const play = await Promise.race([prepare(), deadline]);
    if (!play) dispose();
    return play;
  } catch (error) {
    if (!disposed) console.warn("Skipping onboarding intro", error);
    dispose();
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}
