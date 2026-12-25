export interface AccountUpdateFields {
  displayName?: string;
  email?: string;
  company?: string;
  jobTitle?: string;
  timezone?: string;
  locale?: string;
  website?: string;
  avatarUrl?: string;
  bio?: string;
}

export interface UpdateAccountRequest extends AccountUpdateFields {
  /** Base64 image bytes. Only the stored avatar reference is persisted. */
  avatarImage?: string;
}
