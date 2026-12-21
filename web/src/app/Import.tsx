import { createSignal, For, onSettled, Show } from "solid-js";
import { importApi } from "../data/backend";
import type { ImportJob, ImportMode, ImportReport, JiraConnection, JiraProject, Mapping } from "../data/importApi";
import { STATUS_LABEL, type Status } from "../data/types";
import { load, openProject, toast } from "./store";

/**
 * Import from Jira Cloud: connect, choose projects, preview (dry run), then
 * import. Pivot only reads from Jira; the promise is enforced in the server's
 * Jira client (GET-only, allowlisted read endpoints) and stated up front.
 */
export function Import() {
  const api = importApi();
  const [conn, setConn] = createSignal<JiraConnection | null>(null);
  const [ready, setReady] = createSignal(false);
  const [projects, setProjects] = createSignal<JiraProject[]>([]);
  const [picked, setPicked] = createSignal<string[]>([]);
  const [jobs, setJobs] = createSignal<ImportJob[]>([]);
  const [job, setJob] = createSignal<ImportJob | null>(null);
  const [preview, setPreview] = createSignal<ImportJob | null>(null);
  const [mode, setMode] = createSignal<ImportMode>("update");
  const [confirming, setConfirming] = createSignal(false);
  const [typed, setTyped] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const guard = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const loadProjects = () =>
    api!.projects().then(
      (ps) => setProjects(ps),
      (e) => fail(e),
    );

  onSettled(() => {
    if (!api) return;
    api.status().then((s) => {
      setConn(s.connection);
      setJobs(s.jobs);
      setReady(true);
      if (s.connection) loadProjects();
      // Pick up a job still running from an earlier visit.
      const live = s.jobs.find((j) => j.status === "queued" || j.status === "running");
      if (live) watch(live.id);
    }, fail);
    return () => clearTimeout(timer);
  });

  /** Poll a job until it finishes. */
  function watch(id: string) {
    clearTimeout(timer);
    const tick = async () => {
      try {
        const j = await api!.job(id);
        setJob(j);
        if (j.status === "queued" || j.status === "running") {
          timer = setTimeout(tick, 2000);
          return;
        }
        if (j.dryRun && j.status === "done") setPreview(j);
        if (!j.dryRun && j.status === "done") toast(`Imported ${j.report?.issues ?? 0} issues from Jira`);
        api!.status().then((s) => setJobs(s.jobs));
      } catch (e) {
        fail(e);
      }
    };
    tick();
  }

  const start = (dryRun: boolean) =>
    guard(async () => {
      if (dryRun) setPreview(null);
      const j = await api!.start(picked(), dryRun, mode(), mode() === "fresh" ? typed() : "");
      setConfirming(false);
      setTyped("");
      setJob(j);
      watch(j.id);
    });

  /** The keys to type back before starting fresh, as the server expects them. */
  const keysText = () => [...picked()].join(", ");
  /** A preview of exactly these projects in this mode, so Import does what it showed. */
  const samePicks = () => {
    const p = preview();
    return !!p && (p.mode ?? "update") === mode() && [...p.projects].sort().join() === [...picked()].sort().join();
  };
  /** Something was imported before, so the mode choice matters. */
  const earlier = () =>
    jobs().some((j) => !j.dryRun && j.status === "done") || !!preview()?.report?.projects?.some((p) => p.existing);
  const pickMode = (m: ImportMode) => {
    setMode(m);
    setConfirming(false);
    setTyped("");
  };
  const running = () => job()?.status === "queued" || job()?.status === "running";

  return (
    <div class="settings import">
      <section class="promise">
        <h2>Read-only, always</h2>
        <p>
          Pivot <b>only reads</b> from Jira. Its Jira client can send nothing but GET requests to a fixed list of read
          endpoints (projects, fields, issue search, comments, boards, sprints); it has no code path that creates,
          edits, transitions, comments on or deletes anything in Jira. Disconnecting only forgets the token here.
        </p>
        <p class="muted small">
          An Atlassian API token acts with your account's permissions. For least privilege, connect with a read-only
          account that can only browse the projects you're importing. Your token is encrypted (AES-256-GCM) before it
          is stored.
        </p>
      </section>

      <Show when={api} fallback={<p>Import runs on the Pivot API. Sign in on a deployed stage to use it.</p>}>
        <Show when={error()}>
          <p class="err" role="alert">
            {error()}
          </p>
        </Show>

        <section>
          <h2>1. Connect Jira Cloud</h2>
          <Show when={ready()} fallback={<p class="muted">Loading…</p>}>
            <Show when={conn()} fallback={<ConnectForm busy={busy()} onConnect={(site, email, token) =>
              guard(async () => {
                setConn(await api!.connect(site, email, token));
                await loadProjects();
              })
            } />}>
              {(c) => (
                <p>
                  Connected to <b>{c().site.replace("https://", "")}</b> as {c().account.displayName ?? c().email}.{" "}
                  <button
                    class="link"
                    disabled={busy() || running()}
                    onClick={() =>
                      guard(async () => {
                        await api!.disconnect();
                        setConn(null);
                        setProjects([]);
                        setPicked([]);
                        setPreview(null);
                      })
                    }
                  >
                    Disconnect
                  </button>
                </p>
              )}
            </Show>
          </Show>
        </section>

        <Show when={conn()}>
          <section>
            <h2>2. Choose projects</h2>
            <Show when={projects().length} fallback={<p class="muted">Reading your Jira projects…</p>}>
              <div class="projlist">
                <For each={projects()}>
                  {(p) => (
                    <label class="check">
                      <input
                        type="checkbox"
                        checked={picked().includes(p.key)}
                        onChange={(e) =>
                          setPicked(e.currentTarget.checked ? [...picked(), p.key] : picked().filter((k) => k !== p.key))
                        }
                      />
                      <b>{p.key}</b> {p.name}
                    </label>
                  )}
                </For>
              </div>
            </Show>
          </section>

          <section>
            <h2>3. Preview, then import</h2>
            <p class="muted">
              First a preview: it reads everything and shows what would change, without writing anything. Import
              unlocks once the preview of these projects finishes.
            </p>
            <Show when={earlier()}>
              <fieldset class="modes">
                <legend>These projects were imported before. This time:</legend>
                <label class="check">
                  <input type="radio" name="mode" checked={mode() === "update"} onChange={() => pickMode("update")} />
                  <span>
                    <b>Update</b> <span class="muted">· adds new Jira issues and refreshes what earlier imports brought
                    in. Everything else stays. Never duplicates.</span>
                  </span>
                </label>
                <label class="check">
                  <input type="radio" name="mode" checked={mode() === "fresh"} onChange={() => pickMode("fresh")} />
                  <span>
                    <b>Start fresh</b> <span class="muted">· deletes what earlier imports brought in from these
                    projects, including anything you added inside them here, then imports again.</span>
                  </span>
                </label>
              </fieldset>
            </Show>
            <div class="row-actions">
              <button
                class={{ ghost: samePicks() }}
                disabled={busy() || running() || !picked().length}
                onClick={() => start(true)}
              >
                {running() && job()?.dryRun ? "Previewing…" : samePicks() ? "Preview again" : "1 · Preview (dry run)"}
              </button>
              <Show
                when={mode() === "fresh"}
                fallback={
                  <button
                    class={{ ghost: !samePicks() }}
                    disabled={busy() || running() || !samePicks()}
                    title={samePicks() ? "" : "Preview these projects first"}
                    onClick={() => start(false)}
                  >
                    {samePicks() ? `2 · Import ${preview()?.report?.issues ?? ""} issues` : "2 · Import"}
                  </button>
                }
              >
                <button
                  class="ghost dangerbtn"
                  disabled={busy() || running() || !samePicks() || confirming()}
                  title={samePicks() ? "" : "Preview starting fresh first"}
                  onClick={() => setConfirming(true)}
                >
                  Delete and re-import…
                </button>
              </Show>
              <span class="muted small stephint" aria-live="polite">
                {!picked().length
                  ? "Choose at least one project above."
                  : running() && job()?.dryRun
                    ? "Previewing. Import unlocks when it finishes."
                    : samePicks()
                      ? "Preview done. Check it below, then import."
                      : preview()
                        ? "The choice changed since the preview. Preview again to unlock import."
                        : "Import unlocks after the preview."}
              </span>
            </div>
            <Show when={confirming() && preview()?.report}>
              {(r) => (
                <div class="box danger confirm" role="alertdialog" aria-label="Confirm starting fresh">
                  <p>
                    <b>This can't be undone.</b> It deletes <Removed r={r() as ImportReport} />, then imports{" "}
                    {r().issues} issues from Jira again.
                  </p>
                  <label class="field">
                    <span>
                      Type <b>{keysText()}</b> to confirm
                    </span>
                    <input
                      value={typed()}
                      onInput={(e) => setTyped(e.currentTarget.value)}
                      autocomplete="off"
                      spellcheck={false}
                    />
                  </label>
                  <div class="row-actions">
                    <button
                      class="dangerbtn"
                      disabled={busy() || typed().trim().toUpperCase() !== keysText().toUpperCase()}
                      onClick={() => start(false)}
                    >
                      Delete and re-import
                    </button>
                    <button class="ghost" onClick={() => (setConfirming(false), setTyped(""))}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </Show>
            <Show when={job()}>{(j) => <Progress job={j()} />}</Show>
            <Show when={job()?.status === "failed" && job()}>
              {(j) => (
                <button class="ghost" disabled={busy()} onClick={() => guard(async () => (await api!.resume(j().id), watch(j().id)))}>
                  Resume where it stopped
                </button>
              )}
            </Show>
            <Show when={job()?.status === "done" && !job()!.dryRun && job()!.report?.projects?.[0]}>
              {(p) => (
                <button
                  onClick={async () => {
                    await load();
                    openProject(p().relayId);
                  }}
                >
                  Open {p().relayKey}
                </button>
              )}
            </Show>
            <Show when={(job()?.status === "done" ? job() : preview())?.report}>
              {(r) => <ReportView report={r() as ImportReport} dry={(job()?.status === "done" ? job() : preview())!.dryRun} />}
            </Show>
          </section>
        </Show>

        <Show when={jobs().length}>
          <section>
            <h2>Recent imports</h2>
            <table class="maptable">
              <tbody>
                <For each={jobs()}>
                  {(j) => (
                    <tr>
                      <td>{new Date(j.createdAt).toLocaleString()}</td>
                      <td>{j.projects.join(", ")}</td>
                      <td>
                        {j.dryRun ? "Preview" : "Import"}
                        {j.mode === "fresh" ? " (start fresh)" : ""}
                      </td>
                      <td>
                        {j.status}
                        <Show when={j.error}> · {j.error}</Show>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </section>
        </Show>
      </Show>
    </div>
  );
}

function ConnectForm(props: { busy: boolean; onConnect: (site: string, email: string, token: string) => void }) {
  let site!: HTMLInputElement;
  let email!: HTMLInputElement;
  let token!: HTMLInputElement;
  return (
    <form
      class="connect"
      onSubmit={(e) => {
        e.preventDefault();
        props.onConnect(site.value, email.value, token.value);
        token.value = "";
      }}
    >
      <label class="field block">
        <span>Jira Cloud site</span>
        <input ref={site} required placeholder="your-team.atlassian.net" autocomplete="off" />
      </label>
      <label class="field">
        <span>Atlassian account email</span>
        <input ref={email} required type="email" autocomplete="username" />
      </label>
      <label class="field">
        <span>
          API token (
          <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noopener noreferrer">
            create one
          </a>
          )
        </span>
        <input ref={token} required type="password" autocomplete="off" />
      </label>
      <div class="field block">
        <button type="submit" disabled={props.busy}>
          {props.busy ? "Checking…" : "Connect (read-only)"}
        </button>
      </div>
    </form>
  );
}

const PHASE: Record<ImportJob["phase"], string> = {
  setup: "Reading projects, fields and sprints",
  issues: "Reading issues",
  links: "Linking parents and issues",
  done: "Finished",
};

function Progress(props: { job: ImportJob }) {
  const r = () => props.job.report ?? {};
  return (
    <p class={{ progress: true, err: props.job.status === "failed" }} aria-live="polite">
      <b>{props.job.dryRun ? "Preview" : "Import"}:</b>{" "}
      {props.job.status === "failed"
        ? `stopped: ${props.job.error}`
        : props.job.status === "queued"
          ? "queued…"
          : props.job.status === "done"
            ? "done."
            : `${PHASE[props.job.phase]}… ${r().issues ?? 0} issues so far`}
    </p>
  );
}

function ReportView(props: { report: ImportReport; dry: boolean }) {
  const r = () => props.report;
  const users = () => Object.values(r().users ?? {});
  const verb = () => (props.dry ? "would" : "did");
  return (
    <div class="report">
      <h3>{props.dry ? "Preview: nothing has been written yet" : "Imported"}</h3>
      <Show when={r().removed}>
        <p class="err">
          Starting fresh {props.dry ? "deletes" : "deleted"} <Removed r={r()} /> first.
        </p>
      </Show>
      <ul class="counts">
        <li>
          <b>{r().issues}</b> issues ({Object.entries(r().kinds ?? {}).map(([k, n]) => `${n} ${k}`).join(", ")})
        </li>
        <li>
          <b>{r().comments}</b> comments, with original author and time
        </li>
        <li>
          <b>{r().sprints}</b> sprints
        </li>
        <li>
          <b>{users().filter((u) => u.matched).length}</b> people matched to members by email,{" "}
          <b>{users().filter((u) => !u.matched).length}</b> {verb()} become placeholder members
        </li>
        <li>
          <b>{r().parentsKept}</b> parent links kept, <b>{r().parentsDropped}</b> dropped. Epics became projects; stories with children became tracks
          <Show when={r().parentsMissing}>, {r().parentsMissing} parents outside the imported projects</Show>
        </li>
        <li>
          <b>{r().links}</b> issue links
          <Show when={!props.dry}> ({r().linksCreated} between imported issues)</Show>
        </li>
        <li>
          <b>{r().attachments}</b> attachments not imported (counted on each issue, which links back to Jira)
        </li>
      </ul>
      <For each={r().projects ?? []}>
        {(p) => (
          <p class="small">
            Jira <b>{p.jiraKey}</b> → Pivot <b>{p.relayKey}</b> ({p.existing ? "updates the earlier import" : "new project"}),{" "}
            {p.issues} issues. Old keys stay on each issue as a link to Jira.
          </p>
        )}
      </For>
      <div class="maps">
        <MapTable title="Issue types" map={r().types} label={(v) => v} />
        <MapTable title="Statuses" map={r().statuses} label={(v) => STATUS_LABEL[v as Status] ?? v} />
        <MapTable title="Priorities" map={r().priorities} label={(v) => v[0].toUpperCase() + v.slice(1)} />
      </div>
      <Show when={r().warningCount}>
        <details>
          <summary>
            {r().warningCount} warning{r().warningCount === 1 ? "" : "s"}
          </summary>
          <ul class="small">
            <For each={r().warnings}>{(w) => <li>{w}</li>}</For>
            <Show when={r().warningCount > r().warnings.length}>
              <li class="muted">…and {r().warningCount - r().warnings.length} more</li>
            </Show>
          </ul>
        </details>
      </Show>
    </div>
  );
}

/** What starting fresh deletes, in words. */
function Removed(props: { r: ImportReport }) {
  const n = () => props.r.removed!;
  const s = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return (
    <>
      {s(n().projects, "project", "projects")}, {s(n().tracks, "track", "tracks")}, {s(n().tasks, "task", "tasks")} and{" "}
      {s(n().comments, "comment", "comments")}
      <Show when={n().madeHere}>
        {" "}
        (<b>{s(n().madeHere, "task", "tasks")} you added in Pivot</b>)
      </Show>
    </>
  );
}

function MapTable(props: { title: string; map?: Record<string, Mapping>; label: (v: string) => string }) {
  return (
    <table class="maptable">
      <thead>
        <tr>
          <th>{props.title} in Jira</th>
          <th>In Pivot</th>
          <th>Issues</th>
        </tr>
      </thead>
      <tbody>
        <For each={Object.entries(props.map ?? {})}>
          {([from, m]) => (
            <tr>
              <td>{from}</td>
              <td>{props.label(m.to)}</td>
              <td>{m.count}</td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}
