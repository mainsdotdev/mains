import type { SVGProps } from "react";

export default function Playbooks({ filled = false, ...props }: SVGProps<SVGSVGElement> & { filled?: boolean }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M9.5 6h5M6 9.5v5M9.5 18h5" />
      <rect x={2.5} y={2.5} width={7} height={7} rx={2.25} />
      <rect x={15} y={3} width={6} height={6} rx={1.8} transform="rotate(45 18 6)" />
      <rect x={2.5} y={14.5} width={7} height={7} rx={2.25} />
      <path d="M14.5 16.1c0-1.75.83-2.2 2.4-1.35l3.25 1.76c1.8 1 1.8 1.98 0 2.98l-3.25 1.76c-1.57.85-2.4.4-2.4-1.35Z" />
    </svg>
  );
}
