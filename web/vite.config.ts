import solid from "@solidjs/vite-plugin";
import { defineConfig, loadEnv } from "vite";
import { publishSkills } from "./skillsPlugin";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  return {
    plugins: [solid(), publishSkills()],
    server: {
      port: 5173,
      // Signed-in local dev against a deployed stage: VITE_API_PROXY=https://<cloudfront domain>
      proxy: env.VITE_API_PROXY
        ? { "/api": { target: env.VITE_API_PROXY, changeOrigin: true } }
        : undefined,
    },
  };
});
