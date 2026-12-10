import { useId, type ReactNode, type SVGProps } from "react";
import Globe from "./space/globe";

export type AtlasToolAction = "read" | "update" | "create" | "covers";

/**
 * Small glyphs drawn in the bottom-right corner, centred on (18.5, 18.5) of the
 * 24-unit box. They are sized for a 16px icon, so strokes stay thick.
 */
const BADGES: Record<AtlasToolAction, ReactNode> = {
  read: <>
    <path stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round"
      d="M13.75 18.5C14.9 16.4 16.5 15.25 18.5 15.25S22.1 16.4 23.25 18.5C22.1 20.6 20.5 21.75 18.5 21.75S14.9 20.6 13.75 18.5Z" />
    <circle cx={18.5} cy={18.5} r={1.5} fill="currentColor" />
  </>,
  update: <path fill="currentColor" stroke="currentColor" strokeWidth={0.5} strokeLinejoin="round"
    d="M14 23l.6-3.1 6-6 2.5 2.5-6 6L14 23Z" />,
  create: <path stroke="currentColor" strokeWidth={2} strokeLinecap="round" d="M18.5 14.25v8.5M14.25 18.5h8.5" />,
  covers: <>
    <rect x={14.25} y={14.75} width={8.5} height={7.5} rx={1.75} stroke="currentColor" strokeWidth={1.5} />
    <path fill="currentColor" d="M15 21.5v-.55l2.75-2.5 2 1.8 1.05-.9 2.2 2.15Z" />
  </>,
};

/**
 * The Atlas globe with a corner badge naming the operation, so a row of Atlas
 * tool calls reads as read / update / create / covers instead of identical
 * globes. A mask carves a gap around the badge, so it reads on any surface.
 */
export default function AtlasTool({ action, ...props }: SVGProps<SVGSVGElement> & { action: AtlasToolAction }) {
  const maskId = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={24} height={24} viewBox="0 0 24 24" fill="none" {...props}>
      <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
        <rect width={24} height={24} fill="white" />
        <circle cx={18.5} cy={18.5} r={7} fill="black" />
      </mask>
      <g mask={`url(#${maskId})`}>
        <Globe x={0} y={0} width={24} height={24} />
      </g>
      {BADGES[action]}
    </svg>
  );
}
