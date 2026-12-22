import { Hub } from "aws-amplify/utils";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { createSignal, lazy, Loading, Match, onSettled, Switch } from "solid-js";
import { AuthScreens } from "./auth/AuthScreens";
import { HELP_LINKS } from "./links";

type Session = { state: "loading" } | { state: "signedOut" } | { state: "signedIn"; email: string };

const Workspace = lazy(() => import("./app/Workspace"), { export: "Workspace" });
const Security = lazy(() => import("./auth/Security"), { export: "Security" });

export function App() {
  const [session, setSession] = createSignal<Session>({ state: "loading" });

  const refresh = () =>
    getCurrentUser()
      .then((u) => setSession({ state: "signedIn", email: u.signInDetails?.loginId ?? u.username }))
      .catch(() => setSession({ state: "signedOut" }));

  onSettled(() => {
    refresh();
    return Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedIn" || payload.event === "signedOut") refresh();
    });
  });

  const email = () => {
    const s = session();
    return s.state === "signedIn" ? s.email : undefined;
  };

  return (
    <Switch>
      <Match when={session().state === "signedOut"}>
        <SignedOut />
      </Match>
      <Match when={email()}>
        {(email) => {
          document.getElementById("root")!.classList.add("app");
          return (
            <Loading fallback={<div class="boot">Loading…</div>}>
              <Workspace email={email()} onSignOut={() => signOut()} security={() => <Security email={email()} />} />
            </Loading>
          );
        }}
      </Match>
    </Switch>
  );
}

/** Signed out: just the way in. What Pivot is lives on the public website. */
function SignedOut() {
  return (
    <main class="signedout">
      <h1>Pivot</h1>
      <p class="lede">
        One person's AI-agent projects, in one place. Just deployed it? Choose <b>Create account</b>: the first account
        owns this Pivot.
      </p>
      <AuthScreens />
      <nav class="footer" aria-label="Help">
        {HELP_LINKS.map((l) => (
          <a href={l.href} target="_blank" rel="noopener">
            {l.label}
          </a>
        ))}
      </nav>
    </main>
  );
}
