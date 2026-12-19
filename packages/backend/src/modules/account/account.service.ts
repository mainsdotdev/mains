import type { AccountUpdateFields } from "@mains/contracts/account";
import { isAccountAvatarUrl } from "@mains/contracts/account-avatar";
import { discardAccountAvatar, storeAccountAvatar } from "./account-avatar.storage";
import { ACCOUNT_ID } from "./account.constants";
import { accountRepo } from "./account.repo";
import { validateUpdatePayload } from "./account.validation";
import {
  canImportGitHubProfile,
  formatAccountResponse,
  type AccountRecord,
  type AccountResponse,
} from "./account.dto";

async function saveAccount(
  data: AccountUpdateFields,
  avatarImage: unknown,
  expectedProfile?: AccountRecord,
): Promise<AccountResponse> {
  const localAvatar = avatarImage === undefined ? undefined : await storeAccountAvatar(avatarImage);
  let updated: AccountRecord | null = null;
  try {
    const fields = localAvatar ? { ...data, avatarUrl: localAvatar.reference } : data;
    updated = await accountRepo.update(ACCOUNT_ID, fields, expectedProfile);
    if (!updated) throw new Error("Account not found");
    return formatAccountResponse(updated);
  } finally {
    if (localAvatar && updated?.avatarUrl !== localAvatar.reference) await localAvatar.discard();
  }
}

// ─────────────────────────────────────────────────────────────
// Service - Business Logic
//
// Throw-style: methods return plain values and throw on failure; the
// ServiceResponse envelope is applied by handle() at the IPC seam.
// See CONTEXT.md "handle".
// ─────────────────────────────────────────────────────────────
export const accountService = {
  /**
   * Ensures the default account row exists
   */
  async ensureAccount(): Promise<AccountRecord> {
    const existing = await accountRepo.findById(ACCOUNT_ID);
    if (existing) return existing;

    await accountRepo.create({
      id: ACCOUNT_ID,
      timezone: "UTC",
      locale: "en-US",
    });

    const created = await accountRepo.findById(ACCOUNT_ID);
    if (!created) {
      throw new Error("Failed to initialize account row");
    }

    return created;
  },

  /**
   * Gets the current account
   */
  async getAccount(): Promise<AccountResponse> {
    return formatAccountResponse(await this.ensureAccount());
  },

  async importGitHubProfile(payload: unknown): Promise<AccountResponse> {
    const { data: { displayName, avatarUrl }, avatarImage } = validateUpdatePayload(payload);
    if (!displayName) throw new Error("Enter a display name.");
    if (avatarUrl === undefined || (avatarUrl && !isAccountAvatarUrl(avatarUrl))) throw new Error("Enter an HTTP or HTTPS image URL.");

    const account = await this.ensureAccount();
    if (!canImportGitHubProfile(account)) return formatAccountResponse(account);

    return saveAccount({ displayName, avatarUrl }, avatarImage, account);
  },

  /**
   * Updates the current account
   */
  async updateAccount(payload: unknown): Promise<AccountResponse> {
    const { data, errors, avatarImage } = validateUpdatePayload(payload);

    if (Object.keys(errors).length > 0) {
      throw new Error(
        Object.entries(errors)
          .map(([field, msg]) => `${field}: ${msg}`)
          .join("; "),
      );
    }

    if (avatarImage === undefined && Object.keys(data).length === 0) {
      throw new Error("No fields to update");
    }

    const account = await this.ensureAccount();
    const updated = await saveAccount(data, avatarImage);
    if (account.avatarUrl && account.avatarUrl !== updated.avatarUrl) {
      await discardAccountAvatar(account.avatarUrl);
    }
    return updated;
  },
};
