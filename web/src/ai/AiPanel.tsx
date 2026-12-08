import { createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { PRIORITIES, type IssuePatch, type IssueType, type Priority } from "../data/types";
import { MOD, TypeIcon } from "../app/bits";
import { createIssue, db, deleteIssue, openIssue, pushUndo, setOverlay, setView, updateIssue } from "../app/store";
import { actual, ask, estimate, intake, pickParent, prefLabel, SAMPLE_NOTES, type PrefUse, type Answer, type Edit, type Proposal } from "./fake";
import { cost, DEFAULT_MODEL, MODELS, money, tokens, type Usage } from "./models";

type Mode = "ask" | "intake";
interface Receipt {
  model: string;
  usage: Usage;
  est: number;
  actual: number;
  ms: number;
  sources: string[];
  prefs: PrefUse[];
}

const [modelId, setModelIdRaw] = createSignal(localStorage.getItem("lr.model") ?? DEFAULT_MODEL);
const setModelId = (id: string) => (localStorage.setItem("lr.model", id), setModelIdRaw(id));

/** AI panel: estimate → run → result with sources, diff, apply, undo, receipt. */
export default function AiPanel(props: { mode: Mode; text: string }) {
  const [mode, setMode] = createSignal<Mode>(() => props.mode);
  const [text, setText] = createSignal(() => props.text);
  const [phase, setPhase] = createSignal<"input" | "running" | "result" | "applied">("input");
  const [answer, setAnswer] = createSignal<Answer>();
  const [props_, setProposals] = createSignal<Proposal[]>([]);
  const [edits, setEdits] = createSignal<Edit[]>([]);
  const [receipt, setReceipt] = createSignal<Receipt>();
  const [applied, setApplied] = createSignal<string>("");
  let undoApply: (() => void) | undefined;
  const [canUndo, setCanUndo] = createSignal(false);
  let ta!: HTMLTextAreaElement;
  onSettled(() => ta.focus());

  const model = () => MODELS.find((m) => m.id === modelId()) ?? MODELS[0];
  const est = createMemo(() => estimate(mode(), text(), db));
  const estCost = () => cost(model(), est());
  const close = () => setOverlay(null);

  function run() {
    if (!text().trim() || phase() === "running") return;
    setPhase("running");
    const t0 = performance.now();
    const m = model();
    const e = est();
    // Simulated model latency; the real call streams.
    setTimeout(
      () => {
        const u = actual(e, text() + m.id);
        let sources: string[] = [];
        let prefs: PrefUse[] = [];
        if (mode() === "ask") {
          const a = ask(text(), db);
          setAnswer(a);
          sources = a.sources;
          prefs = a.prefs;
        } else {
          const r = intake(text(), db);
          prefs = r.prefs;
          setProposals(r.proposals);
          setEdits(r.edits);
          sources = r.proposals.flatMap((p) => (p.dupOf ? [p.dupOf] : [])).concat(r.edits.map((x) => x.issueId));
        }
        setReceipt({ model: m.name, usage: u, est: cost(m, e), actual: cost(m, u), ms: performance.now() - t0, sources, prefs });
        setPhase("result");
      },
      mode() === "ask" ? 650 : 1100,
    );
  }

  function apply() {
    const created: { id: string; key: string }[] = [];
    const reverts: { id: string; prev: IssuePatch }[] = [];
    for (const p of props_().filter((x) => x.include)) {
      const i = createIssue(
        {
          summary: p.summary,
          type: p.type,
          priority: p.priority,
          parentId: p.parentId,
          assigneeId: p.assigneeId,
          points: p.points,
          labels: p.labels,
          sprintId: null,
          description: `Created by AI intake from:\n> ${p.source}`,
        },
        { undo: false },
      );
      if (i) created.push({ id: i.id, key: i.key });
    }
    for (const e of edits().filter((x) => x.include)) {
      const cur = db.issues[e.issueId];
      reverts.push({
        id: e.issueId,
        prev: Object.fromEntries(Object.keys(e.patch).map((k) => [k, cur[k as keyof typeof cur]])) as IssuePatch,
      });
      updateIssue(e.issueId, e.patch, { undo: false });
    }
    const keys = created.map((c) => c.key);
    const summary = [
      keys.length ? `created ${keys.join(", ")}` : "",
      reverts.length ? `updated ${reverts.map((r) => db.issues[r.id].key).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    setApplied(summary || "nothing selected");
    setPhase("applied");
    undoApply = () => {
      created.forEach((c) => deleteIssue(c.id, { undo: false }));
      reverts.forEach((r) => updateIssue(r.id, r.prev, { undo: false }));
      setApplied(`Undone (${summary})`);
      undoApply = undefined;
      setCanUndo(false);
    };
    setCanUndo(true);
    pushUndo(`AI intake: ${summary}`, () => undoApply?.(), true);
  }

  const patchP = (tmp: string, patch: Partial<Proposal>) =>
    setProposals((ps) => ps.map((p) => (p.tmp === tmp ? { ...p, ...patch } : p)));
  const nSelected = () => props_().filter((p) => p.include).length + edits().filter((e) => e.include).length;

  const Cite = (p: { id: string }) => (
    <button
      class="cite"
      onClick={() => {
        close();
        openIssue(p.id);
      }}
    >
      {db.issues[p.id]?.key ?? "?"}
    </button>
  );

  return (
    <div class="backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        class="modal ai"
        role="dialog"
        aria-label="AI"
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.stopPropagation(), close());
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (phase() === "input") run();
            else if (phase() === "result" && mode() === "intake") apply();
          }
        }}
      >
        <header>
          <div class="seg">
            <button class={{ on: mode() === "ask" }} onClick={() => (setMode("ask"), setPhase("input"))}>
              Ask
            </button>
            <button class={{ on: mode() === "intake" }} onClick={() => (setMode("intake"), setPhase("input"))}>
              Turn into tickets
            </button>
          </div>
          <span class="spacer" />
          <label class="model">
            <select value={modelId()} onChange={(e) => setModelId(e.currentTarget.value)}>
              <For each={MODELS}>{(m) => <option value={m.id}>{m.name}</option>}</For>
            </select>
            <span class="muted small" title={model().note}>
              ${model().input} in · ${model().output} out · ${model().cached} cached /M tok
            </span>
          </label>
        </header>

        <textarea
          ref={ta}
          rows={mode() === "intake" ? 7 : 2}
          value={text()}
          placeholder={
            mode() === "ask"
              ? "Ask about this project, e.g. “what should I work on next?”, “what's at risk this sprint?”"
              : "Paste meeting notes, an email, a bug report or a Slack thread…"
          }
          onInput={(e) => {
            setText(e.currentTarget.value);
            if (phase() !== "running") setPhase("input");
          }}
        />

        <div class="estimate">
          <Show when={mode() === "intake" && !text()}>
            <button class="ghost small" onClick={() => (setText(SAMPLE_NOTES), ta.focus())}>
              Use sample meeting notes
            </button>
          </Show>
          <span class="spacer" />
          <span class="muted small" title="Estimated before running. Project context is prompt-cached.">
            Est. {tokens(est().input)} in + {tokens(est().cached)} cached + ~{tokens(est().output)} out ≈{" "}
            <b>{money(estCost())}</b>
          </span>
          <button onClick={run} disabled={!text().trim() || phase() === "running"}>
            {phase() === "running" ? "Running…" : `Run  ${MOD}⏎`}
          </button>
        </div>

        <Switch>
          <Match when={phase() === "running"}>
            <div class="thinking">
              <span class="dot" />
              <span class="dot" />
              <span class="dot" />
              <span class="muted small">{model().name} is reading {Object.keys(db.issues).length} issues (cached)…</span>
            </div>
          </Match>
          <Match when={(phase() === "result" || phase() === "applied") && mode() === "ask" && answer()}>
            {(a) => (
              <div class="answer">
                <p>
                  <For each={a().segs}>{(s) => ("cite" in s ? <Cite id={s.cite} /> : s.t)}</For>
                </p>
                <Show when={a().sources.length}>
                  <h4>Sources</h4>
                  <ul class="sources">
                    <For each={a().sources}>
                      {(id) => (
                        <li>
                          <Cite id={id} /> {db.issues[id]?.summary}
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </div>
            )}
          </Match>
          <Match when={(phase() === "result" || phase() === "applied") && mode() === "intake"}>
            <div class="diff">
              <h4>
                Proposed changes <span class="muted small">review, edit, then apply</span>
              </h4>
              <ul>
                <For each={props_()}>
                  {(p) => (
                    <li class={{ add: true, off: !p.include }}>
                      <span class="sign">+</span>
                      <input
                        type="checkbox"
                        checked={p.include}
                        disabled={phase() === "applied"}
                        onChange={(e) => patchP(p.tmp, { include: e.currentTarget.checked })}
                      />
                      <TypeIcon type={p.type} />
                      <select
                        value={p.type}
                        disabled={phase() === "applied"}
                        onChange={(e) => {
                          const type = e.currentTarget.value as IssueType;
                          patchP(p.tmp, { type, parentId: pickParent(type, p.epicId, p.summary, db.issues) });
                        }}
                      >
                        <option value="story">Story</option>
                        <option value="task">Task</option>
                        <option value="bug">Bug</option>
                      </select>
                      <input
                        class="grow"
                        value={p.summary}
                        disabled={phase() === "applied"}
                        onChange={(e) => patchP(p.tmp, { summary: e.currentTarget.value })}
                      />
                      <select
                        value={p.priority}
                        disabled={phase() === "applied"}
                        onChange={(e) => patchP(p.tmp, { priority: e.currentTarget.value as Priority })}
                      >
                        <For each={PRIORITIES}>{(x) => <option value={x}>{x}</option>}</For>
                      </select>
                      <div class="meta muted small">
                        {p.parentId ? `Parent: ${db.issues[p.parentId]?.key} ${db.issues[p.parentId]?.summary}` : "No parent"} · {p.points ?? "?"} pts ·{" "}
                        {p.assigneeId ? db.users[p.assigneeId]?.name : "Unassigned"} · Backlog
                        <Show when={p.dupOf}>
                          {(d) => (
                            <span class="warn">
                              {" "}
                              · Possible duplicate of <Cite id={d()} />
                            </span>
                          )}
                        </Show>
                        <For each={p.why}>{(w) => <div class="why">↳ {w}</div>}</For>
                        <div class="from">from: “{p.source}”</div>
                      </div>
                    </li>
                  )}
                </For>
                <For each={edits()}>
                  {(e) => {
                    const cur = db.issues[e.issueId];
                    return (
                      <li class={{ mod: true, off: !e.include }}>
                        <span class="sign">~</span>
                        <input
                          type="checkbox"
                          checked={e.include}
                          disabled={phase() === "applied"}
                          onChange={(ev) =>
                            setEdits((es) => es.map((x) => (x === e ? { ...x, include: ev.currentTarget.checked } : x)))
                          }
                        />
                        <Cite id={e.issueId} />
                        <span class="grow">
                          <For each={Object.entries(e.patch)}>
                            {([k, v]) => (
                              <span>
                                {k}: <del>{String(cur?.[k as keyof typeof cur] ?? "–")}</del> → <ins>{String(v)}</ins>{" "}
                              </span>
                            )}
                          </For>
                        </span>
                        <div class="meta muted small from">from: “{e.reason}”</div>
                      </li>
                    );
                  }}
                </For>
              </ul>
              <Show
                when={phase() === "result"}
                fallback={
                  <div class="applied">
                    <span>✓ {applied()}</span>
                    <span class="spacer" />
                    <Show when={canUndo()}>
                      <button class="ghost" onClick={() => undoApply?.()}>
                        Undo
                      </button>
                    </Show>
                    <button onClick={close}>Done</button>
                  </div>
                }
              >
                <div class="applied">
                  <span class="spacer" />
                  <button class="ghost" onClick={() => setPhase("input")}>
                    Discard
                  </button>
                  <button disabled={!nSelected()} onClick={apply}>
                    Apply {nSelected()} change{nSelected() === 1 ? "" : "s"} {MOD}⏎
                  </button>
                </div>
              </Show>
            </div>
          </Match>
        </Switch>

        <Show when={receipt() && phase() !== "input" && phase() !== "running" && receipt()}>
          {(r) => (
            <footer class="receipt">
              <b>Receipt</b> · {r().model} · {r().usage.input.toLocaleString()} in · {r().usage.cached.toLocaleString()}{" "}
              cached · {r().usage.output.toLocaleString()} out · <b>{money(r().actual)}</b>{" "}
              <span class="muted">(est. {money(r().est)})</span> · {(r().ms / 1000).toFixed(1)}s ·{" "}
              {r().sources.length} source{r().sources.length === 1 ? "" : "s"}
              <div class="prefsused">
                <b>Preferences used:</b>{" "}
                <Show when={r().prefs.length} fallback={<span class="muted">none matched</span>}>
                  <For each={r().prefs}>
                    {(u, k) => (
                      <span title={u.quote}>
                        {k() ? "; " : ""}
                        {prefLabel(u, db)} (“{u.quote}”)
                      </span>
                    )}
                  </For>
                </Show>{" "}
                <button class="link" onClick={() => (close(), setView("settings"))}>
                  Edit yours
                </button>
              </div>
            </footer>
          )}
        </Show>
      </div>
    </div>
  );
}
