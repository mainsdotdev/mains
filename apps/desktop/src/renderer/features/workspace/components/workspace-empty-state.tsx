import { useId } from "react";
import { Mains } from "@/components/ui/icons";
import "./workspace-empty-state.css";

export function WorkspaceEmptyState() {
  const filterId = useId();

  return (
    <div className="workspace-empty-state flex flex-col items-center py-2 text-center shrink-0 w-full max-w-210">
      <svg className="absolute size-0" aria-hidden>
        <defs>
          <filter id={filterId} primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
            {/* Offset the silhouette in each direction to light only its inner edges. */}
            <feGaussianBlur in="SourceAlpha" stdDeviation="0.048" result="softSilhouette" />
            <feOffset in="softSilhouette" dy="0.065" result="lowerSilhouette" />
            <feComposite in="SourceAlpha" in2="lowerSilhouette" operator="out" result="upperEdge" />
            <feFlood floodColor="var(--workspace-logo-shadow)" />
            <feComposite in2="upperEdge" operator="in" result="shadow" />

            <feOffset in="SourceAlpha" dy="-0.022" result="upperSilhouette" />
            <feComposite in="SourceAlpha" in2="upperSilhouette" operator="out" result="lowerEdge" />
            <feFlood floodColor="var(--workspace-logo-highlight)" />
            <feComposite in2="lowerEdge" operator="in" result="highlight" />

            <feMerge>
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="shadow" />
              <feMergeNode in="highlight" />
            </feMerge>
          </filter>
        </defs>
      </svg>
      <Mains
        className="h-14 w-auto shrink-0"
        filter={`url(#${filterId})`}
        aria-hidden
      />
    </div>
  );
}
