import type { SVGProps } from "react";

export default function SidebarFilter(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={24}
      height={24}
      color="currentColor"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      {...props}
    >
      <path d="M2.99609 5H20.9961" />
      <path d="M5.99609 12H17.9961" />
      <path d="M8.99609 19H14.9961" />
    </svg>
  );
}
