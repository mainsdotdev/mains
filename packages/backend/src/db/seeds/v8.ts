import { and, eq, sql } from "drizzle-orm";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { DEFAULT_PI_PERMISSION_MODE } from "@mains/contracts/run-settings";
import { providers } from "../schema";
import type { DatabaseInstance } from "../types";

// v7 seeded Ask as Pi's only option. Leave existing conversation snapshots alone.
export async function run(db: DatabaseInstance): Promise<void> {
  db.update(providers)
    .set({
      config: sql`json_set(${providers.config}, '$.permissionMode', ${DEFAULT_PI_PERMISSION_MODE})`,
      updatedAt: sql`(unixepoch())`,
    })
    .where(and(
      eq(providers.id, PROVIDER_IDS.pi),
      sql`CASE WHEN json_valid(${providers.config}) THEN json_extract(${providers.config}, '$.permissionMode') = 'default' ELSE 0 END`,
    ))
    .run();
}
