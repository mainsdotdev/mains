import type { SVGProps } from "react";

export default function Reload(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M19.5 13.5A7.5 7.5 0 1 1 12 6h3.25M12 2.25 15.25 6 12 9.75" />
    </svg>
  );
}
