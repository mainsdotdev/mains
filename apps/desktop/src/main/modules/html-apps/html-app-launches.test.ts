import { describe, expect, it, vi } from "vitest";
import { createHtmlAppLaunches } from "./html-app-launches";

describe("installed app launches", () => {
  it("queues cold and early launches without starting the Mains window", () => {
    const open = vi.fn();
    const launches = createHtmlAppLaunches("pomodoro", open);
    launches.request("pomodoro");
    launches.request("notes");
    expect(launches.shouldOpenMainWindow()).toBe(false);
    expect(open).not.toHaveBeenCalled();

    launches.start();
    expect(open.mock.calls).toEqual([["pomodoro"], ["notes"]]);
    launches.request("pomodoro");
    expect(open).toHaveBeenLastCalledWith("pomodoro");
  });

  it("honors a normal Mains launch received during a cold app startup", () => {
    const launches = createHtmlAppLaunches("pomodoro", vi.fn());
    launches.requestMainWindow();
    expect(launches.shouldOpenMainWindow()).toBe(true);
    expect(createHtmlAppLaunches(null, vi.fn()).shouldOpenMainWindow()).toBe(true);
  });

  it("lets a cold App Shim supply its own app identity on connection", () => {
    const open = vi.fn();
    const launches = createHtmlAppLaunches(null, open, true);
    launches.start();
    expect(open).not.toHaveBeenCalled();
    expect(launches.shouldOpenMainWindow()).toBe(false);
    launches.requestMainWindow();
    expect(launches.shouldOpenMainWindow()).toBe(true);
  });
});
