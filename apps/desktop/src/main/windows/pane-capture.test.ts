import { beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { registerPaneCaptureIpc, unregisterPaneCaptureIpc } from "./pane-capture";

const mock = vi.hoisted(() => ({ handle: vi.fn(), remove: vi.fn(), window: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: { handle: mock.handle, removeHandler: mock.remove } }));
vi.mock("./mainWindow", () => ({ getMainWindow: mock.window }));

const resize = vi.fn(() => ({ toJPEG: () => Buffer.from("test") }));
const capturePage = vi.fn(async () => ({ isEmpty: () => false, getSize: () => ({ width: 800, height: 1600 }), resize }));
const contents = { mainFrame: {}, capturePage, getZoomFactor: () => 1.25 };
const sender = { sender: contents, senderFrame: contents.mainFrame };
const rect = { x: 104, y: 51, width: 400, height: 740 };

beforeEach(() => {
  vi.clearAllMocks();
  mock.window.mockReturnValue({
    webContents: contents, isDestroyed: () => false, getContentBounds: () => ({ width: 1440, height: 1000 }),
  });
  registerPaneCaptureIpc();
  return () => unregisterPaneCaptureIpc();
});

it("captures only the main renderer's own pane in zoomed coordinates and bounds the image size", async () => {
  const [channel, invoke] = mock.handle.mock.calls[0];
  expect(channel).toBe(CHANNELS.app.capturePane);
  expect(await invoke(sender, rect)).toEqual({ success: true, data: "data:image/jpeg;base64,dGVzdA==" });
  expect(capturePage).toHaveBeenCalledWith({ x: 130, y: 64, width: 500, height: 925 });
  expect(resize).toHaveBeenCalledWith(expect.objectContaining({ width: 640 }));
});

it("rejects other renderers, subframes and out-of-window rectangles before capture", async () => {
  const [, invoke] = mock.handle.mock.calls[0];
  expect((await invoke({ ...sender, sender: {} }, rect)).success).toBe(false);
  expect((await invoke({ ...sender, senderFrame: {} }, rect)).success).toBe(false);
  for (const invalid of [{ y: -5 }, { width: 0 }, { width: Infinity }, { height: 900 }, { x: NaN }]) {
    expect((await invoke(sender, { ...rect, ...invalid })).data).toBeNull();
  }
  expect(capturePage).not.toHaveBeenCalled();
});
