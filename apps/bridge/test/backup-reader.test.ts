import { expect, it, vi } from "vitest";
import { checkFreshness, r2Request } from "../scripts/automatic-backup-lib";
import { createBackupReader } from "../scripts/backup-reader";

const root = `v2/production/${"a".repeat(64)}/${"b".repeat(64)}`;
const snapshots = root + "/snapshots/";
const object = root + "/objects/" + "c".repeat(64);
const endpoint = "https://api.cloudflare.com/client/v4/accounts/account/r2/buckets/test-backups/objects";

it("reads both pages of snapshots with the selected account's credentials", async () => {
  const newest = "2026-12-06T08:00:00.000Z", older = "2026-12-05T08:00:00.000Z";
  const cursor = "next+/=";
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(String(input));
    expect(options?.method).toBe("GET");
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer test-only");
    if (url.searchParams.has("prefix")) {
      expect(url.origin + url.pathname).toBe(endpoint);
      expect(url.searchParams.get("prefix")).toBe(snapshots);
      expect(url.searchParams.get("per_page")).toBe("1000");
      const page = url.searchParams.get("cursor");
      expect([null, cursor]).toContain(page);
      return Response.json({ success: true, result: [{ key: snapshots + (page ? "new.json" : "old.json") }],
        result_info: page ? { is_truncated: false } : { is_truncated: true, cursor } });
    }
    expect([endpoint + "/" + snapshots + "new.json", endpoint + "/" + snapshots + "old.json"]).toContain(url.href);
    return Response.json({ version: 1, root, completedAt: url.href.endsWith("new.json") ? newest : older,
      manifest: { key: object, sha256: "c".repeat(64), size: 1200, etag: "d".repeat(32) }, objects: [] });
  });
  const reader = createBackupReader("account", "test-backups", root, "test-only", request);
  expect(await checkFreshness(reader, root, Date.parse(newest))).toBe(newest);
  expect(request).toHaveBeenCalledTimes(4);
});

it("streams object bytes and rejects reads outside the selected snapshot pool", async () => {
  const bytes = new Uint8Array([0, 255, 14]);
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes));
  const reader = createBackupReader("account", "test-backups", root, "test-only", request);
  expect(new Uint8Array(await (await reader.get(object)).arrayBuffer())).toEqual(bytes);
  expect(request.mock.calls[0][0]).toBe(endpoint + "/" + object);
  for (const path of [snapshots + "../other.json", snapshots + "%2Fother.json", object.replace("/production/", "/staging/")]) {
    await expect(reader.get(path)).rejects.toThrow(/path/);
  }
  await expect(reader.list({ prefix: "", limit: 1000 })).rejects.toThrow(/prefix/);
  expect(request).toHaveBeenCalledTimes(1);
});

it("preserves HTTP error status for the existing retry policy and omits provider error bodies", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider details", { status: 403 }));
  const reader = createBackupReader("account", "test-backups", root, "test-only", request);
  await expect(r2Request("BACKUPS GET", () => reader.get(object), true)).rejects.toThrow("BACKUPS GET failed (HTTP 403, attempts=1)");
  expect(request).toHaveBeenCalledTimes(1);
});
