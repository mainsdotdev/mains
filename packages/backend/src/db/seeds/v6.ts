import { and, eq, inArray, sql } from "drizzle-orm";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { getLocalBackendId } from "../backend-identity";
import { appSettings, providers, pulses, runs, spaces } from "../schema";
import type { DatabaseInstance } from "../types";

/** Keep the provider foreign key and the original conversation/session identities. */
export async function run(db: DatabaseInstance): Promise<void> {
  const id = LEGACY_COPILOT_PROVIDER_ID;
  const local = getLocalBackendId(db);
  db.transaction((tx) => {
    tx.update(providers).set({ isEnabled: false, updatedAt: sql`(unixepoch())` })
      .where(and(eq(providers.id, id), eq(providers.isEnabled, true))).run();

    // Pending bookmark jobs recheck this preference before contacting a model.
    tx.update(appSettings).set({ atlasAutoTagging: null })
      .where(sql`CASE WHEN json_valid(${appSettings.atlasAutoTagging})
        THEN json_extract(${appSettings.atlasAutoTagging}, '$.providerId') = ${id} ELSE 0 END`).run();

    // Replica schedules are governed by their owning backend. Keep the local
    // schedule definition so the user can choose a new provider and resume.
    tx.update(pulses).set({ isActive: false, nextRunAt: null, updatedAt: sql`(unixepoch())` })
      .where(and(eq(pulses.providerId, id), eq(pulses.isActive, true),
        inArray(pulses.ownerBackendId, ["", local]))).run();

    // Older conversations can lack a space id. Keep the entrypoint whenever
    // this provider has history, even if a particular run has no space link.
    const history = tx.select({ id: runs.id }).from(runs).where(eq(runs.providerId, id)).get();
    if (history) return;
    const archived = tx.update(spaces).set({ isArchived: true })
      .where(and(eq(spaces.id, "copilot"), eq(spaces.providerId, id))).run();
    if (archived.changes) {
      tx.update(appSettings).set({ activeSpaceId: null }).where(eq(appSettings.activeSpaceId, "copilot")).run();
    }
  });
}
