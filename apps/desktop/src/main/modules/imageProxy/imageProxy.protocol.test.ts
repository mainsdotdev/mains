import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { imageProxyService } from "@mains/backend/modules/imageProxy";
import { configureBackendRuntime, getBackendRuntime } from "@mains/backend/runtime/backend-runtime";
import { registerImageProxyHandler } from "./imageProxy.protocol";

const handlers = new Map<string, (request: Request) => Promise<Response>>();
vi.mock("electron", () => ({
  app: { getPath: () => "" }, protocol: { handle: (scheme: string, handler: (request: Request) => Promise<Response>) => handlers.set(scheme, handler) },
}));

const url = "https://github.com/favicon.ico";
function load(host: string, origin: string) {
  return handlers.get("mains-img")!(new Request(`mains-img://${host}?url=${encodeURIComponent(url)}`, { headers: { Origin: origin } }));
}

beforeEach(() => {
  vi.spyOn(imageProxyService, "buildGithubAuthHeaders").mockResolvedValue({ Authorization: "test" });
  vi.spyOn(imageProxyService, "safeImageFetch").mockImplementation(async () =>
    new Response("pixels", { headers: { "Content-Type": "image/png" } }));
  registerImageProxyHandler(() => "file://");
});
afterEach(() => { handlers.clear(); vi.restoreAllMocks(); });

it.each(["favicon", "avatar"])("lets the renderer copy a public %s without sending GitHub credentials", async host => {
  const response = await load(host, "file://");
  expect(await response.text()).toBe("pixels");
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("file://");
  expect(response.headers.get("Vary")).toBe("Origin");
  expect(imageProxyService.safeImageFetch).toHaveBeenCalledWith(url, null);
  expect(imageProxyService.buildGithubAuthHeaders).not.toHaveBeenCalled();
});

it("keeps other origins and authenticated images out of menu icons", async () => {
  for (const origin of ["https://example.com", "null"]) {
    expect((await load("favicon", origin)).headers.has("Access-Control-Allow-Origin")).toBe(false);
    expect((await load("avatar", origin)).headers.has("Access-Control-Allow-Origin")).toBe(false);
  }
  expect((await load("proxy", "file://")).headers.has("Access-Control-Allow-Origin")).toBe(false);
  expect(imageProxyService.safeImageFetch).toHaveBeenLastCalledWith(url, { Authorization: "test" });
});

it("allows the main renderer to copy cached app icons into native menus", async () => {
  const root = await mkdtemp(join(tmpdir(), "mains-app-menu-"));
  vi.spyOn(app, "getPath").mockReturnValue(root);
  try {
    const icons = join(root, "app-icons");
    await mkdir(icons);
    await writeFile(join(icons, "viewer.png"), "pixels");
    const read = (name: string, origin: string) =>
      handlers.get("mains-appicon")!(new Request(`mains-appicon://icon/${name}`, { headers: { Origin: origin } }));
    const response = await read("viewer.png", "file://");
    expect(await response.text()).toBe("pixels");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("file://");
    expect(response.headers.get("Vary")).toBe("Origin");
    expect((await read("viewer.png", "https://example.com")).headers.has("Access-Control-Allow-Origin")).toBe(false);
    expect((await read("missing.png", "file://")).headers.has("Access-Control-Allow-Origin")).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("allows only signed profile pictures to be copied from local images by the main renderer", async () => {
  const root = await mkdtemp(join(tmpdir(), "mains-profile-menu-"));
  const restore = configureBackendRuntime({ ...getBackendRuntime(), getPath: () => root });
  try {
    const file = "a".repeat(32) + ".png";
    const avatars = join(root, "profile", "avatars");
    await mkdir(avatars, { recursive: true });
    const avatar = join(avatars, file);
    const other = join(root, file);
    await Promise.all([writeFile(avatar, "photo"), writeFile(other, "other")]);
    const read = (src: string, origin = "file://") =>
      handlers.get("mains-localimg")!(new Request(src, { headers: { Origin: origin } }));
    const signed = imageProxyService.signLocalImageUrl(avatar)!;
    const response = await read(signed);
    expect(await response.text()).toBe("photo");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("file://");
    expect(response.headers.get("Vary")).toBe("Origin");
    expect((await read(signed, "https://example.com")).headers.has("Access-Control-Allow-Origin")).toBe(false);
    expect((await read(imageProxyService.signLocalImageUrl(other)!)).headers.has("Access-Control-Allow-Origin")).toBe(false);
    const unsigned = await read(`mains-localimg://img/?path=${encodeURIComponent(avatar)}`);
    expect(unsigned.status).toBe(403);
    expect(unsigned.headers.has("Access-Control-Allow-Origin")).toBe(false);
  } finally {
    restore();
    await rm(root, { recursive: true, force: true });
  }
});
