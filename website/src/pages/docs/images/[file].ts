import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute } from "astro";
import { IMAGES_DIR, imageFiles } from "../../../lib/docs";

const TYPES: Record<string, string> = { mp4: "video/mp4", svg: "image/svg+xml", webp: "image/webp" };

/** docs/images, served as is. */
export const getStaticPaths = () => imageFiles().map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) =>
  new Response(new Uint8Array(readFileSync(join(IMAGES_DIR, params.file!))), { headers: { "Content-Type": TYPES[params.file!.split(".").pop()!] } });
