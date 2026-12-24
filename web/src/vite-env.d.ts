/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_REGION?: string;
  readonly VITE_USER_POOL_ID?: string;
  readonly VITE_USER_POOL_CLIENT_ID: string;
  /** "off" runs the prototype without sign-in. */
  readonly VITE_AUTH?: string;
  /** "api" or "idb": overrides the data backend. */
  readonly VITE_DATA?: "api" | "idb";
  readonly VITE_SIGNUPS?: "closed" | "open";
  /** Deployed origin to proxy /api to in `bun run dev`. */
  readonly VITE_API_PROXY?: string;
}
