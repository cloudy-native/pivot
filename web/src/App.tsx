import { Hub } from "aws-amplify/utils";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { useEffect, useState } from "react";
import { AuthScreens } from "./auth/AuthScreens";
import { Security } from "./auth/Security";

type Session = { state: "loading" } | { state: "signedOut" } | { state: "signedIn"; email: string };

export function App() {
  const [session, setSession] = useState<Session>({ state: "loading" });
  const [page, setPage] = useState<"home" | "security">("home");

  const refresh = () =>
    getCurrentUser()
      .then((u) => setSession({ state: "signedIn", email: u.signInDetails?.loginId ?? u.username }))
      .catch(() => setSession({ state: "signedOut" }));

  useEffect(() => {
    refresh();
    return Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedIn" || payload.event === "signedOut") refresh();
    });
  }, []);

  if (session.state === "loading") return null;
  if (session.state === "signedOut") return <AuthScreens />;

  return (
    <div className="shell">
      <header>
        <button className="link brand" onClick={() => setPage("home")}>
          Relay
        </button>
        <nav>
          <button className="link" onClick={() => setPage("security")}>
            Security
          </button>
          <button className="link" onClick={() => signOut()}>
            Sign out
          </button>
        </nav>
      </header>
      <main>
        {page === "home" ? <h1 className="welcome">Welcome</h1> : <Security email={session.email} />}
      </main>
    </div>
  );
}
