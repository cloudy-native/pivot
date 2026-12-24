import { Hub } from "aws-amplify/utils";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { createSignal, lazy, Loading, Match, onSettled, Show, Switch } from "solid-js";
import { Authorize, isAuthorizePage } from "./auth/Authorize";
import { AuthScreens } from "./auth/AuthScreens";
import { forget } from "./data/push";
import { HELP_LINKS } from "./links";
import { Logo } from "./Logo";
import { ROUTE_KEY } from "./routeKey";

type Session = { state: "loading" } | { state: "signedOut" } | { state: "signedIn"; email: string };

const Workspace = lazy(() => import("./app/Workspace"), { export: "Workspace" });
const Security = lazy(() => import("./auth/Security"), { export: "Security" });

export function App(props: { signUpsClosed: boolean }) {
  const [session, setSession] = createSignal<Session>({ state: "loading" });

  const refresh = () =>
    getCurrentUser()
      .then((u) => setSession({ state: "signedIn", email: u.signInDetails?.loginId ?? u.username }))
      .catch(() => setSession({ state: "signedOut" }));

  onSettled(() => {
    refresh();
    return Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedIn") refresh();
      // The next person to sign in here may be someone else. Starting the page over drops everything this account
      // had loaded: projects, undo history, open panels.
      if (payload.event === "signedOut") {
        localStorage.removeItem(ROUTE_KEY);
        void forget()
          .catch(() => {})
          .then(() => location.reload());
      }
    });
  });

  const email = () => {
    const s = session();
    return s.state === "signedIn" ? s.email : undefined;
  };

  return (
    <Switch>
      <Match when={session().state === "signedOut"}>
        <SignedOut signUpsClosed={props.signUpsClosed} />
      </Match>
      <Match when={isAuthorizePage() && email()}>
        {(email) => <Authorize email={email()} onSignOut={() => signOut()} />}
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

/** Signed out: just the way in. What Stephen is lives on the public website. */
function SignedOut(props: { signUpsClosed: boolean }) {
  return (
    <main class="signedout">
      <h1>
        <Logo size={30} />
        Stephen
      </h1>
      <Show when={isAuthorizePage()}>
        <p class="lede">
          <b>An app wants to connect to your Stephen.</b> Sign in to choose what it may do.
        </p>
      </Show>
      <p class="lede">
        One person's AI-agent projects, in one place.
        <Show when={!props.signUpsClosed}>
          {" "}
          New here? Choose <b>Create account</b>: you get a workspace of your own, which no other account can see.
        </Show>
      </p>
      <AuthScreens signUpsClosed={props.signUpsClosed} />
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
