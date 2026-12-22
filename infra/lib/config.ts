import { Duration } from "aws-cdk-lib";
import { RetentionDays } from "aws-cdk-lib/aws-logs";

export type Stage = "dev" | "prod";

export interface StageConfig {
  stage: Stage;
  /**
   * Site buckets, logs, Cognito and secrets survive stack deletion in prod
   * only. Pivot data itself (Aurora, backup bucket) is protected in every
   * stage: see Database and Backups.
   */
  retainData: boolean;
  logRetention: RetentionDays;
  /** HTTP API default-route throttle: caps runaway cost and abuse. */
  apiThrottle: { rateLimit: number; burstLimit: number };
  apiMemoryMb: number;
  apiTimeout: Duration;
  /**
   * Aurora Serverless v2: 0 ACU min pauses compute when idle (~15 s resume).
   * backupDays: automated snapshots and point-in-time restore (35 is the max).
   */
  db: { maxAcu: number; autoPause: Duration; backupDays: number };
  /** Nightly JSON exports: days kept, and days a replaced or deleted version is kept. */
  exports: { keepDays: number; noncurrentDays: number };
  /** Wipe-and-reseed endpoints exist only where this is true. */
  allowDemoReset: boolean;
}

/**
 * The stage's own address, from PIVOT_DOMAIN_DEV or PIVOT_DOMAIN_PROD (kept in
 * infra/.env). Unset, empty or "none": the app answers on its CloudFront address.
 */
export function stageDomain(stage: Stage, env: Record<string, string | undefined> = process.env): string | undefined {
  const name = `PIVOT_DOMAIN_${stage.toUpperCase()}`;
  const domain = env[name]?.trim().toLowerCase();
  if (!domain || domain === "none") return undefined;
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) {
    throw new Error(`${name} must be a bare domain such as pivot.example.com, not "${domain}"`);
  }
  return domain;
}

export const STAGES: Record<Stage, StageConfig> = {
  dev: {
    stage: "dev",
    retainData: false,
    logRetention: RetentionDays.ONE_WEEK,
    apiThrottle: { rateLimit: 20, burstLimit: 40 },
    apiMemoryMb: 256,
    apiTimeout: Duration.seconds(10),
    db: { maxAcu: 2, autoPause: Duration.minutes(5), backupDays: 35 },
    exports: { keepDays: 90, noncurrentDays: 30 },
    allowDemoReset: true,
  },
  prod: {
    stage: "prod",
    retainData: true,
    logRetention: RetentionDays.THREE_MONTHS,
    apiThrottle: { rateLimit: 100, burstLimit: 200 },
    apiMemoryMb: 512,
    apiTimeout: Duration.seconds(10),
    db: { maxAcu: 4, autoPause: Duration.minutes(30), backupDays: 35 },
    exports: { keepDays: 365, noncurrentDays: 30 },
    allowDemoReset: false,
  },
};
