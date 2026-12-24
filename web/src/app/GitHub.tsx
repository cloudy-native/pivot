import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
import type { GitHubConnection } from "../data/types";
import { isGitHubPage } from "../routeKey";
import { relTime } from "./bits";
import { reread } from "./reread";
import { repo, toast } from "./store";

type State = "loading" | "unavailable" | "off" | "busy" | GitHubConnection;

/** What GitHub sent back, read before the address changes to that of Settings. Used once. */
let back = isGitHubPage() ? new URLSearchParams(location.search) : null;

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settings: connect GitHub, so tasks show how their pull requests stand. */
export function GitHub() {
  const api = repo.github;
  const [state, setState] = createSignal<State>("loading");
  const [forOrg, setForOrg] = createSignal(false);
  const [org, setOrg] = createSignal("");
  const [login, setLogin] = createSignal("");
  let section!: HTMLElement;

  const show = () =>
    api!.status().then(
      (s) => setState(s.available ? (s.connection ?? "off") : "unavailable"),
      () => setState("unavailable"),
    );
  /** Do it, then show how things stand, whichever way it went. */
  const run = (what: string, work: () => Promise<unknown>) => {
    setState("busy");
    void work()
      .catch((e) => toast(`Couldn't ${what}: ${said(e)}`, undefined, true))
      .then(show);
  };

  if (api)
    reread(
      api.status,
      (s) => setState(s.available ? (s.connection ?? "off") : "unavailable"),
      // This page is asking already, or just about to.
      { unless: () => typeof state() === "string" && ["loading", "busy"].includes(state() as string) },
    );
  onSettled(() => {
    if (!api) return;
    if (!back) return void show();
    const [code, state] = [back.get("code"), back.get("state")];
    back = null;
    section.scrollIntoView({ block: "start" });
    if (code && state) run("connect GitHub", async () => location.assign((await api.registered(code, state)).install));
    else run("read GitHub", () => api.refresh("now"));
  });

  const connect = () =>
    run("connect GitHub", async () => {
      const { url, manifest } = await api!.connect(forOrg() ? { org: org().trim(), login: login().trim() } : {});
      // GitHub takes the form only as a post from the browser.
      const form = document.createElement("form");
      form.method = "post";
      form.action = url;
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = "manifest";
      field.value = JSON.stringify(manifest);
      form.append(field);
      document.body.append(form);
      form.submit();
    });
  const connection = () => {
    const s = state();
    return typeof s === "object" ? s : null;
  };
  const disconnect = (c: GitHubConnection) => {
    if (!confirm("Disconnect GitHub? Links stay on their tasks, without their status.")) return;
    run("disconnect GitHub", async () => {
      await api!.disconnect();
      toast(`Disconnected. To remove the app too, delete ${c.slug} on GitHub.`);
    });
  };

  return (
    <section id="github" ref={section}>
      <h2>GitHub</h2>
      <p class="muted">
        See on each task whether its pull requests are open, merged or failing their checks. A pull request with a task's
        key in its title or branch links itself, and the task moves to Verify when its last one merges. Stephen only reads, and
        can't change anything on GitHub.
      </p>
      <Show when={api} fallback={<p class="muted small">GitHub needs the online version.</p>}>
        <Switch>
          <Match when={state() === "unavailable"}>
            <p class="small">GitHub can't be reached from this Stephen right now.</p>
          </Match>
          <Match when={state() === "off"}>
            <p class="small">
              GitHub asks you twice: to create an app that only you can use, and to choose the repositories it may read.
            </p>
            <Show when={forOrg()}>
              <div class="inlineform">
                <input aria-label="Organization on GitHub" placeholder="Organization, e.g. acme" value={org()} onInput={(e) => setOrg(e.currentTarget.value)} />
                <input aria-label="Your GitHub username" placeholder="Your GitHub username" value={login()} onInput={(e) => setLogin(e.currentTarget.value)} />
              </div>
            </Show>
            <div class="inlineform">
              <button disabled={forOrg() && !(org().trim() && login().trim())} onClick={connect}>
                Connect GitHub
              </button>
              <button class="link" onClick={() => setForOrg(!forOrg())}>
                {forOrg() ? "My repositories are in my own account" : "My repositories are in an organization"}
              </button>
            </div>
          </Match>
          <Match when={connection()}>
            {(c) => (
              <>
                <Show when={c().error}>{(e) => <p class="small error">{e()}</p>}</Show>
                <Show
                  when={c().installed || c().error}
                  fallback={
                    <p class="small">
                      <b>One step left:</b>{" "}
                      <a href={`https://github.com/apps/${c().slug}/installations/new`}>choose the repositories it may read</a>.
                    </p>
                  }
                >
                  <p class="small">
                    <b>Connected to {c().owner}.</b>{" "}
                    <Show when={c().repos} fallback="No project has a GitHub repository yet: add it under Places in a project's Project tab.">
                      {c().repos} {c().repos === 1 ? "repository" : "repositories"} in your projects
                      <Show when={c().readAt}>{(at) => <>, read {relTime(at())}</>}</Show>.
                    </Show>
                  </p>
                </Show>
                <div class="inlineform">
                  <button class="ghost" onClick={() => run("read GitHub", () => api!.refresh("now"))}>
                    Read now
                  </button>
                  <button class="ghost" onClick={() => disconnect(c())}>
                    Disconnect
                  </button>
                </div>
              </>
            )}
          </Match>
        </Switch>
      </Show>
    </section>
  );
}
