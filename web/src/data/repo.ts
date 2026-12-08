import type { Comment, Issue, IssuePatch, NewIssue, ProfilePatch, Snapshot, User } from "./types";

/**
 * The only data boundary the UI knows about. The prototype backs it with
 * IndexedDB; the real REST client implements the same interface later.
 */
export interface Repository {
  /** Everything needed to render a project's backlog and board. */
  load(): Promise<Snapshot>;
  createIssue(input: NewIssue): Promise<Issue>;
  updateIssue(id: string, patch: IssuePatch): Promise<Issue>;
  deleteIssue(id: string): Promise<void>;
  /** Re-insert a deleted issue exactly as it was (undo). */
  restoreIssue(issue: Issue): Promise<Issue>;
  listComments(issueId: string): Promise<Comment[]>;
  addComment(issueId: string, body: string): Promise<Comment>;
  /** Change the signed-in member's own preferences. */
  updateProfile(patch: ProfilePatch): Promise<User>;
  /** Drop all local data and reseed (prototype only). */
  reset(): Promise<void>;
}

/** Wrap a repository with artificial latency, to judge optimistic UI. */
export function withLatency(repo: Repository, ms: number): Repository {
  if (!ms) return repo;
  const wait = <T>(p: () => Promise<T>) =>
    new Promise<T>((res, rej) => setTimeout(() => p().then(res, rej), ms));
  return {
    load: () => repo.load(),
    createIssue: (i) => wait(() => repo.createIssue(i)),
    updateIssue: (id, p) => wait(() => repo.updateIssue(id, p)),
    deleteIssue: (id) => wait(() => repo.deleteIssue(id)),
    restoreIssue: (i) => wait(() => repo.restoreIssue(i)),
    listComments: (id) => wait(() => repo.listComments(id)),
    addComment: (id, b) => wait(() => repo.addComment(id, b)),
    updateProfile: (p) => wait(() => repo.updateProfile(p)),
    reset: () => repo.reset(),
  };
}
