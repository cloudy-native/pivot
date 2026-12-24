import { Amplify } from "aws-amplify";
import { render } from "@solidjs/web";
import { fetchAuthSession } from "aws-amplify/auth";
import { App } from "./App";
import { useBackend } from "./data/backend";

interface RuntimeConfig {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  /** "api" (Aurora via /api) or "idb" (offline prototype). */
  data?: "api" | "idb";
  /** "closed": Cognito refuses new accounts, and the sign-up screen says so. */
  signUps?: "closed" | "open";
}

/** Deployed: /config.json from CDK. Local dev: VITE_* env vars. */
async function loadConfig(): Promise<RuntimeConfig> {
  const env = import.meta.env;
  if (env.DEV && env.VITE_USER_POOL_ID) {
    return {
      region: env.VITE_REGION ?? "us-east-1",
      userPoolId: env.VITE_USER_POOL_ID,
      userPoolClientId: env.VITE_USER_POOL_CLIENT_ID,
      // `bun run dev` proxies /api to VITE_API_PROXY when set.
      data: env.VITE_DATA ?? (env.VITE_API_PROXY ? "api" : "idb"),
      signUps: env.VITE_SIGNUPS,
    };
  }
  const res = await fetch("/config.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`config.json: ${res.status}`);
  return res.json();
}

export async function boot(root: HTMLElement) {
  const cfg = await loadConfig();
  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId: cfg.userPoolId,
        userPoolClientId: cfg.userPoolClientId,
        loginWith: { email: true },
      },
    },
  });
  if ((import.meta.env.VITE_DATA ?? cfg.data) === "api") {
    useBackend({
      kind: "api",
      token: async () => {
        const t = (await fetchAuthSession()).tokens?.idToken;
        if (!t) throw new Error("Not signed in");
        return t.toString();
      },
    });
  }
  render(() => <App signUpsClosed={cfg.signUps === "closed"} />, root);
}
