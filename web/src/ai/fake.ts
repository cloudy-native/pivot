import type { Issue, IssuePatch, IssueType, Priority, Sprint, User } from "../data/types";
import { STATUS_LABEL } from "../data/types";
import { countTokens, type Usage } from "./models";

/**
 * Canned "model" for the prototype. Deterministic heuristics stand in for
 * Bedrock calls, but inputs and outputs have the shapes the real gateway
 * will return, so the UI around them is the real UI.
 */

export interface Ctx {
  me: string;
  users: Record<string, User>;
  sprints: Record<string, Sprint>;
  issues: Record<string, Issue>;
}

const SYSTEM_TOKENS = 420;
/** Project context (issue index) is prompt-cached between calls. */
const contextTokens = (c: Ctx) => 600 + Object.keys(c.issues).length * 38;

/** Every member's preferences go in the prompt (small, so not cached). */
const prefsTokens = (c: Ctx) =>
  Object.values(c.users).reduce((n, u) => n + countTokens(`${u.priorities ?? ""} ${u.workStyle ?? ""} ${u.persona ?? ""}`), 0);

export function estimate(mode: "ask" | "intake", text: string, c: Ctx): Usage {
  const inTok = SYSTEM_TOKENS + countTokens(text) + prefsTokens(c);
  const lines = splitItems(text).length || 1;
  return {
    input: inTok,
    cached: contextTokens(c),
    output: mode === "intake" ? 60 + lines * 95 : 260,
  };
}

/** Actual usage wobbles around the estimate, deterministically per input. */
export function actual(est: Usage, seed: string): Usage {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) | 0;
  const f = 0.85 + ((h >>> 0) % 30) / 100;
  return { input: est.input, cached: est.cached, output: Math.round(est.output * f) };
}

// ---------- Intake: text → proposed tickets ----------

export interface Proposal {
  tmp: string;
  include: boolean;
  type: IssueType;
  summary: string;
  priority: Priority;
  /** Epic the line is about (from keywords); parentId is derived from it and the type. */
  epicId: string | null;
  parentId: string | null;
  assigneeId: string | null;
  points: number | null;
  labels: string[];
  source: string;
  dupOf?: string;
  /** Why the AI chose the assignee and priority, citing preferences. */
  why: string[];
}

// ---------- Preferences ----------

/** A preference the AI relied on; shown on the receipt. */
export interface PrefUse {
  userId: string;
  field: "priorities" | "workStyle";
  quote: string;
}
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

/** The sentence of `pref` that shares a meaningful word with `text` (plus hint words). */
function prefQuote(pref: string | undefined, text: string, hints: string[] = []): string | null {
  return prefHit(pref, text, hints)?.q ?? null;
}
/** Like prefQuote, plus the sentence's position: people list what matters most first. */
function prefHit(pref: string | undefined, text: string, hints: string[] = []): { q: string; at: number } | null {
  if (!pref?.trim()) return null;
  const words = new Set([...sig(text), ...hints].map(stem));
  const sentences = pref.split(/(?<=[.!?;])\s+/);
  for (let at = 0; at < sentences.length; at++)
    for (const w of sig(sentences[at])) if (words.has(stem(w))) return { q: sentences[at].trim().replace(/[.;]$/, ""), at };
  return null;
}
const short = (q: string) => (q.length > 80 ? q.slice(0, 77).replace(/\s\S*$/, "") + "…" : q);
export const prefLabel = (u: PrefUse, c: Pick<Ctx, "me" | "users">) =>
  `${u.userId === c.me ? "your" : `${c.users[u.userId]?.name.split(" ")[0]}'s`} ${u.field === "workStyle" ? "work style" : "priorities"}`;
/** People the AI must not hand work to (persona says read-only or bot). */
const assignable = (u: User) => u.persona !== "stakeholder" && u.persona !== "agent" && !/don'?t assign me/i.test(u.workStyle ?? "");
export interface Edit {
  issueId: string;
  patch: IssuePatch;
  reason: string;
  include: boolean;
}

export const SAMPLE_NOTES = `Checkout sync, Tuesday
- Customers on iOS say the Apple Pay sheet closes and nothing happens. Urgent, it's live for 5% of traffic.
- Sam to add a "save my details" checkbox for guest checkout so returning guests don't retype the address.
- SF-32 search focus bug is hitting more people than we thought, bump it.
- We need a weekly email to the team summarising failed payments by reason.
- Product pages feel slow on 3G; someone should profile the image carousel.
- Alex: write acceptance criteria for order tracking page before Thursday.`;

const EPIC_HINTS: [RegExp, string][] = [
  [/checkout|guest|address|cart/i, "checkout"],
  [/pay|card|apple pay|google pay|charge|refund|3-?d ?secure/i, "payments"],
  [/search|filter|autocomplete|results?/i, "search"],
  [/email|notif|push|sms|tracking/i, "notifications"],
  [/slow|perf|speed|lcp|bundle|image|load(ing)? time/i, "performance"],
];

function splitItems(text: string) {
  const lines = text.split(/\n/).filter((l) => l.trim());
  // Notes with several lines: one item per line. A single paragraph: per sentence.
  const parts = lines.length > 1 ? lines : text.split(/(?<=[.!?])\s+(?=[A-Z])/);
  return parts
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l.length > 14 && l.split(/\s+/).length > 4);
}

const STOP = new Set("the a an to for of and on in is it so we our with that this be are as at by from".split(" "));
const sig = (s: string) => new Set(s.toLowerCase().split(/\W+/).filter((w) => w.length > 3 && !STOP.has(w)));

function tidy(line: string) {
  let s = line
    .replace(/^(\w+):\s*/, "")
    .replace(/^[A-Z][a-z]+ to (?=[a-z])/, "")
    .replace(/\b(urgent|asap)\b[,.]?/gi, "")
    .replace(/\b(we need to|we need|someone should|need to|to add|please)\s+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.split(/[.;]\s/)[0].replace(/[.,]$/, "");
  if (s.length > 90) s = s.slice(0, 87).replace(/\s\S*$/, "") + "…";
  return s[0].toUpperCase() + s.slice(1);
}

export function intake(text: string, c: Ctx): { proposals: Proposal[]; edits: Edit[]; prefs: PrefUse[] } {
  const prefs: PrefUse[] = [];
  const use = (p: PrefUse) => {
    if (!prefs.some((x) => x.userId === p.userId && x.field === p.field)) prefs.push(p);
  };
  const epics = Object.values(c.issues).filter((i) => i.type === "epic");
  const proposals: Proposal[] = [];
  const edits: Edit[] = [];
  const users = Object.values(c.users);

  splitItems(text).forEach((line, n) => {
    // Lines that reference an existing key become edits, not new tickets.
    const ref = line.match(/\b([A-Z]{2,5}-\d+)\b/);
    const existing = ref && Object.values(c.issues).find((i) => i.key === ref[1]);
    if (existing) {
      if (/bump|urgent|raise|higher|more people|escalat/i.test(line) && existing.priority !== "highest") {
        edits.push({
          issueId: existing.id,
          patch: { priority: existing.priority === "high" ? "highest" : "high" },
          reason: line,
          include: true,
        });
      }
      return;
    }

    const type: IssueType = /\b(bug|error|crash|broken|fails?|closes and nothing|wrong|doesn't|does not|can't|cannot|slow)\b/i.test(line)
      ? "bug"
      : /\b(as a|let users|so (that )?(returning|users|customers)|checkbox|page|weekly email)\b/i.test(line)
        ? "story"
        : "task";
    let priority: Priority = /\b(urgent|asap|blocker|critical|outage|live for)\b/i.test(line)
      ? "highest"
      : /\b(important|soon|customers|before \w+day)\b/i.test(line)
        ? "high"
        : "medium";
    const hint = EPIC_HINTS.find(([re]) => re.test(line))?.[1];
    const epic = hint ? epics.find((e) => e.summary.toLowerCase().includes(hint) || e.description.toLowerCase().includes(hint)) : undefined;
    const named = users.find((u) => new RegExp(`\\b${u.name.split(" ")[0]}\\b`, "i").test(line));
    const summary = tidy(line);
    const why: string[] = [];
    const hints = hint ? [hint] : [];
    // Assignee: named in the notes, else whoever's work style fits the work.
    let who = named;
    if (named) why.push(`${named.name.split(" ")[0]} is named in the notes`);
    else
      for (const u of users.filter(assignable)) {
        const q = prefQuote(u.workStyle, line, hints);
        if (q) {
          who = u;
          const pu: PrefUse = { userId: u.id, field: "workStyle", quote: q };
          use(pu);
          why.push(`Assigned to ${u.name.split(" ")[0]} because ${prefLabel(pu, c)} says “${short(q)}”`);
          break;
        }
      }
    // Priority: raise anything your (or the assignee's) priorities call out.
    for (const id of [c.me, who?.id].filter((x, k, a): x is string => !!x && a.indexOf(x) === k)) {
      const q = prefQuote(c.users[id]?.priorities, line, hints);
      if (!q) continue;
      const pu: PrefUse = { userId: id, field: "priorities", quote: q };
      use(pu);
      if (rankP({ priority } as Issue) > 1) {
        priority = "high";
        why.push(`Priority raised to high: ${prefLabel(pu, c)} say “${short(q)}”`);
      } else why.push(`Matches ${prefLabel(pu, c)}: “${short(q)}”`);
      break;
    }
    const words = sig(summary);
    const dup = Object.values(c.issues).find((i) => {
      if (i.type === "epic") return false;
      const w = sig(i.summary);
      let k = 0;
      for (const x of words) if (w.has(x)) k++;
      return k >= 3;
    });
    proposals.push({
      tmp: `p${n}`,
      include: !dup,
      type,
      summary,
      priority,
      epicId: epic?.id ?? null,
      parentId: pickParent(type, epic?.id ?? null, summary, c.issues),
      assigneeId: who?.id ?? null,
      points: type === "bug" ? 2 : summary.length > 60 ? 5 : 3,
      labels: hint === "performance" ? ["perf"] : [],
      source: line,
      dupOf: dup?.id,
      why,
    });
  });
  return { proposals, edits, prefs };
}

/**
 * Where a proposed ticket goes in epic → story → task/bug: a story under the
 * epic; a task or bug under the epic's story that shares the most words with
 * it (or its first open story).
 */
export function pickParent(type: IssueType, epicId: string | null, summary: string, issues: Record<string, Issue>): string | null {
  if (!epicId || type === "epic") return null;
  if (type === "story") return epicId;
  const words = sig(summary);
  const stories = Object.values(issues)
    .filter((i) => i.type === "story" && i.parentId === epicId)
    .sort((a, b) => a.rank - b.rank);
  let best: Issue | undefined;
  let bestScore = 0;
  for (const s of stories) {
    let k = 0;
    for (const w of sig(s.summary)) if (words.has(w)) k++;
    if (k > bestScore) (best = s), (bestScore = k);
  }
  return (best ?? stories.find((s) => s.status !== "done") ?? stories[0])?.id ?? null;
}

// ---------- Ask: cited answers ----------

export type Seg = { t: string } | { cite: string };
export interface Answer {
  segs: Seg[];
  sources: string[];
  prefs: PrefUse[];
}

const open = (i: Issue) => i.type !== "epic" && i.status !== "done";

export function ask(question: string, c: Ctx): Answer {
  const q = question.toLowerCase();
  const all = Object.values(c.issues);
  const active = Object.values(c.sprints).find((s) => s.state === "active");
  const inSprint = all.filter((i) => i.sprintId === active?.id && i.type !== "epic");
  const segs: Seg[] = [];
  const src = new Set<string>();
  const say = (t: string) => segs.push({ t });
  const cite = (i: Issue) => (segs.push({ cite: i.id }), src.add(i.id));
  const list = (xs: Issue[], fmt: (i: Issue) => string) =>
    xs.forEach((i, n) => {
      say(n ? "; " : " ");
      say(fmt(i) + " ");
      cite(i);
    });
  const name = (id: string | null) => (id ? c.users[id]?.name.split(" ")[0] : "nobody");

  if (/(what|which).*(should|do|can) i (work on|do|pick|take)|my next|next for me|focus on/.test(q)) {
    const me = c.users[c.me];
    const prefs: PrefUse[] = [];
    const mine = inSprint.filter((i) => open(i) && (i.assigneeId === c.me || !i.assigneeId));
    // Priorities first (earlier sentences matter more), then work style, then priority.
    const fit = (i: Issue) => {
      const t = `${i.summary} ${epicName(i, c)}`;
      const p = prefHit(me?.priorities, t);
      if (p) return { q: p.q, at: p.at };
      const w = prefHit(me?.workStyle, t);
      return w ? { q: w.q, at: 100 + w.at } : null;
    };
    const ranked = mine
      .map((i) => ({ i, f: fit(i) }))
      .sort((a, b) => (a.f?.at ?? 1e9) - (b.f?.at ?? 1e9) || rankP(a.i) - rankP(b.i) || (a.i.status === "in_progress" ? -1 : 1))
      .map(({ i, f }) => ({ i, q: f?.q ?? null }))
      .slice(0, 3);
    if (!ranked.length) {
      say(`Nothing open for you in ${active?.name ?? "the sprint"}. Pull from the backlog, or ask “what's at risk?”.`);
      return { segs, sources: [], prefs };
    }
    say(`In ${active?.name}, next for you:`);
    list(
      ranked.map((r) => r.i),
      (i) => `“${i.summary}” (${i.priority}${i.assigneeId ? "" : ", unassigned"})`,
    );
    say(".");
    const hit = ranked.find((r) => r.q);
    if (hit && me) {
      const field = prefQuote(me.priorities, `${hit.i.summary} ${epicName(hit.i, c)}`) ? "priorities" : "workStyle";
      const pu: PrefUse = { userId: me.id, field, quote: hit.q! };
      prefs.push(pu);
      say(` First because ${prefLabel(pu, c)} say${field === "workStyle" ? "s" : ""} “${short(hit.q!)}”.`);
    } else if (!me?.priorities && !me?.workStyle) say(" Ranked by priority; add your priorities in Settings (g s) to tailor this.");
    else say(" Nothing matched your priorities or work style, so this is by priority.");
    return { segs, sources: [...src], prefs };
  }

  if (/risk|block|stuck|late|slip|danger|worr/.test(q)) {
    const risky = inSprint
      .filter((i) => open(i) && (i.priority === "highest" || (i.priority === "high" && i.status === "todo")))
      .sort((a, b) => rankP(a) - rankP(b))
      .slice(0, 5);
    const end = active?.end ? Math.ceil((Date.parse(active.end) - Date.now()) / 86_400_000) : 0;
    say(`${risky.length} open items put ${active?.name ?? "the sprint"} at risk with ${end} days left. Highest priority first:`);
    list(risky, (i) => `“${i.summary}” is ${STATUS_LABEL[i.status].toLowerCase()} with ${name(i.assigneeId)}`);
    say(". The 3-D Secure work is waiting on the PCI scope review, per the latest comment.");
    const pci = all.find((i) => /PCI scope/.test(i.summary));
    if (pci) {
      say(" ");
      cite(pci);
    }
    return { segs, sources: [...src], prefs: [] };
  }

  if (/left|remaining|progress|on track|status|burn|how.*sprint/.test(q)) {
    const pts = (xs: Issue[]) => xs.reduce((n, i) => n + (i.points ?? 0), 0);
    const done = inSprint.filter((i) => i.status === "done");
    const rest = inSprint.filter(open);
    say(
      `${active?.name}: ${pts(done)} of ${pts(inSprint)} points done (${done.length}/${inSprint.length} issues). ` +
        `Still open, largest first:`,
    );
    list(
      rest.sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).slice(0, 5),
      (i) => `${i.points ?? "?"} pts “${i.summary}”`,
    );
    say(".");
    return { segs, sources: [...src], prefs: [] };
  }

  const who = Object.values(c.users).find((u) => q.includes(u.name.split(" ")[0].toLowerCase()));
  if (who || /\bwho\b|workload|busy|capacity/.test(q)) {
    for (const u of who ? [who] : Object.values(c.users)) {
      const mine = inSprint.filter((i) => i.assigneeId === u.id && open(i));
      say(`${u.name} has ${mine.length} open in the sprint (${mine.reduce((n, i) => n + (i.points ?? 0), 0)} pts):`);
      list(mine.slice(0, 4), (i) => `“${i.summary}”`);
      say(". ");
    }
    return { segs, sources: [...src], prefs: [] };
  }

  if (/bug|defect|broken/.test(q)) {
    const bugs = all.filter((i) => i.type === "bug" && open(i)).sort((a, b) => rankP(a) - rankP(b));
    say(`${bugs.length} open bugs. Most severe:`);
    list(bugs.slice(0, 5), (i) => `${i.priority} “${i.summary}”`);
    say(".");
    return { segs, sources: [...src], prefs: [] };
  }

  // Fallback: keyword retrieval.
  const words = [...sig(q)];
  const hits = all
    .map((i) => {
      const hay = `${i.summary} ${i.description}`.toLowerCase();
      return { i, s: words.filter((w) => hay.includes(w.replace(/s$/, ""))).length };
    })
    .filter((h) => h.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 5);
  if (!hits.length) {
    say("I couldn't find issues about that in this project. Try naming a feature, person or epic.");
    return { segs, sources: [], prefs: [] };
  }
  say(`These look most relevant:`);
  list(
    hits.map((h) => h.i),
    (i) => `“${i.summary}” (${STATUS_LABEL[i.status].toLowerCase()}, ${name(i.assigneeId)})`,
  );
  say(".");
  return { segs, sources: [...src], prefs: [] };
}

const epicName = (i: Issue, c: Ctx) => {
  let p = i.parentId ? c.issues[i.parentId] : undefined;
  while (p && p.type !== "epic") p = p.parentId ? c.issues[p.parentId] : undefined;
  return p?.summary ?? "";
};
const rankP = (i: Pick<Issue, "priority">) => ["highest", "high", "medium", "low", "lowest"].indexOf(i.priority);
