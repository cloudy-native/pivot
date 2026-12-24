import { Duration } from "aws-cdk-lib";
import { RetentionDays } from "aws-cdk-lib/aws-logs";

type Env = Record<string, string | undefined>;

/** Fixed when the cluster is created: a different value makes CloudFormation replace it with an empty one. */
export interface DbNames {
  name: string;
  admin: string;
}

/** The names a live stack's database has, which scripts/app.sh looks up, or those of a new one. */
export function dbNames(env: Env = process.env): DbNames {
  return { name: env.PIVOT_DB_NAME || "pivot", admin: env.PIVOT_DB_ADMIN || "pivot_admin" };
}

interface DbCapacity {
  maxAcu: number;
  autoPause: Duration;
}

/**
 * Aurora Serverless v2 sizes. All pause compute at 0 ACU when idle (~15 s resume); they differ in how far they
 * scale up and how long they wait before pausing. Changing size updates the cluster in place.
 * nano is the least Aurora accepts: a maximum of 1 ACU and 5 minutes to pause.
 */
const DB_SIZES = {
  nano: { maxAcu: 1, autoPause: Duration.minutes(5) },
  small: { maxAcu: 2, autoPause: Duration.minutes(15) },
  large: { maxAcu: 4, autoPause: Duration.minutes(30) },
} satisfies Record<string, DbCapacity>;

export type DbSize = keyof typeof DB_SIZES;

/**
 * Who the stack is for. `own`: your own stack, no quotas. `free`: a hosted trial that strangers sign up to, with
 * quotas per workspace (services/db/migrations/0020_limits.sql), a per-token limit on agent calls, no Jira import or
 * GitHub, a cap on how many Lambdas run at once, and exports kept 35 days.
 */
export type Plan = "own" | "free";

/** Whether strangers can make an account themselves. `closed`: only people the owner invites (`bun run ops invite`). */
export type SignUps = "closed" | "open";

/** One configuration for every deployment: a copy to try things on is the same app under another stack name. */
export interface AppConfig {
  /** The stack's name in lower case: prefixes the names AWS wants unique per region or account. */
  name: string;
  logRetention: RetentionDays;
  plan: Plan;
  signUps: SignUps;
  /** At most this many API Lambdas at once (each makes Data API calls); unset: the account's pool. */
  apiConcurrency?: number;
  /** HTTP API default-route throttle: caps runaway cost and abuse. */
  apiThrottle: { rateLimit: number; burstLimit: number };
  apiMemoryMb: number;
  apiTimeout: Duration;
  /** backupDays: automated snapshots and point-in-time restore (35 is the max). */
  db: DbCapacity & DbNames & { backupDays: number };
  /** Nightly JSON exports: days kept, and days a replaced or deleted version is kept. */
  exports: { keepDays: number; noncurrentDays: number };
}

/** The stack to deploy: PIVOT_STACK, or "Pivot". Another name is a separate copy with its own data. */
export function stackName(env: Env = process.env): string {
  const name = env.PIVOT_STACK?.trim() || "Pivot";
  if (!/^Pivot(-[A-Za-z0-9]+)*$/.test(name) || name.length > 30) {
    throw new Error(`PIVOT_STACK must be Pivot or start with "Pivot-", such as Pivot-test, not "${name}"`);
  }
  return name;
}

/**
 * The app's own address, from PIVOT_DOMAIN (kept in infra/.env). Unset, empty
 * or "none": the app answers on its CloudFront address.
 */
export function appDomain(env: Env = process.env): string | undefined {
  const domain = env.PIVOT_DOMAIN?.trim().toLowerCase();
  if (!domain || domain === "none") return undefined;
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) {
    throw new Error(`PIVOT_DOMAIN must be a bare domain such as pivot.example.com, not "${domain}"`);
  }
  return domain;
}

/** The database's size: PIVOT_DB_SIZE, or "large". */
export function dbSize(env: Env = process.env): DbSize {
  const size = env.PIVOT_DB_SIZE?.trim().toLowerCase() || "large";
  if (!Object.hasOwn(DB_SIZES, size)) {
    throw new Error(`PIVOT_DB_SIZE must be ${Object.keys(DB_SIZES).join(", ")}, not "${size}"`);
  }
  return size as DbSize;
}

/** The stack's plan: PIVOT_PLAN, or "own". */
export function plan(env: Env = process.env): Plan {
  const p = env.PIVOT_PLAN?.trim().toLowerCase() || "own";
  if (p !== "own" && p !== "free") throw new Error(`PIVOT_PLAN must be own or free, not "${p}"`);
  return p;
}

/** Who can make an account: PIVOT_SIGNUPS, or "closed", whatever the plan. */
export function signUps(env: Env = process.env): SignUps {
  const s = env.PIVOT_SIGNUPS?.trim().toLowerCase() || "closed";
  if (s !== "closed" && s !== "open") throw new Error(`PIVOT_SIGNUPS must be closed or open, not "${s}"`);
  return s;
}

export function appConfig(
  stack: string,
  size: DbSize = "large",
  names = dbNames(),
  p: Plan = "own",
  s: SignUps = "closed",
): AppConfig {
  const free = p === "free";
  return {
    name: stack.toLowerCase(),
    plan: p,
    signUps: s,
    apiConcurrency: free ? 20 : undefined,
    logRetention: RetentionDays.THREE_MONTHS,
    apiThrottle: { rateLimit: 100, burstLimit: 200 },
    apiMemoryMb: 512,
    // Long enough to wait out a database resume for agents (mcp.rs); API Gateway gives up at 30.
    apiTimeout: Duration.seconds(29),
    db: { ...DB_SIZES[size], ...names, backupDays: 35 },
    // A hosted stack keeps other people's data no longer than Aurora's own backups do.
    exports: { keepDays: free ? 35 : 365, noncurrentDays: free ? 7 : 30 },
  };
}
