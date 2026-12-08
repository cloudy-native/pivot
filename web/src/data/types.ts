import type { PersonaId } from "./personas";

/** Domain types shared by the UI and every Repository implementation. */

export type IssueType = "epic" | "story" | "task" | "bug";
export type Status = "todo" | "in_progress" | "in_review" | "done";
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export type SprintState = "closed" | "active" | "future";

export const STATUSES: Status[] = ["todo", "in_progress", "in_review", "done"];
export const STATUS_LABEL: Record<Status, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  in_review: "In Review",
  done: "Done",
};
export const PRIORITIES: Priority[] = ["highest", "high", "medium", "low", "lowest"];
export const TYPES: IssueType[] = ["story", "task", "bug", "epic"];

export interface User {
  id: string;
  name: string;
  initials: string;
  color: string;
  /** Free text the AI reads when ranking and assigning work. */
  priorities: string;
  workStyle: string;
  persona: PersonaId | null;
}

/** Preferences a member may change on their own profile. */
export type ProfilePatch = Partial<Pick<User, "priorities" | "workStyle" | "persona">>;

export interface Project {
  id: string;
  key: string;
  name: string;
  /** Next issue number to allocate (server-owned). */
  nextNumber: number;
}

export interface Sprint {
  id: string;
  projectId: string;
  name: string;
  goal: string;
  state: SprintState;
  start: string | null;
  end: string | null;
  order: number;
}

export interface Issue {
  id: string;
  projectId: string;
  key: string;
  type: IssueType;
  summary: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  reporterId: string;
  /** Epic for a story, story for a task or bug (see hierarchy.ts). */
  parentId: string | null;
  sprintId: string | null;
  points: number | null;
  labels: string[];
  /** Ordering within its sprint or the backlog. Lower is higher. */
  rank: number;
  createdAt: string;
  updatedAt: string;
  /** Where an imported issue came from (read-only reference). */
  external?: { source: "jira"; key: string; url: string; attachments: number };
}

export interface Comment {
  id: string;
  issueId: string;
  authorId: string;
  body: string;
  createdAt: string;
}

/** Fields a client may change on an issue. */
export type IssuePatch = Partial<
  Pick<
    Issue,
    | "type"
    | "summary"
    | "description"
    | "status"
    | "priority"
    | "assigneeId"
    | "parentId"
    | "sprintId"
    | "points"
    | "labels"
    | "rank"
  >
>;

export type NewIssue = IssuePatch & Pick<Issue, "summary"> & { id?: string; projectId: string };

export interface Snapshot {
  me: string;
  projects: Project[];
  users: User[];
  sprints: Sprint[];
  issues: Issue[];
}
