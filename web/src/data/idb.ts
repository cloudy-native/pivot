import type { Repository } from "./repo";
import { answerNote, applyIssue, applyStage, PROJECT_COLORS, projectKey, projectShort, refKind, SHORT_RE, todayIn, withBadges } from "./rules";
import { seed } from "./seed";
import type { Artifact, Block, Comment, DayPlan, ExportPart, Issue, IssueDetail, Milestone, Place, PlanItem, Project, Ref, Session, Track, User } from "./types";

/**
 * IndexedDB-backed Repository: the offline demo. Seeds itself on first run
 * and applies the same rules as the server (see rules.ts).
 */

const DB_NAME = "pivot-demo";
const DB_VERSION = 1;
const STORES = [
  "meta",
  "projects",
  "users",
  "tracks",
  "milestones",
  "places",
  "artifacts",
  "issues",
  "comments",
  "refs",
  "links",
  "sessions",
  "dayplan",
] as const;
type StoreName = (typeof STORES)[number];
type Stores = Record<StoreName, IDBObjectStore>;

interface PlanRow {
  day: string;
  issueId: string;
  slot: "must" | "stretch";
  carried: number;
  ord: number;
}

const KEYS: Partial<Record<StoreName, string | string[]>> = {
  meta: "k",
  links: ["from", "to"],
  dayplan: ["day", "issueId"],
};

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
    for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: KEYS[s] ?? "id" });
  };
  return req(r);
}

const now = () => new Date().toISOString();
const all = <T>(s: IDBObjectStore) => req<T[]>(s.getAll());
const get = <T>(s: IDBObjectStore, k: IDBValidKey) => req<T | undefined>(s.get(k));
const fail = (msg: string): never => {
  throw new Error(msg);
};
const DAY = 86_400_000;

export function createIdbRepository(): Repository {
  let dbp: Promise<IDBDatabase> | undefined;
  const db = () => (dbp ??= open());

  async function tx<T>(names: readonly StoreName[], mode: IDBTransactionMode, fn: (s: Stores) => Promise<T> | T): Promise<T> {
    const t = (await db()).transaction(names, mode);
    const stores = Object.fromEntries(names.map((n) => [n, t.objectStore(n)])) as Stores;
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
    const t0 = new Date();
    t0.setHours(12, 0, 0, 0);
    await tx(STORES, "readwrite", (st) => {
      for (const n of STORES) st[n].clear();
      st.meta.put({ k: "me", v: s.me });
      for (const n of ["projects", "users", "tracks", "milestones", "places", "artifacts", "issues", "comments", "sessions"] as const)
        for (const x of s[n]) st[n].put(x);
      for (const p of s.dayPlan) {
        const { day, ...rest } = p;
        st.dayplan.put({ ...rest, day: new Date(t0.getTime() + day * DAY).toISOString().slice(0, 10) });
      }
    });
  }

  const me = (s: Stores) => get<{ v: string }>(s.meta, "me").then((m) => m!.v);
  const today = async (s: Stores) => {
    const u = await get<User>(s.users, await me(s));
    return todayIn(u?.timeZone ?? "UTC");
  };
  /** Any write in a project wakes its pulse. */
  const touch = async (s: Stores, projectId: string) => {
    const p = await get<Project>(s.projects, projectId);
    if (p) s.projects.put({ ...p, activeAt: now() });
  };

  async function readPlan(s: Stores): Promise<DayPlan> {
    const day = await today(s);
    const rows = await all<PlanRow>(s.dayplan);
    let mine = rows.filter((r) => r.day === day);
    if (!mine.length) {
      // Carry over the last planned day's unfinished items.
      const last = rows.map((r) => r.day).filter((d) => d < day).sort().at(-1);
      for (const r of rows.filter((x) => x.day === last)) {
        const i = await get<Issue>(s.issues, r.issueId);
        if (i && i.status !== "done" && i.status !== "dropped") {
          const row = { ...r, day, carried: r.carried + 1 };
          s.dayplan.put(row);
          mine.push(row);
        }
      }
    }
    mine = mine.sort((a, b) => (a.slot === b.slot ? a.ord - b.ord : a.slot === "must" ? -1 : 1));
    const items: PlanItem[] = [];
    for (const r of mine) {
      const i = await get<Issue>(s.issues, r.issueId);
      if (i) items.push({ issueId: i.id, slot: r.slot, carried: r.carried, key: i.key, summary: i.summary, status: i.status, projectId: i.projectId });
    }
    return { day, items };
  }

  /** Create-or-update a row in a project-owned store. */
  function put<T extends { id: string; projectId: string }>(name: StoreName, defaults: (input: Partial<T>) => T) {
    return {
      create: (input: Partial<T>) =>
        tx([name, "projects"], "readwrite", async (s) => {
          const row = defaults(input);
          s[name].put(row);
          await touch(s, row.projectId);
          return row;
        }),
      update: (id: string, patch: Partial<T>) =>
        tx([name, "projects"], "readwrite", async (s) => {
          const cur = (await get<T>(s[name], id)) ?? fail(`Not found: ${id}`);
          const row = { ...cur, ...patch };
          s[name].put(row);
          await touch(s, row.projectId);
          return row;
        }),
      remove: (id: string) => tx([name], "readwrite", (s) => void s[name].delete(id)),
    };
  }

  const tracks = put<Track>("tracks", (t) => ({
    id: crypto.randomUUID(),
    description: "",
    state: "active",
    supersededBy: null,
    order: Date.now(),
    ...t,
  }) as Track);
  const milestones = put<Milestone>("milestones", (m) => ({
    id: crypto.randomUUID(),
    description: "",
    due: null,
    state: "open",
    closedAt: null,
    ...m,
  }) as Milestone);
  const places = put<Place>("places", (p) => ({
    id: crypto.randomUUID(),
    description: "",
    paths: {},
    ...p,
  }) as Place);
  const artifacts = put<Artifact>("artifacts", (a) => ({
    id: crypto.randomUUID(),
    issueId: null,
    sessionId: null,
    placeId: null,
    milestoneId: null,
    kind: "other",
    description: "",
    status: "draft",
    expiresAt: null,
    createdAt: now(),
    ...a,
  }) as Artifact);

  async function detail(s: Stores, id: string): Promise<IssueDetail> {
    const issue = (await get<Issue>(s.issues, id)) ?? fail(`Issue ${id} not found`);
    const links = await all<Block>(s.links);
    const brief = async (x: string) => {
      const o = await get<Issue>(s.issues, x);
      return o ? [{ id: o.id, key: o.key, summary: o.summary, status: o.status }] : [];
    };
    const comments = (await all<Comment>(s.comments)).filter((c) => c.issueId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      ...issue,
      comments,
      refs: (await all<Ref>(s.refs)).filter((r) => r.issueId === id),
      artifacts: (await all<Artifact>(s.artifacts)).filter((a) => a.issueId === id),
      blocks: (await Promise.all(links.filter((l) => l.from === id).map((l) => brief(l.to)))).flat(),
      blockedBy: (await Promise.all(links.filter((l) => l.to === id).map((l) => brief(l.from)))).flat(),
    };
  }

  return {
    async load() {
      if (!(await tx(["meta"], "readonly", (s) => get(s.meta, "me")))) await writeSeed();
      return tx(STORES, "readonly", async (s) => ({
        me: await me(s),
        projects: withBadges(await all<Project>(s.projects)).sort((a, b) => a.key.localeCompare(b.key)),
        users: await all<User>(s.users),
        tracks: (await all<Track>(s.tracks)).sort((a, b) => a.order - b.order),
        milestones: await all<Milestone>(s.milestones),
        places: await all<Place>(s.places),
        artifacts: (await all<Artifact>(s.artifacts)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        issues: (await all<Issue>(s.issues)).sort((a, b) => a.rank - b.rank),
        blocks: await all<Block>(s.links),
      }));
    },

    createProject(input) {
      return tx(["projects"], "readwrite", async (s) => {
        const taken = (await all<Project>(s.projects)).map((p) => p.key);
        const existing = withBadges(await all<Project>(s.projects));
        const key = (input.key ?? projectKey(input.name, taken)).toUpperCase();
        if (taken.includes(key)) fail(`Key ${key} is taken`);
        const shorts = existing.map((p) => p.short);
        const short = (input.short ?? projectShort(input.name, key, shorts)).toUpperCase();
        if (!SHORT_RE.test(short)) fail("A badge is a letter, then a letter or digit");
        if (shorts.includes(short)) fail(`Badge ${short} is taken by ${existing.find((p) => p.short === short)?.name}`);
        const t = now();
        const p: Project = {
          id: input.id ?? crypto.randomUUID(),
          key,
          short,
          color: input.color ?? PROJECT_COLORS[existing.length % PROJECT_COLORS.length],
          name: input.name,
          nextNumber: 1,
          stage: input.stage ?? "spark",
          stageNote: input.stageNote ?? "",
          stageAt: t,
          wakeOn: null,
          idleDays: input.idleDays ?? 14,
          brief: input.brief ?? "",
          rules: input.rules ?? "",
          createdAt: t,
          activeAt: t,
          checkWarnings: true,
          notify: true,
          demo: false,
        };
        s.projects.put(p);
        return p;
      });
    },

    updateProject(id, patch) {
      return tx(["projects"], "readwrite", async (s) => {
        const everyone = withBadges(await all<Project>(s.projects));
        const cur = everyone.find((p) => p.id === id) ?? fail(`Project ${id} not found`);
        if (patch.short !== undefined) {
          patch = { ...patch, short: patch.short.toUpperCase() };
          if (!SHORT_RE.test(patch.short!)) fail("A badge is a letter, then a letter or digit");
          const clash = everyone.find((p) => p.id !== id && p.short === patch.short);
          if (clash) fail(`Badge ${patch.short} is taken by ${clash.name}`);
        }
        if (patch.color !== undefined && !/^#[0-9a-f]{6}$/i.test(patch.color)) fail("Colour must be #rrggbb");
        const r = applyStage(cur, patch);
        if ("error" in r) return fail(r.error);
        s.projects.put(r.next);
        return r.next;
      });
    },

    deleteProject(id) {
      return tx(STORES, "readwrite", async (s) => {
        for (const n of ["tracks", "milestones", "places", "artifacts", "issues"] as const)
          for (const x of await all<{ id: string; projectId: string }>(s[n])) if (x.projectId === id) s[n].delete(x.id);
        s.projects.delete(id);
      });
    },

    mergeProject(src, dst) {
      return tx(STORES, "readwrite", async (s) => {
        const from = (await get<Project>(s.projects, src)) ?? fail("Project not found");
        const into = (await get<Project>(s.projects, dst)) ?? fail("Project not found");
        for (const n of ["tracks", "milestones", "places", "artifacts", "issues", "sessions"] as const)
          for (const x of await all<{ id: string; projectId: string | null }>(s[n]))
            if (x.projectId === src) s[n].put({ ...x, projectId: dst });
        const join = (a: string, b: string) => [a, b].filter((x) => x.trim()).join("\n\n");
        const next = { ...into, brief: join(into.brief, from.brief), rules: join(into.rules, from.rules), activeAt: now(), demo: into.demo && from.demo };
        s.projects.put(next);
        s.projects.delete(src);
        return next;
      });
    },

    sessions(projectId) {
      return tx(["sessions"], "readonly", async (s) =>
        (await all<Session>(s.sessions)).filter((x) => x.projectId === projectId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
      );
    },

    createTrack: (t) => tracks.create(t),
    updateTrack: (id, p) => tracks.update(id, p),
    createMilestone: (m) => milestones.create(m),
    updateMilestone: (id, p) =>
      milestones.update(id, { ...p, ...(p.state && { closedAt: p.state === "open" ? null : new Date().toISOString() }) }),
    createPlace: (p) => places.create(p),
    updatePlace: (id, p) => places.update(id, p),
    deletePlace: (id) => places.remove(id),
    createArtifact: (a) => artifacts.create(a),
    updateArtifact: (id, p) => artifacts.update(id, p),
    deleteArtifact: (id) => artifacts.remove(id),

    createIssue(input) {
      return tx(["meta", "projects", "issues"], "readwrite", async (s) => {
        const project = (await get<Project>(s.projects, input.projectId)) ?? fail("Project not found");
        const t = now();
        const base: Issue = {
          type: "task",
          description: "",
          status: "ready",
          priority: "medium",
          assigneeId: null,
          reporterId: await me(s),
          trackId: null,
          milestoneId: null,
          needsWhere: null,
          needsStep: "",
          needsChoices: [],
          answered: null,
          doneWhen: [],
          resolution: "",
          supersededBy: null,
          labels: [],
          rank: Date.now(),
          ...input,
          id: input.id ?? crypto.randomUUID(),
          key: `${project.key}-${project.nextNumber}`,
          createdAt: t,
          updatedAt: t,
        };
        const r = applyIssue(null, base);
        if ("error" in r) return fail(r.error);
        s.projects.put({ ...project, nextNumber: project.nextNumber + 1, activeAt: t });
        const issue = r.next as Issue;
        s.issues.put(issue);
        return issue;
      });
    },

    updateIssue(id, patch) {
      return tx(["meta", "comments", "issues", "projects"], "readwrite", async (s) => {
        const cur = (await get<Issue>(s.issues, id)) ?? fail(`Issue ${id} not found`);
        const r = applyIssue(cur, patch);
        if ("error" in r) return fail(r.error);
        const next = { ...(r.next as Issue), updatedAt: now() };
        s.issues.put(next);
        if (patch.answered) {
          // As on the server: answering again after an undo adds nothing.
          const body = answerNote(patch.answered);
          if (!(await all<Comment>(s.comments)).some((c) => c.issueId === id && c.body === body))
            s.comments.put({ id: crypto.randomUUID(), issueId: id, authorId: await me(s), body, kind: "note", sessionId: null, createdAt: now() } satisfies Comment);
        }
        await touch(s, next.projectId);
        return next;
      });
    },

    deleteIssue(id) {
      return tx(["meta", "issues", "links", "dayplan"], "readwrite", async (s) => {
        const links = (await all<Block>(s.links)).filter((l) => l.from === id || l.to === id);
        const days = (await all<PlanRow>(s.dayplan)).filter((r) => r.issueId === id);
        for (const l of links) s.links.delete([l.from, l.to]);
        for (const r of days) s.dayplan.delete([r.day, r.issueId]);
        s.issues.delete(id);
        // Notes, refs and artifacts keep their rows; these go to the trash for undo.
        s.meta.put({ k: `trash:${id}`, links, days });
      });
    },

    async restoreIssue(issue) {
      await tx(["meta", "issues", "links", "dayplan"], "readwrite", async (s) => {
        const kept = await get<{ links: Block[]; days: PlanRow[] }>(s.meta, `trash:${issue.id}`);
        s.issues.put(issue);
        for (const l of kept?.links ?? []) s.links.put(l);
        for (const r of kept?.days ?? []) s.dayplan.put(r);
        s.meta.delete(`trash:${issue.id}`);
      });
      return issue;
    },

    issueDetail: (id) => tx(STORES, "readonly", (s) => detail(s, id)),

    addComment(issueId, body) {
      return tx(["meta", "comments", "issues", "projects"], "readwrite", async (s) => {
        const c: Comment = { id: crypto.randomUUID(), issueId, authorId: await me(s), body, kind: "note", sessionId: null, createdAt: now() };
        s.comments.put(c);
        const i = await get<Issue>(s.issues, issueId);
        if (i) {
          s.issues.put({ ...i, updatedAt: c.createdAt });
          await touch(s, i.projectId);
        }
        return c;
      });
    },

    addRef(issueId, ref) {
      return tx(["refs"], "readwrite", async (s) => {
        const dup = (await all<Ref>(s.refs)).find((r) => r.issueId === issueId && r.url === ref.url);
        if (dup) return dup;
        const r: Ref = { id: crypto.randomUUID(), issueId, kind: ref.kind ?? refKind(ref.url), url: ref.url, title: ref.title ?? "", sessionId: ref.sessionId ?? null, createdAt: now() };
        s.refs.put(r);
        return r;
      });
    },

    addBuild: () => Promise.reject(new Error("Builds need the online version of Stephen")),
    removeBuild: () => Promise.reject(new Error("Builds need the online version of Stephen")),
    removeRef: (_issueId, refId) => tx(["refs"], "readwrite", (s) => void s.refs.delete(refId)),

    setBlock(from, to, on) {
      if (from === to) return Promise.reject(new Error("A task can't block itself"));
      return tx(["links"], "readwrite", (s) => void (on ? s.links.put({ from, to }) : s.links.delete([from, to])));
    },

    today: () => tx(["meta", "users", "dayplan", "issues"], "readwrite", readPlan),

    setToday(items) {
      return tx(["meta", "users", "dayplan", "issues"], "readwrite", async (s) => {
        const day = await today(s);
        const rows = (await all<PlanRow>(s.dayplan)).filter((r) => r.day === day);
        const carried = Object.fromEntries(rows.map((r) => [r.issueId, r.carried]));
        for (const r of rows) s.dayplan.delete([r.day, r.issueId]);
        items.forEach((it, ord) => s.dayplan.put({ day, issueId: it.issueId, slot: it.slot, carried: carried[it.issueId] ?? 0, ord }));
        return readPlan(s);
      });
    },

    updateProfile(patch) {
      return tx(["meta", "users"], "readwrite", async (s) => {
        const cur = (await get<User>(s.users, await me(s)))!;
        const next = { ...cur, ...patch };
        s.users.put(next);
        return next;
      });
    },

    tokens: null,
    push: null,
    github: null,
    history: null,

    exportPart: (part, project) =>
      tx(STORES, "readonly", async (s) => {
        const issues = await all<Issue>(s.issues);
        const mine = new Set(issues.filter((i) => !project || i.projectId === project).map((i) => i.id));
        const owned = async (n: StoreName) => (await all<{ projectId: string | null }>(s[n])).filter((x) => !project || x.projectId === project);
        const onTask = async (n: StoreName) => (await all<{ issueId: string }>(s[n])).filter((x) => mine.has(x.issueId));
        const read: Record<ExportPart, () => Promise<unknown[]>> = {
          projects: async () => (await all<Project>(s.projects)).filter((p) => !project || p.id === project),
          tracks: () => owned("tracks"),
          milestones: () => owned("milestones"),
          tasks: async () => {
            const links = await all<Block>(s.links);
            const key = new Map(issues.map((i) => [i.id, i.key]));
            return issues
              .filter((i) => mine.has(i.id))
              .map((i) => ({ ...i, blockedBy: links.filter((l) => l.to === i.id && key.has(l.from)).map((l) => key.get(l.from)!).sort() }));
          },
          notes: () => onTask("comments"),
          links: () => onTask("refs"),
          places: () => owned("places"),
          artifacts: () => owned("artifacts"),
          sessions: () => owned("sessions"),
          history: async () => [],
        };
        return { items: await read[part](), next: null };
      }),

    async addDemo() {
      const any = await tx(["projects"], "readonly", (s) => all<Project>(s.projects));
      if (any.length) fail("Demo projects can only be added while there are no projects");
      const users = await tx(["users"], "readonly", (s) => all<User>(s.users));
      await writeSeed();
      // Keep what the person said about themselves.
      await tx(["users"], "readwrite", (s) => users.forEach((u) => s.users.put(u)));
    },
    removeDemo() {
      return tx(STORES, "readwrite", async (s) => {
        const demo = new Set((await all<Project>(s.projects)).filter((p) => p.demo).map((p) => p.id));
        const gone = new Set((await all<Issue>(s.issues)).filter((i) => demo.has(i.projectId)).map((i) => i.id));
        for (const n of ["tracks", "milestones", "places", "artifacts", "issues", "sessions"] as const)
          for (const x of await all<{ id: string; projectId: string | null }>(s[n])) if (x.projectId && demo.has(x.projectId)) s[n].delete(x.id);
        for (const c of await all<Comment>(s.comments)) if (gone.has(c.issueId)) s.comments.delete(c.id);
        for (const r of await all<PlanRow>(s.dayplan)) if (gone.has(r.issueId)) s.dayplan.delete([r.day, r.issueId]);
        for (const id of demo) s.projects.delete(id);
      });
    },
    reset: writeSeed,
  };
}
