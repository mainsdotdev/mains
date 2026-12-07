import { OperationsError } from "./operations-lib";

/** Read the selected recipient's completed snapshots through the authenticated R2 API. */
export function createBackupReader(accountId: string, bucket: string, root: string, token: string, request = fetch) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects`;
  const snapshots = root + "/snapshots/";
  function isSnapshot(key: string) {
    return key.startsWith(snapshots) && /^[A-Za-z0-9_-]+\.json$/.test(key.slice(snapshots.length));
  }
  async function read(url: string) {
    const response = await request(url, { method: "GET", headers: { Authorization: `Bearer ${token}` },
      redirect: "error", signal: AbortSignal.timeout(120_000) });
    if (!response.ok) {
      await response.body?.cancel();
      // Share the existing R2 retry policy and keep provider response bodies out of logs.
      throw Object.assign(new Error("R2 API read failed"), { status: response.status });
    }
    return response;
  }
  return {
    async get(key: string) {
      const objects = root + "/objects/";
      if (!isSnapshot(key) && !(key.startsWith(objects) && /^[a-f0-9]{64}$/.test(key.slice(objects.length)))) {
        throw new OperationsError("Invalid backup object path");
      }
      return read(endpoint + "/" + key.split("/").map(encodeURIComponent).join("/"));
    },
    async list({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) {
      if (prefix !== snapshots) throw new OperationsError("Invalid backup snapshot prefix");
      const params = new URLSearchParams({ prefix, per_page: String(limit) });
      if (cursor) params.set("cursor", cursor);
      const page = await (await read(endpoint + "?" + params)).json();
      if (page.success !== true || !Array.isArray(page.result) ||
          !page.result.every((entry: { key?: unknown }) => typeof entry?.key === "string" && isSnapshot(entry.key))) {
        throw new OperationsError("Invalid R2 snapshot listing");
      }
      return { objects: page.result, truncated: page.result_info?.is_truncated ?? Boolean(page.result_info?.cursor), cursor: page.result_info?.cursor };
    },
  };
}
