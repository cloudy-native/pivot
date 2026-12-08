import type { ApiCall } from "./http";

/**
 * Jira import (services/api/src/import.rs). Relay only ever reads from Jira:
 * the server's Jira client can send nothing but GET requests to a fixed list
 * of read endpoints.
 */

export interface JiraConnection {
  site: string;
  email: string;
  account: { accountId?: string; displayName?: string };
  connectedAt: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  type: string | null;
}

export interface Mapping {
  to: string;
  count: number;
}

export interface ImportReport {
  projects: { jiraKey: string; name: string; relayKey: string; relayId: string; existing: boolean; issues: number }[];
  issues: number;
  kinds: Record<string, number>;
  comments: number;
  attachments: number;
  links: number;
  linksCreated: number;
  sprints: number;
  types: Record<string, Mapping>;
  statuses: Record<string, Mapping>;
  priorities: Record<string, Mapping>;
  users: Record<string, { name: string; matched: boolean }>;
  parentsKept: number;
  parentsDropped: number;
  parentsMissing: number;
  warnings: string[];
  warningCount: number;
  pages: number;
}

export type JobStatus = "queued" | "running" | "done" | "failed";

export interface ImportJob {
  id: string;
  site: string;
  projects: string[];
  dryRun: boolean;
  status: JobStatus;
  phase: "setup" | "issues" | "links" | "done";
  report?: Partial<ImportReport>;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface ImportApi {
  status(): Promise<{ connection: JiraConnection | null; jobs: ImportJob[] }>;
  connect(site: string, email: string, token: string): Promise<JiraConnection>;
  /** Forget the stored token (nothing is sent to Jira). */
  disconnect(): Promise<void>;
  projects(): Promise<JiraProject[]>;
  start(projects: string[], dryRun: boolean): Promise<ImportJob>;
  job(id: string): Promise<ImportJob>;
  resume(id: string): Promise<ImportJob>;
}

export function createImportApi(call: ApiCall): ImportApi {
  const base = "/import/jira";
  return {
    status: () => call("GET", base),
    connect: (site, email, token) => call("PUT", `${base}/connection`, { site, email, token }),
    disconnect: () => call("DELETE", `${base}/connection`),
    projects: () => call("GET", `${base}/projects`),
    start: (projects, dryRun) => call("POST", `${base}/jobs`, { projects, dryRun }),
    job: (id) => call("GET", `${base}/jobs/${id}`),
    resume: (id) => call("POST", `${base}/jobs/${id}/resume`),
  };
}
