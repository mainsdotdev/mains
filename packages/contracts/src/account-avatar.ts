export const ACCOUNT_AVATAR_MAX_BYTES = 8 * 1024 * 1024;
export const ACCOUNT_AVATAR_ACCEPT = "image/png,image/jpeg,.png,.jpg,.jpeg";

export function accountAvatarFileName(value: string | null | undefined): string | undefined {
  return value?.match(/^mains-avatar:([a-f0-9]{32}\.(?:png|jpg))$/)?.[1];
}

export function isAccountAvatarUrl(value: string): boolean {
  const url = URL.parse(value);
  return !!url && (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
}
