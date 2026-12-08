import type { Repository } from "./repo";
import type { Comment, Issue, Snapshot, User } from "./types";

export interface HttpOptions {
  /** Base URL; "" means same origin (CloudFront proxies /api/*). */
  base?: string;
  /** Cognito ID token for the Authorization header. */
  token: () => Promise<string>;
  /** Called with true while Aurora resumes from auto-pause, false after. */
  onWaking?: (waking: boolean) => void;
}

const RESUME_BUDGET_MS = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type ApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** Authenticated JSON calls to `/api<path>`, waiting out an Aurora resume. */
export function createApiCaller(opts: HttpOptions): ApiCall {
  const base = opts.base ?? "";

  return async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const started = Date.now();
    let waking = false;
    try {
      for (;;) {
        const res = await fetch(`${base}/api${path}`, {
          method,
          headers: {
            authorization: `Bearer ${await opts.token()}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (res.status === 503 && Date.now() - started < RESUME_BUDGET_MS) {
          // Aurora is resuming (~15 s): say so and retry.
          if (!waking) opts.onWaking?.((waking = true));
          await sleep(Number(res.headers.get("retry-after") ?? 3) * 1000);
          continue;
        }
        if (res.status === 204) return undefined as T;
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.message ?? json.error ?? `HTTP ${res.status}`);
        return json as T;
      }
    } finally {
      if (waking) opts.onWaking?.(false);
    }
  };
}

/** Repository over the Relay REST API (services/api). */
export function createHttpRepository(opts: HttpOptions): Repository {
  const call = createApiCaller(opts);
  return {
    load: () => call<Snapshot>("GET", "/snapshot"),
    createIssue: (input) => call<Issue>("POST", "/issues", input),
    updateIssue: (id, patch) => call<Issue>("PATCH", `/issues/${id}`, patch),
    deleteIssue: (id) => call<void>("DELETE", `/issues/${id}`),
    restoreIssue: (issue) => call<Issue>("PUT", `/issues/${issue.id}`, issue),
    listComments: (issueId) => call<Comment[]>("GET", `/issues/${issueId}/comments`),
    addComment: (issueId, body) => call<Comment>("POST", `/issues/${issueId}/comments`, { body }),
    updateProfile: (patch) => call<User>("PATCH", "/me", patch),
    reset: () => call<void>("POST", "/admin/reset"),
  };
}
