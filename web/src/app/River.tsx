import { createEffect, createMemo, createSignal, flush, For, onSettled, Show } from "solid-js";
import { retrying } from "../data/retry";
import { aged, byTask, duration, headline, lanes, laneOf, news, quiet, segments, sentence, tags, whenLooked, type ItemTask } from "../data/river";
import { todayIn } from "../data/rules";
import type { HistoryItem, HistoryKind, HistoryPage, HistorySummary, Wait } from "../data/types";
import { ProjBadge, relDay } from "./bits";
import { Entries, Offline } from "./Changes";
import { animateHistory, NOTHING } from "./motion";
import { clock } from "./clock";
import { Reached } from "./Milestones";
import { db, me, openIssue, repo, savedAt, toast, today } from "./store";

const PAGE = 30;
/** The most one request returns. */
const MAX_PAGE = 200;

/** The gutter: 31 px a lane while they fit, closer together when there are many. */
const LANE = 31;

/**
 * History across all projects, by session: a lane for each project, a capsule
 * for each session, newest on top. Opens in place: session, task, entry.
 */
export function River() {
  return (
    <Show when={repo.history} fallback={<div class="changes"><Offline /></div>}>
      <Flow />
    </Show>
  );
}

function Flow() {
  const [kind, setKind] = createSignal<HistoryKind | null>(null);
  /** What is on screen, and the filter it was read with. */
  const [page, setPage] = createSignal<(HistoryPage & { kind: HistoryKind | null }) | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  /** The counts, kept while a filter is on. */
  const [summary, setSummary] = createSignal<HistorySummary | null>(null);
  /** When this visit began counting: undefined until the first answer. Stays, however long the visit. */
  const [looked, setLooked] = createSignal<string | null | undefined>(undefined);
  /** What is open: items by id, and tasks by item and task. */
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const zone = () => me()?.timeZone || "UTC";

  let root!: HTMLDivElement;
  let turn = 0;
  let held: HistoryPage | null = null;
  let shownFor: HistoryKind | null = null;
  /** The moment the counts start from, for every later question. */
  let from: string | undefined;
  const read = async (k: HistoryKind | null, more: boolean, limit: number, again: "" | "mine" | "live" = "") => {
    const mine = ++turn;
    const old = held;
    setBusy(true);
    try {
      const ask = () => repo.history!.sessions({
        kind: k ?? undefined,
        // What waits for you counts however long ago it was asked.
        since: k && k !== "waiting" ? from : undefined,
        looked: from,
        limit,
        before: more ? (old?.next ?? undefined) : undefined,
      });
      const p = await (again ? retrying(ask, () => mine === turn) : ask());
      // A newer question was asked meanwhile.
      if (mine !== turn) return;
      if (more && old) {
        const had = new Set(old.waits.map((w) => w.issueId + w.since));
        held = { ...p, items: [...old.items, ...p.items], waits: [...old.waits, ...p.waits.filter((w) => !had.has(w.issueId + w.since))] };
      } else held = p;
      const next = held;
      if (p.summary) {
        if (from === undefined) {
          from = p.summary.since;
          setLooked(p.lastLooked);
          // Only now: this visit counts from the one before it.
          void repo.history!.seen().catch(() => {});
        }
        setSummary(p.summary);
      }
      if (again && old) animateHistory(root, again === "live" ? news(old.items, next.items) : NOTHING, () => (setPage({ ...next, kind: k }), flush()));
      else setPage({ ...next, kind: k });
      setError("");
    } catch (e) {
      if (mine === turn) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === turn) setBusy(false);
    }
  };
  createEffect(
    () => [kind(), savedAt()] as const,
    ([k, saved]) => {
      // The same question again keeps as many as were on screen.
      const again = k === shownFor && !!held;
      const had = again ? held!.items.length : 0;
      if (k !== shownFor) setPage((held = null));
      shownFor = k;
      void read(k, false, Math.min(MAX_PAGE, Math.max(PAGE, had)), !again ? "" : saved.live ? "live" : "mine");
    },
  );
  onSettled(() => {
    const left = () => void (from !== undefined && repo.history?.seen().catch(() => {}));
    addEventListener("pagehide", left);
    return () => {
      removeEventListener("pagehide", left);
      left();
    };
  });

  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const items = createMemo(() => (page()?.items ?? []).map((x) => aged(x, clock())));
  const known = (id: string) => !!db.projects[id];
  const cols = createMemo(() => lanes(items(), known));
  const lines = createMemo(() => segments(items(), page()?.waits ?? [], !!page()?.next, known));
  const x = (lane: string) => `calc((${cols().indexOf(lane)} + .5) * var(--step))`;
  const color = (lane: string) => db.projects[lane]?.color || "#868e96";
  const reached = createMemo(() =>
    Object.values(db.milestones)
      .filter((m) => m.state === "done" && m.closedAt)
      .sort((a, b) => b.closedAt!.localeCompare(a.closedAt!)),
  );
  const rows = createMemo(() =>
    items().map((item, i) => {
      const newer = items()[i - 1];
      const day = (y: HistoryItem) => todayIn(zone(), new Date(y.startedAt));
      const seen = looked();
      const at = Date.parse;
      return {
        id: item.id,
        item,
        lines: lines()[i],
        day: !newer || day(newer) !== day(item) ? day(item) : "",
        // With a filter on, what lies between isn't quiet, only hidden.
        gap: newer && !page()?.kind ? quiet(newer, item, zone()) : "",
        looked: !!seen && !page()?.kind && item.startedAt <= seen && (!newer || newer.startedAt > seen),
        // Above the session it was closed in, or the one before that.
        reached: page()?.kind ? [] : reached().filter((m) => at(item.startedAt) <= at(m.closedAt!) && (!newer || at(newer.startedAt) > at(m.closedAt!))),
      };
    }),
  );
  /** Waiting since before history was kept, so no session is known to have asked. */
  const unasked = createMemo<Wait[]>(() => {
    const p = page();
    if (p?.kind !== "waiting" || p.next) return [];
    const told = new Set(p.items.flatMap((y) => y.changes.map((c) => c.issueId)));
    return p.waits.filter((w) => !w.until && !told.has(w.issueId));
  });

  const ask = async () => {
    const at = from ? new Date(from).toLocaleString("sv-SE", { timeZone: zone(), dateStyle: "short", timeStyle: "short" }) : "yesterday";
    const text = `What did each session do in Stephen since ${at}, and what waits for me?`;
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied. Paste it to an agent that is connected to Stephen.");
    } catch {
      toast(`Ask your agent: ${text}`);
    }
  };

  /** The lane lines beside a row that has no capsule: the ones that go on above the item below it. */
  const Beside = (props: { row: () => { lines: ReturnType<typeof lines>[number] } }) => (
    <div class="rvlanes" aria-hidden="true">
      <For each={props.row().lines.filter((s) => s.part !== "below")} keyed={false}>
        {(s) => <i class={{ waiting: s().waiting }} style={{ left: x(s().lane), "--c": color(s().lane) }} />}
      </For>
    </div>
  );

  return (
    <div ref={root} class={{ river: true, many: cols().length > 10, some: cols().length > 4 }} style={{ "--lanes": String(Math.max(1, cols().length)), "--lane": `${LANE}px` }}>
      <div class="rvin">
        <Show when={summary()}>
          {(s) => (
            <p class="rvsay">
              <For each={sentence(s(), looked() ? whenLooked(looked()!, zone()) : null)} keyed={false}>
                {(p) => (
                  <Show when={p().kind} fallback={p().text}>
                    {(k) => (
                      <button class={{ on: kind() === k(), wait: k() === "waiting" }} aria-pressed={kind() === k() ? "true" : "false"} onClick={() => setKind(kind() === k() ? null : k())}>
                        {p().text}
                      </button>
                    )}
                  </Show>
                )}
              </For>
            </p>
          )}
        </Show>
        <div class="rvacts">
          <Show when={kind()}>
            <button class="ghost small" onClick={() => setKind(null)}>
              Show everything again
            </button>
          </Show>
          <button class="ghost small" onClick={() => void ask()}>
            Copy as a question for your agent
          </button>
        </div>
        <Show when={error()}>{(e) => <p class="err small">Couldn't load the history: {e()}</p>}</Show>
        <Show when={page()} fallback={<Show when={!error()}><p class="muted small">Loading…</p></Show>}>
          <Show when={rows().length || unasked().length} fallback={<p class="muted small">{page()?.kind ? "Nothing matches any more." : "Nothing recorded yet. What you and your agents do shows up here."}</p>}>
            <Key />
            <div class="rvrow rvtop">
              <div class="rvlanes">
                <For each={cols()}>
                  {(lane) => (
                    <span style={{ left: x(lane) }}>
                      <Show when={db.projects[lane]} fallback={<span class="projicon xs rvnone" title="No project, or one that is gone" />}>
                        {(p) => <ProjBadge project={p()} size="xs" />}
                      </Show>
                    </span>
                  )}
                </For>
              </div>
            </div>
            <For each={rows()} keyed={(r) => r.id}>
              {(r) => (
                <>
                  <Show when={r().looked}>
                    <div class="rvrow">
                      <Beside row={r} />
                      <p class="rvlooked">You last looked here, {whenLooked(looked()!, zone())}</p>
                    </div>
                  </Show>
                  <Show when={r().gap}>
                    {(g) => (
                      <div class="rvrow">
                        <Beside row={r} />
                        <p class="rvgap muted small">{g()}</p>
                      </div>
                    )}
                  </Show>
                  <Show when={r().day}>
                    {(d) => (
                      <div class="rvrow">
                        <Beside row={r} />
                        <h3>
                          {new Date(`${d()}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}{" "}
                          <span class="muted small">{relDay(d(), today())}</span>
                        </h3>
                      </div>
                    )}
                  </Show>
                  <For each={r().reached} keyed={(m) => m.id}>
                    {(m) => (
                      <div class="rvrow">
                        <Beside row={r} />
                        <Reached milestone={m()} badge />
                      </div>
                    )}
                  </For>
                  <div class="rvrow">
                    <div class="rvlanes" aria-hidden="true">
                      <For each={r().lines} keyed={false}>
                        {(s) => <i class={[s().part, { waiting: s().waiting }]} style={{ left: x(s().lane), "--c": color(s().lane) }} />}
                      </For>
                      <Capsule item={r().item} left={x(laneOf(r().item, known))} color={color(laneOf(r().item, known))} />
                    </div>
                    <Item item={r().item} waits={page()?.waits ?? []} zone={zone()} open={open()} toggle={toggle} filtered={!!page()?.kind} />
                  </div>
                </>
              )}
            </For>
            <Show when={unasked().length}>
              <div class="rvold">
                <p class="muted small">Asked before Stephen kept history, so no session is known:</p>
                <For each={unasked()}>
                  {(w) => (
                    <button class="rvtask" onClick={() => openIssue(w.issueId)}>
                      <span class="muted small">{w.key}</span> {w.title}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <Show
            when={page()?.next}
            fallback={
              <Show when={!kind() && page()?.recordedFrom}>
                {(at) => (
                  <p class="muted small rvend">
                    Stephen started keeping history on {at().slice(0, 10)}. Sessions before that have their summary, but not what they changed.
                  </p>
                )}
              </Show>
            }
          >
            <button class="ghost rvend" disabled={busy()} onClick={() => void read(kind(), true, PAGE)}>
              {busy() ? "Loading…" : "Show older"}
            </button>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** What the shapes mean, drawn as they are in the lanes. A task's gate says the same with dots (Gates.tsx). */
function Key() {
  return (
    <p class="muted small rvkey" style={{ "--c": "#868e96" }}>
      <For each={[["", "an agent session, longer when it ran longer"], ["running", "still running"], ["stopped", "never wrapped up"], ["human", "you"]]}>
        {([state, text]) => (
          <span>
            <i class={["rvcap", state]} aria-hidden="true" />
            {text}
          </span>
        )}
      </For>
      <span>
        <i class="rvyou" aria-hidden="true" />
        waits for you
      </span>
    </p>
  );
}

/** Taller when it ran longer, up to a point. */
function Capsule(props: { item: HistoryItem; left: string; color: string }) {
  const height = () => {
    const min = (Date.parse(props.item.lastAt) - Date.parse(props.item.startedAt)) / 60_000;
    return props.item.type === "session" ? Math.min(48, 20 + min / 4) : 18;
  };
  return <span class={["rvcap", props.item.type, props.item.state]} style={{ left: props.left, height: `${height()}px`, "--c": props.color }} />;
}

function Item(props: { item: HistoryItem; waits: Wait[]; zone: string; open: ReadonlySet<string>; toggle: (id: string) => void; filtered: boolean }) {
  const it = () => props.item;
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { timeZone: props.zone, hour: "2-digit", minute: "2-digit" });
  const isOpen = () => props.open.has(it().id);
  const project = () => (it().projectId ? (db.projects[it().projectId!]?.name ?? "A deleted project") : "No project");
  const who = () => (it().type === "human" ? "You" : it().type === "import" ? "Import" : it().type === "system" ? "Stephen (automatic)" : it().type === "github" ? "GitHub" : it().agent || "An agent");
  const shipped = (id: string) => ["build", "release"].includes(db.artifacts[id]?.kind ?? "");
  /** The rest of a summary whose first line is the headline. */
  const rest = () => (it().summary.trim() === headline(it()) ? "" : it().summary);
  return (
    <div class="rvitem">
      <button class="rvopen" data-live={it().id} aria-expanded={isOpen() ? "true" : "false"} onClick={() => props.toggle(it().id)}>
        <time class="muted small" datetime={it().startedAt}>
          {time(it().startedAt)}
        </time>
        <span class="rvwhat">
          <b>{headline(it())}</b>
          <span class="muted small">
            <Show when={db.projects[it().projectId ?? ""]}>{(p) => <ProjBadge project={p()} size="xs" title="" />}</Show>
            {[project(), who(), duration(it(), time, clock())].filter(Boolean).join(" · ")}
          </span>
          <span class="rvtags">
            <For each={tags(it(), props.waits, shipped, clock())} keyed={false}>
              {(t) => <span class={t().tone}>{t().text}</span>}
            </For>
          </span>
        </span>
      </button>
      <Show when={isOpen()}>
        <div class="rvbody">
          <Show when={rest()}>{(s) => <p class="rvsum">{s()}</p>}</Show>
          <For each={byTask(it())} keyed={(t) => t.id}>
            {(t) => <Task task={t()} zone={props.zone} open={props.open.has(`${it().id}/${t().id}`)} toggle={() => props.toggle(`${it().id}/${t().id}`)} />}
          </For>
          <Show when={it().total > it().changes.length}>
            <p class="muted small rvnote">{it().total - it().changes.length} earlier changes aren't shown here. Each task's own History has them.</p>
          </Show>
          <Show when={props.filtered}>
            <p class="muted small rvnote">Only what you asked for is listed. “Show everything again” has the rest.</p>
          </Show>
          <Show when={!it().total}>
            <p class="muted small rvnote">
              {it().type === "session" ? "Nothing more is known: it changed nothing, or it ran before Stephen kept history." : ""}
            </p>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function Task(props: { task: ItemTask; zone: string; open: boolean; toggle: () => void }) {
  const t = () => props.task;
  return (
    <div>
      {/* The title's button covers the whole row (::after); the key sits above it, a link of its own. */}
      <div class="rvtask">
        <span class="muted small">
          <Show when={t().key}>
            <Show when={db.issues[t().id]} fallback={t().key}>
              {(i) => (
                <button class="link small rvkeylink" title={`Open ${i().key}`} onClick={() => openIssue(i().id)}>
                  {i().key}
                </button>
              )}
            </Show>
            {" · "}
          </Show>
          {`${t().changes.length} ${t().changes.length === 1 ? "change" : "changes"}`}
          <Show when={t().to}>
            {" · "}
            {t().from ? `${t().from} → ` : "New, "}
            <b>{t().to}</b>
          </Show>
        </span>
        <button class="rvtoggle" aria-expanded={props.open ? "true" : "false"} onClick={() => props.toggle()}>
          {t().title}
        </button>
      </div>
      <Show when={props.open}>
        <div class="rventries">
          <Entries changes={t().changes} zone={props.zone} issue={t().id || undefined} timeOnly />
        </div>
      </Show>
    </div>
  );
}
