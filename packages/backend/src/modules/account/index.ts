// IPC
export { registerAccountIpc, unregisterAccountIpc } from "./account.ipc";

// Service
export { accountService } from "./account.service";
export { resolveAccountAvatarPath } from "./account-avatar.storage";

// Repository

// Validation
export { validateUpdatePayload, type ValidationResult } from "./account.validation";

// DTOs
export {
  formatAccountResponse,
  DEFAULT_ACCOUNT,
  type AccountRecord,
  type AccountResponse,
  type UpdateAccountRequest,
} from "./account.dto";

// Constants
export { ACCOUNT_ID, FIELD_LIMITS } from "./account.constants";
