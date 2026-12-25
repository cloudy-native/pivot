import { flush, For, Show } from "solid-js";
import { liveIssues, needsYouByPlace, prName, readyToClose, stuckTasks } from "../data/rules";
import type { Issue, PlanItem, Review } from "../data/types";
import { STAGE_LABEL } from "../data/types";
import { ChecksNote, Icon, ProjBadge, relDay, StagePill, StatusPill, ThreadsNote, TypeIcon } from "./bits";
import { DemoNote, DemoOffer } from "./DemoProjects";
import { focusNav } from "./focus";
import { GetStarted } from "./GetStarted";
import { CardMilestone, ComingUp, editDate, showTasks } from "./Milestones";
import { Recent } from "./Recent";
import { Step } from "./Step";
import { closeMilestone, closeTask, cursor, db, go, home, issues, openIssue, openProject, planToggle, projects, setOverlay, setToday, today } from "./store";

/**
 * Home: what needs you, today's plan, and the pulse of every live project.
 * The same picture the agent's daily standup reads over MCP.
 */
export function Home() {
  const live = () => liveIssues(issues(), projects());
  const needs = () => needsYouByPlace(live());
  const stuck = () => stuckTasks(live());
  const verify = () => live().filter((i) => i.status === "verify");
  const ideas = () => projects().filter((p) => p.stage === "spark").length;
  const shelf = () => projects().filter((p) => ["paused", "abandoned", "retired"].includes(p.stage)).length;
  const must = () => db.plan?.items.filter((x) => x.slot === "must") ?? [];
  const stretch = () => db.plan?.items.filter((x) => x.slot === "stretch") ?? [];

  return (
    <div class="home">
      <DemoOffer />
      <GetStarted />
      <Show when={home().recommendations.length}>
        <section class="box recs">
          <h2>Standup</h2>
          <ul>
            <For each={home().recommendations}>
              {(r) => {
                const p = () => db.projects[r.projectId];
                return (
                  <li>
                    <button class="link" onClick={() => openProject(r.projectId, "about")}>
                      {p()?.name}
                    </button>
                    <span class="muted">{r.why}.</span>
                    <span class="spacer" />
                    <Show
                      when={db.milestones[r.milestoneId ?? ""]}
                      fallback={
                        <button
                          class="ghost"
                          onClick={() =>
                            setOverlay({
                              kind: "stage",
                              projectId: r.projectId,
                              stage: r.recommend.startsWith("Revive") ? "building" : r.recommend.startsWith("Retire") ? "retired" : r.recommend.startsWith("Abandon") ? "abandoned" : "paused",
                            })
                          }
                        >
                          {r.recommend}…
                        </button>
                      }
                    >
                      {(m) => (
                        <>
                          <button class="link" onClick={() => showTasks(m())}>
                            See its tasks
                          </button>
                          <button class="ghost" onClick={() => (r.recommend === "Close it" ? closeMilestone(m().id) : editDate(m()))}>
                            {r.recommend}
                          </button>
                        </>
                      )}
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        </section>
      </Show>

      <div class="homegrid">
        <div class="homecol">
        <section class="box">
          <header>
            <h2>Today</h2>
            <span class="muted small">{db.plan?.day ?? today()}</span>
          </header>
          <Show when={db.plan?.items.length} fallback={<p class="muted">Nothing planned. Press t on any task to add it, or ask your agent to plan the day.</p>}>
            <PlanList title="Must" items={must()} />
            <Show when={stretch().length}>
              <PlanList title="Stretch" items={stretch()} />
            </Show>
          </Show>
        </section>
        <ComingUp />
        </div>

        <section class="box">
          <header>
            <h2>Needs you</h2>
            <span class="count">{live().filter((i) => i.status === "needs_you").length + db.reviews.length}</span>
          </header>
          <Show when={needs().length || db.reviews.length} fallback={<p class="muted">Nothing is waiting on you.</p>}>
            <For each={needs()}>
              {([where, list]) => (
                <div class="place">
                  <h3>
                    <Icon name="folder" size={14} /> {where}
                  </h3>
                  <TaskList items={list} steps />
                </div>
              )}
            </For>
          </Show>
          <Show when={db.reviews.length}>
            <h3 class="sub">Pull requests that wait for you</h3>
            <ul class="tlist">
              <For each={db.reviews}>{(r) => <ReviewRow review={r} />}</For>
            </ul>
          </Show>
          <Show when={verify().length}>
            <h3 class="sub">Verify</h3>
            <TaskList items={verify()} close />
          </Show>
          <Show when={stuck().length}>
            <h3 class="sub">Stuck in Doing</h3>
            <TaskList items={stuck().map((x) => x.issue)} note={(i) => `quiet ${stuck().find((x) => x.issue.id === i.id)?.days ?? 0}d`} />
          </Show>
        </section>
      </div>

      <Recent />

      <section class="box">
        <header>
          <h2>Projects</h2>
          <span class="spacer" />
          <button class="ghost" onClick={() => setOverlay({ kind: "newProject", stage: "exploring" })}>
            <Icon name="plus" /> New project
          </button>
        </header>
        <div class="pgrid">
          <For each={home().alive}>
            {(a) => (
              <button class={{ pcard: true, stale: a.stale, cur: cursor() === `p:${a.project.id}` }} data-nav={`p:${a.project.id}`} onClick={() => openProject(a.project.id)}>
                <div class="row1">
                  <ProjBadge project={a.project} size="sm" title="" />
                  <b class="ellipsis">{a.project.name}</b>
                  <span class="spacer" />
                  <StagePill stage={a.project.stage} />
                </div>
                <div class="muted small">
                  {a.open} open · {a.idle === 0 ? "active today" : `idle ${a.idle}d`}
                  <Show when={a.stale}> (window {a.project.idleDays}d)</Show>
                </div>
                <Show when={a.nextMilestone}>{(m) => <CardMilestone milestone={m()} />}</Show>
              </button>
            )}
          </For>
        </div>
        <Show when={home().waking.length}>
          <p class="muted small">
            Waking: <For each={home().waking}>{(p) => <button class="link" onClick={() => openProject(p.id, "about")}>{p.name} </button>}</For>
          </p>
        </Show>
        <p class="muted small">
          <button class="link" onClick={() => go({ view: "ideas" })}>
            {ideas()} idea{ideas() === 1 ? "" : "s"}
          </button>{" "}
          ·{" "}
          <button class="link" onClick={() => go({ view: "shelf" })}>
            {shelf()} on the shelf
          </button>
        </p>
        <DemoNote />
      </section>
    </div>
  );
}

/** The last column of a row, cut to fit. */
function ProjectName(props: { id: string | null }) {
  const name = () => (props.id ? (db.projects[props.id]?.name ?? "") : "");
  return (
    <span class="muted small pname" title={name()}>
      {name()}
    </span>
  );
}

function ReviewRow(props: { review: Review }) {
  return (
    <li>
      <a class="trow" href={props.review.url} target="_blank" rel="noopener noreferrer">
        <span class="key" title={props.review.tasks[0] ?? prName(props.review.url)}>
          {props.review.tasks[0] ?? prName(props.review.url)}
        </span>
        <span class="summary" title={props.review.title}>
          {props.review.title}
        </span>
        <span class="note">
          <ThreadsNote count={props.review.threads} />
          <ChecksNote checks={props.review.checks} />
        </span>
        <ProjectName id={props.review.projectId} />
      </a>
    </li>
  );
}

function PlanList(props: { title: string; items: PlanItem[] }) {
  const move = (it: PlanItem, slot: PlanItem["slot"]) => {
    const id = it.issueId;
    setToday((db.plan?.items ?? []).map((x) => (x.issueId === id ? { ...x, slot } : { ...x })));
    // It is drawn again in the other list: follow it there.
    flush();
    focusNav(id);
  };
  return (
    <>
      <h3 class="sub">{props.title}</h3>
      <ul class="tlist plan">
        <For each={props.items} keyed={(it) => it.issueId}>
          {(it) => (
            <li class={{ done: it().status === "done" || it().status === "dropped", cur: cursor() === it().issueId }} data-nav={it().issueId}>
              <button class="trow" onClick={() => openIssue(it().issueId)}>
                <span class="key">{it().key}</span>
                <span class="summary" title={it().summary}>
                  {it().summary}
                </span>
                <Show when={it().carried > 0}>
                  <span class="note carried" title={`Carried over ${it().carried} day(s)`}>
                    ↻{it().carried}
                  </span>
                </Show>
                <StatusPill status={it().status} />
              </button>
              <button class="ghost iconbtn small" title={it().slot === "must" ? "Make stretch" : "Make must"} onClick={() => move(it(), it().slot === "must" ? "stretch" : "must")}>
                {it().slot === "must" ? "↓" : "↑"}
              </button>
              <button class="ghost iconbtn small" title="Take off Today" aria-label="Take off Today" onClick={() => planToggle(it().issueId)}>
                ×
              </button>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}

export function TaskList(props: { items: Issue[]; showProject?: boolean; steps?: boolean; close?: boolean; note?: (i: Issue) => string }) {
  return (
    <ul class="tlist">
      <For each={props.items}>
        {(i) => (
          <li class={{ cur: cursor() === i.id }} data-nav={i.id}>
            <button class="trow" onClick={() => openIssue(i.id)}>
              <TypeIcon type={i.type} />
              <span class="key">{i.key}</span>
              <span class="summary" title={i.summary}>
                {i.summary}
              </span>
              <Show when={props.note}>{(n) => <span class="note muted small">{n()(i)}</span>}</Show>
              <Show when={props.showProject !== false}>
                <ProjectName id={i.projectId} />
              </Show>
            </button>
            <Show when={props.close && readyToClose(i)}>
              <button class="ghost small" title="Every check has evidence: mark it Done" aria-label={`Close ${i.key}`} onClick={() => closeTask(i)}>
                Close
              </button>
            </Show>
            <Show when={props.steps}>
              <Step issue={i} />
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Ideas (Spark) and the Shelf (paused, abandoned, retired). */
export function ProjectShelf(props: { kind: "ideas" | "shelf" }) {
  const list = () =>
    projects().filter((p) => (props.kind === "ideas" ? p.stage === "spark" : ["paused", "abandoned", "retired"].includes(p.stage)));
  return (
    <div class="home">
      <section class="box">
        <header>
          <h2>{props.kind === "ideas" ? "Ideas" : "Shelf"}</h2>
          <span class="muted small">
            {props.kind === "ideas"
              ? "Sparks: one line is enough. Start exploring when one won't leave you alone."
              : "Paused, abandoned and retired projects, with the note that makes them revivable."}
          </span>
          <span class="spacer" />
          <Show when={props.kind === "ideas"}>
            <button onClick={() => setOverlay({ kind: "newProject", stage: "spark" })}>
              <Icon name="plus" /> Capture an idea
            </button>
          </Show>
        </header>
        <Show when={list().length} fallback={<p class="muted">Empty.</p>}>
          <ul class="shelf">
            <For each={list()}>
              {(p) => (
                <li class={{ cur: cursor() === `p:${p.id}` }} data-nav={`p:${p.id}`}>
                  <div class="row1">
                    <button class="link" onClick={() => openProject(p.id, "about")}>
                      <b>{p.name}</b>
                    </button>
                    <StagePill stage={p.stage} />
                    <span class="muted small">
                      {STAGE_LABEL[p.stage]} {relDay(p.stageAt, today())}
                      <Show when={p.wakeOn}>{(w) => <> · wakes {relDay(w(), today())}</>}</Show>
                    </span>
                    <span class="spacer" />
                    <button class="ghost" onClick={() => setOverlay({ kind: "stage", projectId: p.id, stage: p.stage === "spark" ? "exploring" : "building" })}>
                      {p.stage === "spark" ? "Start exploring…" : p.stage === "retired" ? "Reopen…" : "Revive…"}
                    </button>
                  </div>
                  <Show when={p.stageNote || p.brief}>
                    <p class="muted">{p.stageNote || p.brief.split("\n")[0]}</p>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </div>
  );
}
