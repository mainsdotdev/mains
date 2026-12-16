import { memo, useId } from "react";
import type { PlaybookNote } from "@mains/contracts/playbooks";

type ArtworkKind = "pen" | "highlighter" | "eraser" | "image" | "document" | PlaybookNote["kind"];
const violet = "color-mix(in oklch, var(--color-action) 62%, var(--viz-cat-5))";
const gold = "oklch(from color-mix(in oklch, var(--color-warning) 78%, var(--viz-cat-3)) calc(l + .11) c h)";

// The dock crops the bottom of each illustration, revealing more as it lifts.
export const ToolArtwork = memo(function ToolArtwork({ kind }: { kind: ArtworkKind }) {
  const id = useId();
  return <svg aria-hidden viewBox="0 0 56 58" fill="none">
    {(kind === "pen" || kind === "highlighter") && <>
      <defs>
        <linearGradient id={id}>
          <stop stopColor="var(--color-primary-300)" />
          <stop offset=".14" stopColor="var(--color-primary-50)" />
          <stop offset=".32" stopColor="var(--color-primary)" />
          <stop offset=".74" stopColor="var(--color-primary-200)" />
          <stop offset=".92" stopColor="var(--color-primary-50)" />
          <stop offset="1" stopColor="var(--color-primary-300)" />
        </linearGradient>
      </defs>
      {kind === "pen" ?
        <path d="M24 12 26.5 3.5Q28 0 29.5 3.5L32 12Z" fill="var(--color-primary-900)" stroke="var(--color-primary-500)" strokeWidth=".6" /> :
        <path d="M20 16V7L36 2V16Z" fill={gold} stroke="var(--color-warning)" strokeWidth=".8" />}
      <path d={kind === "pen" ? "M17 58V34Q17 30 18.4 26L24 11H32L37.6 26Q39 30 39 34V58" : "M12 58V34Q12 29 16 26L18 14H38L40 26Q44 29 44 34V58"}
        fill={`url(#${id})`} stroke="var(--color-primary-400)" strokeWidth=".6" />
      <path d="M17 33H39" stroke="var(--color-primary-500)" />
      <path d={kind === "pen" ? "M17.5 34.5H38.5" : "M12.5 34.5H43.5"} stroke={kind === "pen" ? "var(--viz-cat-2)" : gold} strokeWidth="2" />
      <path d="M20 34.5H29" stroke="var(--color-primary)" strokeOpacity=".45" strokeWidth="2" />
      <path d="M30 12 33 27Q33.7 29.5 33.7 32" stroke="var(--color-primary)" strokeOpacity=".8" />
    </>}
    {kind === "eraser" && <>
      <defs>
        <linearGradient id={id}>
          <stop stopColor="var(--viz-cat-5)" />
          <stop offset=".18" stopColor="color-mix(in srgb, var(--viz-cat-5) 62%, var(--color-primary))" />
          <stop offset="1" stopColor="var(--viz-cat-5)" />
        </linearGradient>
      </defs>
      <rect x="10" y="9" width="36" height="53" rx="6" fill={`url(#${id})`} />
      <rect x="11" y="10" width="34" height="13" rx="5" fill="var(--color-primary)" opacity=".35" />
      <path d="M10 26H46V58H10Z" fill="var(--color-primary-800)" opacity=".14" />
      <path d="M12 24H44" stroke="var(--color-primary)" strokeOpacity=".45" />
    </>}
    {kind === "image" && <>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="var(--viz-cat-1)" />
          <stop offset="1" stopColor="var(--color-primary)" />
        </linearGradient>
      </defs>
      <rect x="11" y="9" width="39" height="43" rx="3" transform="rotate(10 30 30)" fill="var(--color-primary-200)" />
      <g transform="rotate(-7 28 30)">
        <rect x="7" y="6" width="40" height="45" rx="3" fill="var(--color-primary)" stroke="var(--color-primary-300)" strokeWidth=".5" />
        <rect x="10" y="9" width="34" height="31" rx="1.5" fill={`url(#${id})`} />
        <circle cx="34" cy="17" r="4.5" fill="var(--color-warning)" />
        <circle cx="34" cy="17" r="4.5" fill="var(--color-primary)" opacity=".45" />
        <path d="M10 32 21 18 33 31 40 24 44 28V40H10Z" fill="var(--viz-cat-1)" />
        <path d="M16 24.4 21 18 27 24.5 22 22 21 24 19 22.5Z" fill="var(--color-primary)" />
        <path d="M10 29Q22 28 31 34L44 31V40H10Z" fill="var(--viz-cat-3)" />
        <path d="M10 39Q22 33 28 32T44 26V40H10Z" fill="color-mix(in srgb, var(--viz-cat-3) 60%, var(--color-primary-900))" />
      </g>
    </>}
    {kind === "document" && <>
      <defs>
        <linearGradient id={id} x2=".6" y2="1">
          <stop stopColor="var(--color-primary)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--viz-cat-1) 34%, var(--color-primary))" />
        </linearGradient>
      </defs>
      <rect x="7" y="13" width="33" height="42" rx="2" transform="rotate(-13 23 32)" fill="color-mix(in srgb, var(--viz-cat-1) 52%, var(--color-primary-400))" />
      <rect x="10" y="9" width="34" height="44" rx="2" transform="rotate(-6 27 31)" fill="color-mix(in srgb, var(--viz-cat-1) 42%, var(--color-primary))" />
      <path d="M14 54V7Q14 4 17 4H37L48 15V54Z" fill={`url(#${id})`} stroke="var(--color-primary-400)" strokeWidth=".5" />
      <path d="M37 4 48 15 40 17Q36 18 36 14Z" fill="var(--viz-cat-1)" opacity=".3" />
      <path d="M37 4 48 15H40Q37 15 37 12Z" fill="var(--color-primary)" />
      <path d="M20 15H29" stroke="var(--viz-cat-1)" strokeWidth="3" strokeLinecap="round" />
      <path d="M20 22H42M20 27H42M20 32H37M20 41H42M20 46H31" stroke="var(--color-primary-600)" strokeOpacity=".5" strokeWidth="1.6" strokeLinecap="round" />
    </>}
    {kind === "text" && <g transform="rotate(4 28 26)">
      <defs>
        <linearGradient id={id} x2=".35" y2="1">
          <stop stopColor={`color-mix(in srgb, ${violet} 28%, var(--color-primary))`} />
          <stop offset=".5" stopColor={`color-mix(in srgb, ${violet} 60%, var(--color-primary))`} />
          <stop offset="1" stopColor={violet} />
        </linearGradient>
        <path id={`${id}-letter`} d="M8 6H46L47 18H43Q41 10 34 10H32V31Q32 35 39 35V39H15V35Q22 35 22 31V10H20Q13 10 11 18H7Z" />
      </defs>
      <use href={`#${id}-letter`} x="2" y="2.5" fill={`color-mix(in srgb, ${violet} 68%, var(--color-primary-900))`} />
      <use href={`#${id}-letter`} x="1" y="1.3" fill={violet} />
      <use href={`#${id}-letter`} fill={`url(#${id})`} stroke="var(--color-primary)" strokeOpacity=".55" strokeWidth=".7" strokeLinejoin="round" />
      <path d="M9 7H45M23 11V30" stroke="var(--color-primary)" strokeOpacity=".5" strokeLinecap="round" />
    </g>}
    {kind === "sticky" && <g transform="rotate(-5 28 28)">
      <defs>
        <linearGradient id={id} x2=".25" y2="1">
          <stop stopColor={`color-mix(in srgb, ${gold} 54%, var(--color-primary))`} />
          <stop offset="1" stopColor={`color-mix(in srgb, ${gold} 84%, var(--color-primary))`} />
        </linearGradient>
        <linearGradient id={`${id}-curl`} x1="0" y1="0" x2=".65" y2=".65">
          <stop stopColor={gold} />
          <stop offset="1" stopColor="var(--color-primary)" />
        </linearGradient>
      </defs>
      <rect x="9" y="11" width="40" height="41" rx="1.5" transform="rotate(11 29 30)" fill="var(--color-warning)" />
      <path d="M8 8H48V34L34 48H8Z" fill={`url(#${id})`} stroke={gold} strokeWidth=".6" />
      <path d="M8 8H48V15H8Z" fill="var(--color-warning)" opacity=".22" />
      <path d="M8 8H48" stroke="var(--color-primary)" strokeOpacity=".65" />
      <path d="M15 24Q22 16 19 23T24 22Q28 17 26 22T32 22Q36 19 36 22T41 21M15 31Q23 29 32 30"
        stroke="var(--color-primary-800)" strokeOpacity=".64" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M31 48Q35 41 33 34Q40 36 48 34L34 48Z" fill="var(--color-primary-700)" opacity=".2" />
      <path d="M34 48Q37 41 35 33Q42 35 48 34Q43 43 34 48Z" fill={`url(#${id}-curl)`} />
    </g>}
  </svg>;
});
