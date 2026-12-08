import { Hub } from "aws-amplify/utils";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { createSignal, Match, onSettled, Switch } from "solid-js";
import { AuthScreens } from "./auth/AuthScreens";
import { Security } from "./auth/Security";

type Session = { state: "loading" } | { state: "signedOut" } | { state: "signedIn"; email: string };

export function App() {
  const [session, setSession] = createSignal<Session>({ state: "loading" });
  const [page, setPage] = createSignal<"home" | "security">("home");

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
        <AuthScreens />
      </Match>
      <Match when={email()}>
        {(email) => (
          <div class="shell">
            <header>
              <button class="link brand" onClick={() => setPage("home")}>
                Relay
              </button>
              <nav>
                <button class="link" onClick={() => setPage("security")}>
                  Security
                </button>
                <button class="link" onClick={() => signOut()}>
                  Sign out
                </button>
              </nav>
            </header>
            <main>
              <Switch>
                <Match when={page() === "home"}>
                  <h1 class="welcome">Welcome</h1>
                </Match>
                <Match when={page() === "security"}>
                  <Security email={email()} />
                </Match>
              </Switch>
            </main>
          </div>
        )}
      </Match>
    </Switch>
  );
}
