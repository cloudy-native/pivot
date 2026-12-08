import { Amplify } from "aws-amplify";
import { render } from "@solidjs/web";
import { App } from "./App";

interface RuntimeConfig {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
}

/** Deployed: /config.json from CDK. Local dev: VITE_* env vars. */
async function loadConfig(): Promise<RuntimeConfig> {
  const env = import.meta.env;
  if (env.DEV && env.VITE_USER_POOL_ID) {
    return {
      region: env.VITE_REGION ?? "us-east-1",
      userPoolId: env.VITE_USER_POOL_ID,
      userPoolClientId: env.VITE_USER_POOL_CLIENT_ID,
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
  render(() => <App />, root);
}
