import { createSignal, For, Show } from "solid-js";
import { trackerApi } from "../data/backend";
import { importIssues, type IssuePage, type LinearTeam, type Tracker } from "../data/importApi";
import { openProject, refresh, toast } from "./store";

const NAME = { github: "GitHub", linear: "Linear" };

/**
 * A one-time import of a GitHub repository's or a Linear team's issues. The
 * server brings in a page per request, so this tab asks until there are no
 * more. The token stays in its field and goes with each request.
 */
export function TrackerImport(props: { tracker: Tracker }) {
  const api = trackerApi();
  const tracker = props.tracker;
  const [token, setToken] = createSignal("");
  const [from, setFrom] = createSignal("");
  const [teams, setTeams] = createSignal<LinearTeam[]>([]);
  const [closed, setClosed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [sofar, setSofar] = createSignal<IssuePage | null>(null);
  const [error, setError] = createSignal("");

  const guard = async (f: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const showTeams = () =>
    guard(async () => {
      const found = await api!.teams(token());
      setTeams(found);
      setFrom(found[0]?.id ?? "");
      if (!found.length) throw new Error("This key sees no teams.");
    });

  const start = () =>
    guard(async () => {
      setSofar(null);
      let some = false;
      try {
        const all = await importIssues(api!, { tracker, token: token(), from: from(), closed: closed() }, (p) => {
          some ||= p.added > 0;
          setSofar(p);
        });
        toast(all.added ? `Added ${tasks(all.added)} from ${NAME[tracker]}` : `Nothing new from ${NAME[tracker]}`);
      } finally {
        // Also what came in before it failed.
        if (some) await refresh();
      }
    });

  const linear = tracker === "linear";
  const ready = () => !!from().trim() && (!linear || teams().length > 0);

  return (
    <>
      <section class="promise">
        <h2>Read-only, one time</h2>
        <p>
          Stephen <b>only reads</b> from {NAME[tracker]}. Issues become tasks in a project of their own. Import again to add
          new ones: tasks that are here already stay as they are, and nothing comes in twice.
        </p>
        <p class="muted small">
          Title, text, labels{linear ? ", priority" : ""} and state come along. Comments, people and attachments don't; each task links back.
          Your {linear ? "key" : "token"} is used for this import and not stored.
        </p>
      </section>

      <Show when={api} fallback={<p>Import runs on the Stephen API. Sign in on a deployed stage to use it.</p>}>
        <Show when={error()}>
          <p class="err" role="alert">
            {error()}
            <Show when={sofar()?.added}>. {tasks(sofar()!.added)} came in before that. Import again to go on.</Show>
          </p>
        </Show>
        <form
          class="connect"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy()) void (linear && !teams().length ? showTeams() : start());
          }}
        >
          <Show when={!linear}>
            <label class="field block">
              <span>Repository</span>
              <input required placeholder="owner/name" autocomplete="off" autocapitalize="off" spellcheck={false} value={from()} onInput={(e) => setFrom(e.currentTarget.value)} />
            </label>
          </Show>
          <label class="field block">
            <span>
              {linear ? "Personal API key" : "Token, for a private repository"} (
              <a
                href={linear ? "https://linear.app/settings/account/security" : "https://github.com/settings/personal-access-tokens/new"}
                target="_blank"
                rel="noopener noreferrer"
              >
                create one
              </a>
              {linear ? "" : " with Issues: read"})
            </span>
            <input
              required={linear}
              type="password"
              autocomplete="off"
              value={token()}
              onInput={(e) => {
                setToken(e.currentTarget.value);
                setTeams([]);
              }}
            />
          </label>
          <Show when={teams().length}>
            <label class="field block">
              <span>Team</span>
              <select value={from()} onChange={(e) => setFrom(e.currentTarget.value)}>
                <For each={teams()}>
                  {(t) => (
                    <option value={t.id}>
                      {t.key} · {t.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
          <label class="check block">
            <input type="checkbox" checked={closed()} onChange={(e) => setClosed(e.currentTarget.checked)} /> Closed issues too
          </label>
          <Show when={!linear}>
            <p class="muted small block">
              Issues opened by people outside the repository land in Later, so no agent works on a stranger's words before you've
              read them.
            </p>
          </Show>
          <div class="field block">
            <button type="submit" disabled={busy() || (linear && !teams().length ? !token().trim() : !ready())}>
              {busy() ? "Reading…" : linear && !teams().length ? "Show teams" : "Import issues"}
            </button>
          </div>
        </form>
        <Show when={!error() && sofar()}>
          {(p) => (
            <div aria-live="polite">
              <p>
                <Show when={p().found} fallback={busy() ? "Reading…" : `No ${closed() ? "" : "open "}issues there.`}>
                  {busy() ? "So far: " : ""}
                  {tasks(p().added)} added{p().found > p().added ? `, ${p().found - p().added} here already` : ""}.
                </Show>
              </p>
              <Show when={!busy() && p().project}>
                {(x) => (
                  <button onClick={() => openProject(x().id)}>
                    Open {x().name}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Show>
      </Show>
    </>
  );
}

const tasks = (n: number) => `${n} task${n === 1 ? "" : "s"}`;
