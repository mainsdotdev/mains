import { useState } from "react";
import { accountAvatarFileName } from "@mains/contracts/account-avatar";
import { User } from "@/components/ui/icons/space";
import { useLocalImageUrl } from "@/hooks/use-local-image-url";
import { cn } from "@/lib/cn";
import { proxiedImageSrc } from "@/lib/proxied-image-src";

interface AccountAvatarProps {
  avatarUrl?: string;
  displayName?: string;
  className?: string;
}

export function AccountAvatar({ avatarUrl, displayName, className }: AccountAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const localAvatar = accountAvatarFileName(avatarUrl) ? avatarUrl : undefined;
  const signedAvatar = useLocalImageUrl(localAvatar);
  const src = localAvatar ? signedAvatar : proxiedImageSrc(avatarUrl);
  const words = displayName?.trim().split(/\s+/) ?? [];
  const initials = words.length > 1
    ? words.slice(0, 2).map((word) => Array.from(word)[0]).join("")
    : Array.from(words[0] ?? "").slice(0, 2).join("");

  return (
    <span aria-hidden className={cn(
      "grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-primary-200 text-xs font-medium text-primary-700 dark:bg-primary-800 dark:text-primary-100",
      className,
    )}>
      {src && src !== failedSrc
        ? <img src={src} alt="" className="size-full object-cover" onError={() => setFailedSrc(src)} />
        : initials.toLocaleUpperCase() || <User className="size-1/2" />}
    </span>
  );
}
