import type { Repository } from "./repo";
import { seed } from "./seed";
import type { Comment, Issue, Project, Snapshot, Sprint, User } from "./types";

const DB_NAME = "lucidrelay-proto";
const DB_VERSION = 1;
const STORES = ["meta", "projects", "users", "sprints", "issues", "comments"] as const;
type StoreName = (typeof STORES)[number];

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

const done = (tx: IDBTransaction) =>
  new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });

function open(): Promise<IDBDatabase> {
  const r = indexedDB.open(DB_NAME, DB_VERSION);
  r.onupgradeneeded = () => {
    const db = r.result;
    for (const s of STORES) {
      if (db.objectStoreNames.contains(s)) continue;
      const os = db.createObjectStore(s, { keyPath: s === "meta" ? "k" : "id" });
      if (s === "comments") os.createIndex("issueId", "issueId");
    }
  };
  return req(r);
}

const now = () => new Date().toISOString();

/** IndexedDB-backed Repository. Seeds itself on first run. */
export function createIdbRepository(): Repository {
  let dbp: Promise<IDBDatabase> | undefined;
  const db = () => (dbp ??= open());

  async function tx<T>(
    names: StoreName[],
    mode: IDBTransactionMode,
    fn: (s: Record<StoreName, IDBObjectStore>) => Promise<T> | T,
  ): Promise<T> {
    const t = (await db()).transaction(names, mode);
    const stores = Object.fromEntries(names.map((n) => [n, t.objectStore(n)])) as Record<
      StoreName,
      IDBObjectStore
    >;
    const completion = done(t);
    try {
      const result = await fn(stores);
      await completion;
      return result;
    } catch (e) {
      completion.catch(() => {});
      try {
        t.abort();
      } catch {
        /* already finished */
      }
      throw e;
    }
  }

  async function writeSeed() {
    const s = seed();
    await tx([...STORES], "readwrite", (st) => {
      for (const n of STORES) st[n].clear();
      st.meta.put({ k: "me", v: s.me });
      s.projects.forEach((p) => st.projects.put(p));
      s.users.forEach((u) => st.users.put(u));
      s.sprints.forEach((x) => st.sprints.put(x));
      s.issues.forEach((i) => st.issues.put(i));
      s.comments.forEach((c) => st.comments.put(c));
    });
  }

  const getIssue = (id: string) =>
    tx(["issues"], "readonly", (s) => req<Issue | undefined>(s.issues.get(id)));

  return {
    async load(): Promise<Snapshot> {
      const seeded = await tx(["meta"], "readonly", (s) => req(s.meta.get("me")));
      if (!seeded) await writeSeed();
      return tx(["meta", "projects", "users", "sprints", "issues"], "readonly", async (s) => {
        const [me, projects, users, sprints, issues] = await Promise.all([
          req<{ v: string }>(s.meta.get("me")),
          req<Project[]>(s.projects.getAll()),
          req<User[]>(s.users.getAll()),
          req<Sprint[]>(s.sprints.getAll()),
          req<Issue[]>(s.issues.getAll()),
        ]);
        return { me: me.v, projects, users, sprints, issues };
      });
    },

    createIssue(input) {
      return tx(["projects", "issues"], "readwrite", async (s) => {
        const project = await req<Project>(s.projects.get(input.projectId));
        const t = now();
        const issue: Issue = {
          type: "task",
          description: "",
          status: "todo",
          priority: "medium",
          assigneeId: null,
          reporterId: "u1",
          epicId: null,
          sprintId: null,
          points: null,
          labels: [],
          rank: Date.now(),
          ...input,
          id: input.id ?? crypto.randomUUID(),
          key: `${project.key}-${project.nextNumber}`,
          createdAt: t,
          updatedAt: t,
        };
        project.nextNumber++;
        s.projects.put(project);
        s.issues.put(issue);
        return issue;
      });
    },

    updateIssue(id, patch) {
      return tx(["issues"], "readwrite", async (s) => {
        const cur = await req<Issue | undefined>(s.issues.get(id));
        if (!cur) throw new Error(`Issue ${id} not found`);
        const next = { ...cur, ...patch, updatedAt: now() };
        s.issues.put(next);
        return next;
      });
    },

    async deleteIssue(id) {
      await tx(["issues"], "readwrite", (s) => void s.issues.delete(id));
    },

    async restoreIssue(issue) {
      await tx(["issues"], "readwrite", (s) => void s.issues.put(issue));
      return (await getIssue(issue.id))!;
    },

    listComments(issueId) {
      return tx(["comments"], "readonly", async (s) => {
        const all = await req<Comment[]>(s.comments.index("issueId").getAll(issueId));
        return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      });
    },

    addComment(issueId, body) {
      return tx(["meta", "comments"], "readwrite", async (s) => {
        const me = await req<{ v: string }>(s.meta.get("me"));
        const c: Comment = { id: crypto.randomUUID(), issueId, authorId: me.v, body, createdAt: now() };
        s.comments.put(c);
        return c;
      });
    },

    reset: writeSeed,
  };
}
