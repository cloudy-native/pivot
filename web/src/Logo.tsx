import { LOGO_MARKUP, LOGO_VIEWBOX } from "../../logo";

/** The Stephen mark. Decorative: the name is always next to it, or in the control's label. */
export function Logo(props: { size: number }) {
  return <svg class="logo" height={props.size} viewBox={LOGO_VIEWBOX} aria-hidden="true" innerHTML={LOGO_MARKUP} />;
}
