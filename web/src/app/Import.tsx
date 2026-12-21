import { createSignal, For, onSettled, Show } from "solid-js";
import { importApi } from "../data/backend";
import type { ImportJob, ImportReport, JiraConnection, JiraProject, Mapping } from "../data/importApi";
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
      const j = await api!.start(picked(), dryRun);
      setJob(j);
      watch(j.id);
    });

  const samePicks = () => {
    const p = preview();
    return !!p && [...p.projects].sort().join() === [...picked()].sort().join();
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
              The preview reads everything and shows what would change, without writing anything. Running the import
              again later updates what it brought in; it never duplicates.
            </p>
            <div class="row-actions">
              <button disabled={busy() || running() || !picked().length} onClick={() => start(true)}>
                Preview (dry run)
              </button>
              <button
                class="ghost"
                disabled={busy() || running() || !samePicks()}
                title={samePicks() ? "" : "Preview these projects first"}
                onClick={() => start(false)}
              >
                Import {preview()?.report?.issues ?? ""} issues
              </button>
            </div>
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
                      <td>{j.dryRun ? "Preview" : "Import"}</td>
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
      class="fields"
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
