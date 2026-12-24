import { createSignal, flush, For, Match, onSettled, Show, Switch } from "solid-js";
import VERSION from "../../../VERSION?raw";
import { PERSONAS, type PersonaId } from "../data/personas";
import { pushState, turnOff, turnOn, type PushState } from "../data/push";
import type { Token } from "../data/types";
import { RELEASES_URL } from "../links";
import { setTheme, theme, THEMES } from "../theme";
import { CopyBlock } from "./bits";
import { ExportButtons } from "./Export";
import { GitHub } from "./GitHub";
import { animateHistory } from "./motion";
import { reread } from "./reread";
import { me, pending, repo, toast, updateProfile } from "./store";

/**
 * Your preferences, your time zone (what "today" means), and the tokens
 * your agents use to reach Stephen over MCP.
 */
export function Settings() {
  const persona = () => PERSONAS.find((p) => p.id === me()?.persona);
  const save = (field: "priorities" | "workStyle", el: HTMLTextAreaElement) => {
    const v = el.value.trim();
    if (v !== (me()?.[field] ?? "")) updateProfile({ [field]: v });
  };
  let styleEl!: HTMLTextAreaElement;
  
  return (
    <div class="settings">
      <section>
        <h2>Appearance</h2>
        <p class="muted">System follows your device's light or dark setting. Saved on this device.</p>
        <div class="seg themes" role="group" aria-label="Theme">
          <For each={THEMES}>
            {(t) => (
              <button class={{ on: theme() === t }} aria-pressed={theme() === t ? "true" : "false"} onClick={() => setTheme(t)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            )}
          </For>
        </div>
      </section>
      <section>
        <h2>How you work</h2>
        <p class="muted">
          Your agents read these (MCP checkin and standup) when they suggest what to work on next. Changes save when
          you leave a field.
        </p>
        <label class="field block">
          <span>Persona</span>
          <select
            value={me()?.persona ?? ""}
            onChange={(e) => updateProfile({ persona: (e.currentTarget.value || null) as PersonaId | null })}
          >
            <option value="">None</option>
            <For each={PERSONAS}>{(p) => <option value={p.id}>{p.name}</option>}</For>
          </select>
        </label>
        <Show when={persona()}>
          {(p) => (
            <p class="muted small">
              {p().blurb}{" "}
              <Show when={!me()?.workStyle}>
                <button
                  class="link"
                  onClick={() => {
                    styleEl.value = p().starter;
                    save("workStyle", styleEl);
                    styleEl.focus();
                  }}
                >
                  Use its starter work style
                </button>
              </Show>
            </p>
          )}
        </Show>
        <label class="field block">
          <span>Priorities</span>
          <textarea
            rows={3}
            maxlength={4000}
            value={me()?.priorities ?? ""}
            placeholder="What matters most right now, e.g. “Guest checkout launch first; no new scope in payments until the cut-over.”"
            onBlur={(e) => save("priorities", e.currentTarget)}
          />
        </label>
        <label class="field block">
          <span>Work style</span>
          <textarea
            ref={styleEl}
            rows={4}
            maxlength={4000}
            value={me()?.workStyle ?? ""}
            placeholder={persona()?.starter ?? "What you like to take on and how, e.g. “Frontend and design work; afternoons for reviews.”"}
            onBlur={(e) => save("workStyle", e.currentTarget)}
          />
        </label>
        <p class="muted small">{pending() ? "Saving…" : "Saved"}</p>
      </section>
      <section>
        <h2>Time zone</h2>
        <p class="muted">Decides when “today” starts: Today’s plan, carry-over and idle days.</p>
        <label class="field">
          <span>Time zone</span>
          <select value={me()?.timeZone ?? "UTC"} onChange={(e) => updateProfile({ timeZone: e.currentTarget.value })}>
            <For each={ZONES()}>{(z) => <option value={z}>{z}</option>}</For>
          </select>
        </label>
        <Show when={me()?.timeZone !== browserZone}>
          <button class="link" onClick={() => updateProfile({ timeZone: browserZone })}>
            Use this device’s zone ({browserZone})
          </button>
        </Show>
      </section>
      <Notifications />
      <GitHub />
      <Agents />
      <section>
        <h2>Export</h2>
        <p class="muted">
          Every project, task, note, link, place, artifact, session and history entry. JSON has everything, CSV opens
          in a spreadsheet. Tokens and Jira credentials are never included. One project exports from its Project tab.
        </p>
        <ExportButtons />
      </section>
      <p class="muted small">
        Stephen {VERSION.trim()} ·{" "}
        <a href={RELEASES_URL} target="_blank" rel="noopener">
          Release notes
        </a>
      </p>
    </div>
  );
}

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ZONES = () => {
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  const z = new Set(["UTC", browserZone, me()?.timeZone ?? "UTC", ...all]);
  return [...z];
};

/** Push notifications on this device when an agent hands you a step. */
function Notifications() {
  const api = repo.push;
  const [state, setState] = createSignal<PushState | "busy">("busy");
  const settle = (p: Promise<PushState>) => {
    setState("busy");
    p.then(setState, (e) => {
      toast(`Couldn't change notifications: ${e instanceof Error ? e.message : e}`, undefined, true);
      void pushState().then(setState);
    });
  };
  onSettled(() => void (api && pushState().then(setState)));
  const test = () =>
    api!.test().then(
      ({ sent }) => toast(sent ? `Sent to ${sent} device${sent === 1 ? "" : "s"}` : "No device could be reached. Turn notifications off and on again.", undefined, !sent),
      (e) => toast(`Couldn't send it: ${e instanceof Error ? e.message : e}`, undefined, true),
    );
  return (
    <section>
      <h2>Notifications</h2>
      <p class="muted">
        Hear on this device when an agent needs you, with the step. Turn it on for each browser or phone you use, and mute
        a project in its Project tab.
      </p>
      <Show when={api} fallback={<p class="muted small">Notifications need the online version.</p>}>
        <Switch>
          <Match when={state() === "off"}>
            <button onClick={() => settle(turnOn(api!))}>Turn on here</button>
          </Match>
          <Match when={state() === "on"}>
            <div class="inlineform">
              <b>On for this device</b>
              <button class="ghost" onClick={test}>
                Send a test
              </button>
              <button class="ghost" onClick={() => settle(turnOff(api!))}>
                Turn off
              </button>
            </div>
          </Match>
          <Match when={state() === "blocked"}>
            <p class="small">Your browser blocks notifications from Stephen. Allow them in its settings for this site, then reload.</p>
          </Match>
          <Match when={state() === "install"}>
            <p class="small">On iPhone and iPad, add Stephen to your Home Screen first (Share, then Add to Home Screen) and open it from there.</p>
          </Match>
          <Match when={state() === "unsupported"}>
            <p class="small">This browser has no push notifications.</p>
          </Match>
        </Switch>
      </Show>
    </section>
  );
}

/** Personal access tokens, the MCP client config that uses them, and apps that signed in. */
function Agents() {
  const api = repo.tokens;
  const [list, setList] = createSignal<Token[]>([]);
  const [name, setName] = createSignal("Claude Code");
  const [scope, setScope] = createSignal<Token["scope"]>("write");
  const [fresh, setFresh] = createSignal<Token | null>(null);
  const url = `${location.origin}/mcp`;
  let rows!: HTMLUListElement;
  if (api)
    reread(api.list, (next, live) => {
      const had = new Set(list().map((t) => t.id));
      const added = live ? next.filter((t) => !had.has(t.id)).map((t) => t.id) : [];
      animateHistory(rows, { added, changed: [] }, () => (setList(next), flush()), false);
    });
  const create = async () => {
    if (!api || !name().trim()) return;
    try {
      const t = await api.create(name().trim(), scope());
      setFresh(t);
      setList([t, ...list()]);
    } catch (e) {
      toast(`Couldn't create the token: ${e instanceof Error ? e.message : e}`, undefined, true);
    }
  };
  const revoke = async (t: Token) => {
    if (!api) return;
    await api.revoke(t.id).then(() => setList(list().filter((x) => x.id !== t.id)), (e) => toast(String(e), undefined, true));
  };
  const cli = () => `claude mcp add --transport http stephen ${url} --header "Authorization: Bearer ${fresh()?.token ?? "<token>"}"`;
  const json = () =>
    JSON.stringify({ mcpServers: { stephen: { type: "http", url, headers: { Authorization: `Bearer ${fresh()?.token ?? "<token>"}` } } } }, null, 2);
  return (
    <section id="agents">
      <h2>Connect an agent (MCP)</h2>
      <p class="muted">
        Agents check in to a project, log work, hand you steps (“needs you on the Windows laptop”), attach evidence and
        artifacts, and plan your day. Read-only access can look but not change anything.
      </p>
      <Show when={api} fallback={<p class="muted small">Tokens need the online version: the offline demo has no server for agents to reach.</p>}>
        <p class="small">
          <b>claude.ai</b>, and other apps that can sign in: add a custom connector with this address, then allow it here.
        </p>
        <CopyBlock text={url} label="Copy address" />
        <p class="small">
          <b>Claude Code</b> and everything else: make a token for each agent.
        </p>
        <div class="inlineform">
          <input aria-label="Token name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <select aria-label="Scope" value={scope()} onChange={(e) => setScope(e.currentTarget.value as Token["scope"])}>
            <option value="write">Read and write</option>
            <option value="read">Read only</option>
          </select>
          <button onClick={create}>Create token</button>
        </div>
        <Show when={fresh()}>
          {(t) => (
            <div class="fresh">
              <p class="small">
                <b>Copy it now:</b> this is the only time the token is shown.
              </p>
              <CopyBlock text={t().token ?? ""} label="Copy token" class="secret" />
              <p class="small">Claude Code:</p>
              <CopyBlock text={cli()} label="Copy command" />
              <p class="small">Other clients (mcp.json):</p>
              <CopyBlock text={json()} label="Copy JSON" />
            </div>
          )}
        </Show>
        <ul class="plain" ref={rows}>
          <For each={list()} keyed={(t) => t.id}>
            {(t) => (
              <li data-live={t().id}>
                <b>{t().name}</b>
                <span class="muted small">
                  {t().signedIn ? "signed in · " : ""}
                  {t().scope} · {t().signedIn ? "allowed" : "created"} {t().createdAt.slice(0, 10)}
                  {t().lastUsedAt ? ` · used ${t().lastUsedAt!.slice(0, 10)}` : " · never used"}
                </span>
                <span class="spacer" />
                <button class="link" onClick={() => revoke(t())}>
                  Revoke
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
