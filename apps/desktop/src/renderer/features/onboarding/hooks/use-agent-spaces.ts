import { useMemo } from "react";
import {
  useGetSpacesQuery,
  useArchiveSpaceMutation,
  useUnarchiveSpaceMutation,
} from "@/lib/redux/api";
import type { Space } from "@/lib/redux/api/spaceApi";
import {
  type OnboardingAgentId,
  isOnboardingAgentId,
} from "../onboarding-agents";

export function useAgentSpaces() {
  const { data: spaces, isFetching } = useGetSpacesQuery();
  const [archiveSpace, { isLoading: archiving }] = useArchiveSpaceMutation();
  const [unarchiveSpace, { isLoading: unarchiving }] = useUnarchiveSpaceMutation();
  const isUpdating = isFetching || archiving || unarchiving;

  const spacesById = useMemo(() => {
    const map = new Map<OnboardingAgentId, Space>();
    for (const space of spaces ?? []) {
      if (isOnboardingAgentId(space.id)) map.set(space.id, space);
    }
    return map;
  }, [spaces]);
  const visibleAgentCount = Array.from(spacesById.values()).filter((space) => !space.isArchived).length;

  const toggleAgent = async (id: OnboardingAgentId) => {
    const space = spacesById.get(id);
    if (!space || isUpdating) return;

    if (space.isArchived) {
      await unarchiveSpace(space.id).unwrap();
      return;
    }

    if (visibleAgentCount > 1) await archiveSpace(space.id).unwrap();
  };

  return { visibleAgentCount, spacesById, isUpdating, toggleAgent };
}
