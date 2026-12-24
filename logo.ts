// The Pivot logo: a P that turns around a point. The app, the website and scripts/icons.ts all draw it from here.
// After a change, run `bun scripts/icons.ts` and `bun website/scripts/og.ts` to redraw the files made from it.

/** Just the mark, without the space around it that an icon has. */
export const LOGO_VIEWBOX = "7 4 19 24";
export const LOGO_STROKE = 3.8;
/** Up the stem, then around the point. */
export const LOGO_PATH = "M9.5 25.5V13A7 7 0 1 1 16.5 20";
export const LOGO_DOT = { cx: 16.5, cy: 13, r: 2.7 };

/** The mark as SVG markup, to put inside an <svg>. */
export const logoMarkup = (line: string, dot: string) =>
  `<path d="${LOGO_PATH}" fill="none" stroke="${line}" stroke-width="${LOGO_STROKE}" stroke-linecap="round"/>` +
  `<circle cx="${LOGO_DOT.cx}" cy="${LOGO_DOT.cy}" r="${LOGO_DOT.r}" fill="${dot}"/>`;

/** The app icon. `radius` rounds its corners; leave it 0 where the device rounds them. */
export const iconSvg = (radius = 0) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32"${radius ? ` rx="${radius}"` : ""} fill="#3b5bdb"/>` +
  `<g transform="translate(16 16) scale(.88) translate(-16.4 -15.75)">${logoMarkup("#fff", "#ffc04d")}</g></svg>`;
