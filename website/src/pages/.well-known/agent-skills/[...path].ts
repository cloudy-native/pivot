import type { APIRoute } from "astro";
import { SKILLS_BASE, skillFiles } from "../../../lib/skills";

export const getStaticPaths = () => [...skillFiles().keys()].map((p) => ({ params: { path: p.slice(SKILLS_BASE.length + 1) } }));

export const GET: APIRoute = ({ params }) =>
  new Response(skillFiles().get(`${SKILLS_BASE}/${params.path}`), {
    headers: { "Content-Type": params.path!.endsWith(".json") ? "application/json" : "text/markdown; charset=utf-8" },
  });
