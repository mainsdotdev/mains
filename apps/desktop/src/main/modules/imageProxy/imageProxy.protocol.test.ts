import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { imageProxyService } from "@mains/backend/modules/imageProxy";
import { registerImageProxyHandler } from "./imageProxy.protocol";

const handlers = new Map<string, (request: Request) => Promise<Response>>();
vi.mock("electron", () => ({
  app: {}, protocol: { handle: (scheme: string, handler: (request: Request) => Promise<Response>) => handlers.set(scheme, handler) },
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

it("lets the main renderer copy public favicons without sending GitHub credentials", async () => {
  const response = await load("favicon", "file://");
  expect(await response.text()).toBe("pixels");
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("file://");
  expect(response.headers.get("Vary")).toBe("Origin");
  expect(imageProxyService.safeImageFetch).toHaveBeenCalledWith(url, null);
  expect(imageProxyService.buildGithubAuthHeaders).not.toHaveBeenCalled();
});

it("keeps other origins and authenticated image pixels out of the favicon path", async () => {
  for (const origin of ["https://example.com", "null"]) {
    expect((await load("favicon", origin)).headers.has("Access-Control-Allow-Origin")).toBe(false);
  }
  expect((await load("proxy", "file://")).headers.has("Access-Control-Allow-Origin")).toBe(false);
  expect(imageProxyService.safeImageFetch).toHaveBeenLastCalledWith(url, { Authorization: "test" });
});
