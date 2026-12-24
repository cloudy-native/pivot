import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
import { apiCaller } from "../data/backend";
import { Logo } from "../Logo";
import { errorText } from "./ui";

/** The page an MCP client such as claude.ai opens to ask for access (services/api/src/oauth.rs). */
export const isAuthorizePage = () => location.pathname === "/oauth/authorize";

interface Ask {
  /** What the app calls itself: not proof of anything. */
  name: string;
  /** Where the answer goes. This is what tells one app from another. */
  host: string;
  /** The answer goes to a program on this computer. */
  local: boolean;
  /** It asked to change things too. */
  write: boolean;
}

/** The server checked the request, or found it wrong and says where to go. */
type Reply = Ask | { redirect: string };

const CLAUDE = ["claude.ai", "claude.com"];

/** Allow or refuse the app in the page's address. The server decides what is valid and where to go next. */
export function Authorize(props: { email: string; onSignOut: () => void }) {
  const request = Object.fromEntries(new URLSearchParams(location.search));
  const [ask, setAsk] = createSignal<Ask>();
  const [write, setWrite] = createSignal(true);
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);

  const [waking, setWaking] = createSignal(false);

  const call = apiCaller(setWaking);
  const handle = (r: Reply) => ("redirect" in r ? location.replace(r.redirect) : setAsk(r));
  onSettled(() => {
    call<Reply>("GET", `/oauth/authorize${location.search}`).then(handle, (e) => setError(errorText(e)));
  });

  const answer = async (allow: "read" | "write" | null) => {
    setBusy(true);
    setError(undefined);
    try {
      handle(await call<Reply>("POST", "/oauth/authorize", { request, allow }));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <main class="signedout">
      <h1>
        <Logo size={30} />
        Stephen
      </h1>
      <Switch>
        <Match when={ask()}>
          {(a) => (
            <form
              class="card"
              onSubmit={(e) => {
                e.preventDefault();
                void answer(a().write && write() ? "write" : "read");
              }}
            >
              <h2>Let {a().name} use your Stephen?</h2>
              <p>
                It will reach every project in the workspace of <b>{props.email}</b>.
              </p>
              <p>
                You'll be sent to <b class="host">{a().local ? "an app on this computer" : a().host}</b>.
              </p>
              <Show when={!CLAUDE.includes(a().host)}>
                <p class="error">
                  {a().local
                    ? "Only allow this if you just started connecting an app on this computer."
                    : `Stephen doesn't know ${a().host}. Only allow this if you do, and you just started connecting it.`}
                </p>
              </Show>
              <Show when={a().write} fallback={<p>It can look, but not change anything.</p>}>
                <fieldset class="choice">
                  <legend>Access</legend>
                  <label>
                    <input type="radio" name="access" checked={write()} onChange={() => setWrite(true)} />
                    Read and write
                  </label>
                  <label>
                    <input type="radio" name="access" checked={!write()} onChange={() => setWrite(false)} />
                    Read only: it can look, but not change anything
                  </label>
                </fieldset>
              </Show>
              <Show when={error()}>
                <p class="error">{error()}</p>
              </Show>
              <button type="submit" disabled={busy()}>
                {busy() ? "…" : "Allow"}
              </button>
              <div class="footer">
                <button type="button" class="link" disabled={busy()} onClick={() => void answer(null)}>
                  Don't allow
                </button>
                <button type="button" class="link" onClick={props.onSignOut}>
                  Use another account
                </button>
              </div>
            </form>
          )}
        </Match>
        <Match when={error()}>
          <div class="card" role="alert">
            <h2>This link doesn't work</h2>
            <p>{error()}</p>
          </div>
        </Match>
        <Match when={true}>
          <p class="lede">{waking() ? "Waking Stephen. This takes about 15 seconds…" : "Loading…"}</p>
        </Match>
      </Switch>
      <Show when={ask()}>
        <p class="lede small">You can end this any time in Settings → Connect an agent (MCP).</p>
      </Show>
    </main>
  );
}
