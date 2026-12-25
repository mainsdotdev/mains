import type { SVGProps } from "react";

export default function Text(props: SVGProps<SVGSVGElement>) {
  return <svg xmlns="http://www.w3.org/2000/svg" width={24} height={24} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4 7V4h16v3M12 4v16M8.5 20h7" />
  </svg>;
}
