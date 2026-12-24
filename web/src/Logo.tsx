import { LOGO_DOT, LOGO_PATH, LOGO_STROKE, LOGO_VIEWBOX } from "../../logo";

/** The Pivot mark. Decorative: the name is always next to it, or in the control's label. */
export function Logo(props: { size: number }) {
  return (
    <svg class="logo" height={props.size} viewBox={LOGO_VIEWBOX} aria-hidden="true">
      <path d={LOGO_PATH} fill="none" stroke="var(--logo)" stroke-width={LOGO_STROKE} stroke-linecap="round" />
      <circle cx={LOGO_DOT.cx} cy={LOGO_DOT.cy} r={LOGO_DOT.r} fill="var(--logo-dot)" />
    </svg>
  );
}
