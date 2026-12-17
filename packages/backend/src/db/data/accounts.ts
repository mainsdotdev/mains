import type { InferInsertModel } from "drizzle-orm";
import { accounts } from "../schema";

// ─────────────────────────────────────────────────────────────
// Default Account Seed Data
// ─────────────────────────────────────────────────────────────

type CreateAccountPayload = InferInsertModel<typeof accounts>;

export const DEFAULT_ACCOUNT_DISPLAY_NAME = "User";

export const seedAccounts: CreateAccountPayload[] = [
  {
    id: "default",
    displayName: DEFAULT_ACCOUNT_DISPLAY_NAME,
    email: "user@example.com",
    company: null,
    jobTitle: null,
    timezone: "UTC",
    locale: "en-US",
    website: null,
    avatarUrl: "",
    bio: null,
  },
];
