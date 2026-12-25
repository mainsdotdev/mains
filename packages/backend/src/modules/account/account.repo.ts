import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { accounts } from "../../db/schema";
import type { AccountUpdateFields } from "@mains/contracts/account";
import type { AccountRecord } from "./account.dto";

// ─────────────────────────────────────────────────────────────
// Repository - Drizzle queries
// ─────────────────────────────────────────────────────────────
export const accountRepo = {
  async findById(id: string): Promise<AccountRecord | null> {
    const db = getDb();
    const result = await db.query.accounts.findFirst({
      where: eq(accounts.id, id),
    });
    return result ?? null;
  },

  async create(data: { id: string; timezone: string; locale: string }): Promise<void> {
    const db = getDb();
    await db.insert(accounts).values(data).onConflictDoNothing();
  },

  async update(
    id: string,
    data: AccountUpdateFields,
    expectedProfile?: Pick<AccountRecord, "displayName" | "avatarUrl">,
  ): Promise<AccountRecord | null> {
    const db = getDb();
    const match = expectedProfile ? and(
      eq(accounts.id, id),
      sql`${accounts.displayName} IS ${expectedProfile.displayName}`,
      sql`${accounts.avatarUrl} IS ${expectedProfile.avatarUrl}`,
    ) : eq(accounts.id, id);
    const updated = db
      .update(accounts)
      .set({
        ...data,
        updatedAt: sql`(unixepoch())`,
      })
      .where(match)
      .returning()
      .get();

    return updated ?? this.findById(id);
  },
};
