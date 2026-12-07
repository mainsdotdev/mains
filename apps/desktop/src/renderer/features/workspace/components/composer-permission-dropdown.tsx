import { useEffect, type ComponentProps } from "react";
import { PermissionModeDropdown } from "@/components/ui";
import { useGetCodexPermissionsQuery, useGetProviderAccountInfoQuery } from "@/lib/redux/api/providersApi";
import { codexPermissionOptions, codexPermissionLabels } from "@/lib/codex-permission-options";
import { ANTIGRAVITY_MODES } from "@/lib/provider-modes";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";

export function ComposerPermissionDropdown({ workspacePath, variant, ...props }: ComponentProps<typeof PermissionModeDropdown> & {
  variant: ProviderVariant; workspacePath?: string;
}) {
  const { providerId: id, label } = getProviderVariant(variant);
  const query = useGetCodexPermissionsQuery({ id, workspacePath }, { skip: variant !== "codex", refetchOnMountOrArgChange: true });
  const isAntigravity = variant === "antigravity";
  const account = useGetProviderAccountInfoQuery(id, { skip: !isAntigravity });
  const { refetch } = query;
  const { refetch: refetchAccount } = account;
  useEffect(() => { if (variant === "codex" && props.isOpen) void refetch(); }, [variant, props.isOpen, refetch]);
  useEffect(() => { if (isAntigravity && props.isOpen) void refetchAccount(); }, [isAntigravity, props.isOpen, refetchAccount]);
  if (isAntigravity) {
    const offered = account.error ? undefined : account.currentData?.antigravityPermissionModes;
    const available = ANTIGRAVITY_MODES.filter(({ value }) => offered?.includes(value));
    let statusMessage: string | undefined;
    if (!available.length) {
      statusMessage = account.isFetching ? `Loading ${label} permissions…` : `${label} permissions are unavailable on this computer.`;
    } else if (props.permissionMode === "auto" && !offered?.includes("auto") && offered?.includes("default")) {
      statusMessage = `Auto is unavailable. ${label} will use Ask.`;
    }
    return <PermissionModeDropdown {...props} variant={variant} modes={available} statusMessage={statusMessage} />;
  }
  const modes = variant === "codex" ? codexPermissionOptions(query.currentData, !!query.error, props.permissionMode) : undefined;
  return <PermissionModeDropdown {...props} variant={variant} modes={modes}
    modeLabels={modes ? codexPermissionLabels(modes) : undefined} />;
}
