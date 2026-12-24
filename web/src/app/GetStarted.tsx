import { createSignal, For, Show } from "solid-js";
import { SITE_URL } from "../../../site";
import { startSteps } from "../data/rules";
import type { Token } from "../data/types";
import { DOCS_URL } from "../links";
import { CopyBlock, Icon } from "./bits";
import { reread } from "./reread";
import { go, me, openAgentSettings, projects, repo, setOverlay } from "./store";

const KEY = "pivot.start";

/**
 * First steps on a fresh Stephen, on Home until they are done or hidden. Online
 * only: the offline demo has no server for agents to reach.
 */
export function GetStarted() {
  const [tokens, setTokens] = createSignal<Token[]>();
  const [hidden, setHidden] = createSignal(localStorage.getItem(KEY) === "hidden");
  const done = () => startSteps({ tokens: tokens() ?? [], me: me(), projects: projects() });
  const show = () => !hidden() && !!tokens() && Object.values(done()).some((d) => !d);
  // Once it is out of the way there is nothing left to ask.
  if (repo.tokens) reread(repo.tokens.list, setTokens, { unless: () => hidden() || (!!tokens() && !show()) });
  const hide = () => {
    localStorage.setItem(KEY, "hidden");
    setHidden(true);
  };
  const steps = () => [
    {
      done: done().agent,
      title: "Connect an agent",
      body: (
        <>
          <button class="link" onClick={openAgentSettings}>
            Create a token
          </button>{" "}
          and paste the command it gives you. Then teach the agent to use Stephen:
          <CopyBlock text={`npx skills add ${SITE_URL}`} label="Copy command" />
        </>
      ),
    },
    {
      done: done().project,
      title: "Add your first project",
      body: (
        <>
          <button class="link" onClick={() => setOverlay({ kind: "newProject", stage: "exploring" })}>
            New project
          </button>{" "}
          or{" "}
          <button class="link" onClick={() => go({ view: "import" })}>
            import from Jira, GitHub or Linear
          </button>
          .
        </>
      ),
    },
    {
      done: done().style,
      title: "Say how you work",
      body: (
        <>
          Agents read{" "}
          <button class="link" onClick={() => go({ view: "settings" })}>
            your work style
          </button>{" "}
          before they suggest anything.
        </>
      ),
    },
  ];

  return (
    <Show when={show()}>
      <section class="box start">
        <header>
          <h2>Get started</h2>
          <span class="spacer" />
          <a class="small" href={DOCS_URL} target="_blank" rel="noopener">
            Read the guide ↗
          </a>
          <button class="link muted small" onClick={hide}>
            Hide
          </button>
        </header>
        <ol>
          <For each={steps()}>
            {(s, i) => (
              <li class={{ done: s.done }}>
                <span class="num" aria-label={s.done ? "Done" : `Step ${i() + 1}`}>
                  {s.done ? <Icon name="check" size={14} /> : i() + 1}
                </span>
                <div>
                  <b>{s.title}</b>
                  <Show when={!s.done}>
                    <div class="muted">{s.body}</div>
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ol>
      </section>
    </Show>
  );
}
