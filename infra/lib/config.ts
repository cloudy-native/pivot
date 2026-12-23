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

/** One configuration for every deployment: a copy to try things on is the same app under another stack name. */
export interface AppConfig {
  /** The stack's name in lower case: prefixes the names AWS wants unique per region or account. */
  name: string;
  logRetention: RetentionDays;
  /** HTTP API default-route throttle: caps runaway cost and abuse. */
  apiThrottle: { rateLimit: number; burstLimit: number };
  apiMemoryMb: number;
  apiTimeout: Duration;
  /**
   * Aurora Serverless v2: 0 ACU min pauses compute when idle (~15 s resume).
   * backupDays: automated snapshots and point-in-time restore (35 is the max).
   */
  db: { maxAcu: number; autoPause: Duration; backupDays: number } & DbNames;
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

export function appConfig(stack: string, env: Env = process.env): AppConfig {
  return {
    name: stack.toLowerCase(),
    logRetention: RetentionDays.THREE_MONTHS,
    apiThrottle: { rateLimit: 100, burstLimit: 200 },
    apiMemoryMb: 512,
    // Long enough to wait out a database resume for agents (mcp.rs); API Gateway gives up at 30.
    apiTimeout: Duration.seconds(29),
    db: { maxAcu: 4, autoPause: Duration.minutes(30), backupDays: 35, ...dbNames(env) },
    exports: { keepDays: 365, noncurrentDays: 30 },
  };
}
