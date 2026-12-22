import { Hub } from "aws-amplify/utils";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { createSignal, lazy, Loading, Match, onSettled, Switch } from "solid-js";
import { AuthScreens } from "./auth/AuthScreens";
import { SITE_NAV, SitePages, type SitePage } from "./site/Site";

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
        <PublicShell />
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

/** Signed out: the home page first, with the site's nav and Sign in above it. */
function PublicShell() {
  const [page, setPage] = createSignal<SitePage | "signin">("overview");
  const go = (p: SitePage | "signin") => {
    setPage(p);
    window.scrollTo(0, 0);
  };
  return (
    <div class="public">
      <header>
        <button class="link brand" onClick={() => go("overview")}>
          Pivot
        </button>
        <nav aria-label="Site">
          {SITE_NAV.map((n) => (
            <button class={{ link: true, on: page() === n.page }} onClick={() => go(n.page)}>
              {n.label}
            </button>
          ))}
        </nav>
        <span class="spacer" />
        <button class={{ ghost: page() === "signin" }} onClick={() => go("signin")}>
          Sign in
        </button>
      </header>
      <Switch>
        <Match when={page() === "signin"}>
          <main class="auth">
            <AuthScreens />
          </main>
        </Match>
        <Match when={page() !== "signin" && (page() as SitePage)}>
          {(p) => (
            <main>
              <SitePages page={p()} go={go} />
            </main>
          )}
        </Match>
      </Switch>
    </div>
  );
}
