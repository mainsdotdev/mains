import type { SVGProps } from "react";

const shell = "M9.5 3.5h5C19.1 3.5 21.5 5.9 21.5 10.25C21.5 16.75 18.5 20.75 14 20.75h-4C5.5 20.75 2.5 16.75 2.5 10.25C2.5 5.9 4.9 3.5 9.5 3.5Z";
const lens = "M6.75 11.75a5.25 5.25 0 1 0 10.5 0 5.25 5.25 0 1 0-10.5 0Z";
const shellAndLens = `${shell} ${lens}`;

export default function AssistantSteps({ filled = false, ...props }: SVGProps<SVGSVGElement> & { filled?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={24} height={24} viewBox="0 0 24 24" fill="none" {...props}>
      {filled ? (
        <path fill="currentColor" fillRule="evenodd" d={shellAndLens} />
      ) : (
        <path stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" d={shellAndLens} />
      )}
      <path
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        d="M6.95 10.4h10.1M9.9 12.65a2.1 2.1 0 0 0 4.2 0"
      />
    </svg>
  );
}
