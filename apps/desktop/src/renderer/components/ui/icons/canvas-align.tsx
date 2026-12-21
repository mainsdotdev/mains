import type { SVGProps } from "react";

export function CanvasAlignLeft(props: SVGProps<SVGSVGElement>) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
    <path d="M2.5 2.5v19" />
    <rect x="6.5" y="5" width="15" height="5" rx="1.5" />
    <rect x="6.5" y="14" width="10" height="5" rx="1.5" />
  </svg>;
}

export function CanvasAlignCenter(props: SVGProps<SVGSVGElement>) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
    <path d="M12 2v3m0 5v4m0 5v3" />
    <rect x="3" y="5" width="18" height="5" rx="1.5" />
    <rect x="6" y="14" width="12" height="5" rx="1.5" />
  </svg>;
}

export function CanvasDistribute(props: SVGProps<SVGSVGElement>) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...props}>
    <path d="M2.5 3v18m19-18v18M3 12h6m6 0h6" />
    <rect x="9" y="5" width="6" height="14" rx="1.5" />
  </svg>;
}
