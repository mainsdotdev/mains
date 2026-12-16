import type { PlaybookSummary } from "@mains/contracts/playbooks";
import { Playbooks } from "@/components/ui/icons";
import { columnSpacing, rowSpacing } from "../lib/steps";
import { StepIcon } from "./step-icon";

// The preview uses square icons in place of wide editor cards. Keep the saved
// columns and branches, with a minimum extent so a single icon stays small.
function Diagram({ steps }: { steps: NonNullable<PlaybookSummary["preview"]> }) {
  const nodes = steps.map(step => ({ ...step, x: step.x * 86 / columnSpacing, y: step.y * 68 / rowSpacing }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const xs = nodes.map(node => node.x);
  const ys = nodes.map(node => node.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  const width = Math.max(246, right - left + 54);
  const height = Math.max(108, bottom - top + 54);
  return <svg className="size-full" viewBox={`${(left + right - width) / 2} ${(top + bottom - height) / 2} ${width} ${height}`}>
    <g fill="none" stroke="currentColor" strokeWidth={1} className="text-primary-400 dark:text-primary-500">
      {nodes.map(node => node.links.map(({ to, port }) => {
        const target = byId.get(to);
        if (!target) return null;
        const mid = (target.x + node.x) / 2;
        return <path key={`${node.id}-${port}-${to}`}
          d={`M ${node.x} ${node.y} C ${mid} ${node.y} ${mid} ${target.y} ${target.x} ${target.y}`} />;
      }))}
    </g>
    {nodes.map(node => <g key={node.id} transform={`translate(${node.x} ${node.y})`}>
      <rect x={-22} y={-22} width={44} height={44} rx={13} strokeWidth={0.75}
        className="fill-primary stroke-primary-200 dark:fill-primary-800 dark:stroke-primary-700" />
      <g transform="translate(-10 -10)"><StepIcon action={node} bare /></g>
    </g>)}
  </svg>;
}

export function PlaybookPreview({ steps }: { steps: PlaybookSummary["preview"] }) {
  return <span aria-hidden className="grid h-36 w-full place-items-center overflow-hidden bg-primary-100/70 px-6 py-4 dark:bg-primary-950/50"
    style={{ backgroundImage: "radial-gradient(color-mix(in srgb, var(--color-primary-500) 27%, transparent) 0.8px, transparent 1px)",
      backgroundSize: "12px 12px", backgroundPosition: "center" }}>
    {steps?.length ? <Diagram steps={steps} /> : <Playbooks className="size-9 text-primary-400 dark:text-primary-600" />}
  </span>;
}
