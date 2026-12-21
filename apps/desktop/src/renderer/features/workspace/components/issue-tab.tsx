import type { IssueWithEntity } from "@/lib/redux/api";
import { BaseTab } from "./base-tab";
import { ProviderIcon } from "./provider-icon";

export function IssueTab({ issue, isActive, onClick, onClose }: {
  issue: IssueWithEntity;
  isActive: boolean;
  onClick: () => void;
  onClose: (e: React.MouseEvent) => void;
}) {
  const { issue: iss, entity } = issue;
  const label =
    iss.number != null
      ? `#${iss.number} ${entity.title || ""}`
      : entity.title || "Issue";

  return (
    <BaseTab
      isActive={isActive}
      onClick={onClick}
      onClose={onClose}
      icon={<ProviderIcon provider={iss.provider} />}
      label={label}
      tooltip={label}
    />
  );
}
