// The Stephen logo: a "Hello, my name is" tag with an S on it. The app, the website and scripts/icons.ts all draw it
// from here. After a change, run `bun scripts/icons.ts` and `bun website/scripts/og.ts` to redraw the files made from it.

/** Just the tag, without the space around it that an icon has. */
export const LOGO_VIEWBOX = "3.5 5 25 22";

/** Two three-quarter circles, the top one turning left and the bottom one right. */
const S = "M21.5 10.5A5.5 5.5 0 1 0 16 16A5.5 5.5 0 1 1 10.5 21.5";

/** The tag as SVG markup, to put inside an <svg>. Its colours suit light and dark backgrounds alike. */
export const LOGO_MARKUP =
  `<rect x="3.5" y="5" width="25" height="22" rx="3.5" fill="#ffc04d"/>` +
  `<rect x="5.5" y="10.5" width="21" height="13.5" rx="1" fill="#fff"/>` +
  `<path transform="translate(16 17.25) scale(.4) translate(-16 -16)" d="${S}" fill="none" stroke="#14182b" stroke-width="6" stroke-linecap="round"/>`;

/** The app icon. `radius` rounds its corners; leave it 0 where the device rounds them, which may cut a circle: the tag is smaller then. */
export const iconSvg = (radius = 0) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32"${radius ? ` rx="${radius}"` : ""} fill="#3b5bdb"/>` +
  `<g transform="translate(16 16) scale(${radius ? 1 : 0.82}) translate(-16 -16)">${LOGO_MARKUP}</g></svg>`;
