import type { ApiCall } from "./http";

/**
 * Jira import (services/api/src/import.rs). Pivot only ever reads from Jira:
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
  projects: { jiraKey: string; name: string; pivotKey: string; pivotId: string; existing: boolean; issues: number }[];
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
  /** Start fresh: what is (or, in a preview, would be) deleted first. */
  removed?: { projects: number; tracks: number; tasks: number; comments: number; madeHere: number };
  /** Re-keying: per project, its key and the tasks that (would) take it. */
  rekey?: RekeyProject[];
  warnings: string[];
  warningCount: number;
  pages: number;
}

/**
 * The one project everything went into, if there is one. Epics become projects
 * of their own, so with any epic the Jira project only holds what's left over.
 */
export function soleProject(r: Partial<ImportReport>): { id: string; key: string } | undefined {
  const [p, ...rest] = r.projects ?? [];
  if (!p || rest.length || r.kinds?.epic) return undefined;
  return { id: p.pivotId, key: r.rekey?.find((x) => x.id === p.pivotId)?.key ?? p.pivotKey };
}

export interface RekeyProject {
  id: string;
  name: string;
  key: string;
  /** The key before a rename on demand. */
  was?: string;
  /** The import creates this project. */
  new: boolean;
  tasks: number;
  renamed: number;
  /** Examples: `from` becomes `${key}-${number}`. */
  samples: { from: string; number: number }[];
}

/** rekey: give imported tasks their project's key (old keys stay as aliases). keys: project id -> new project key. */
export interface ImportOptions {
  rekey?: boolean;
  keys?: Record<string, string>;
}

/** update: add new, refresh earlier imports. fresh: delete earlier imports first. */
export type ImportMode = "update" | "fresh";

export type JobStatus = "queued" | "running" | "done" | "failed";

export interface ImportJob {
  id: string;
  site: string;
  projects: string[];
  dryRun: boolean;
  mode: ImportMode;
  options?: ImportOptions;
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
  /** confirm: for a real fresh run, the project keys typed back ("DIN, OPS"). */
  start(
    projects: string[],
    dryRun: boolean,
    mode?: ImportMode,
    confirm?: string,
    options?: ImportOptions,
  ): Promise<ImportJob>;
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
    start: (projects, dryRun, mode = "update", confirm = "", options = {}) =>
      call("POST", `${base}/jobs`, { projects, dryRun, mode, confirm, ...options }),
    job: (id) => call("GET", `${base}/jobs/${id}`),
    resume: (id) => call("POST", `${base}/jobs/${id}/resume`),
  };
}
