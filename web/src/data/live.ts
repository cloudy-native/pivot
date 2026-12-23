import type { ApiCall } from "./http";

/**
 * Live updates (services/live). After each write the server sends open tabs a
 * version number over a WebSocket: no data, just "something changed". This
 * keeps the socket open while the tab is visible and reports every version it
 * learns, from a message or on (re)connecting. Whoever listens compares it with
 * the version of what they have, so a missed message is caught up on, not lost.
 */
export interface LiveDeps {
  call: ApiCall;
  /** The server is at `version`. `from` is the tab that caused it, if one did. */
  onVersion(version: number, from: string | null): void;
  /** GitHub may have something new: it said so, or you came back to this tab. */
  onGitHub?(): void;
  /** For tests. */
  socket?: (url: string) => WebSocket;
}

/** Hidden tabs let go of the connection after this long. */
const HIDDEN_MS = 60_000;
/** API Gateway drops a connection that is quiet for 10 minutes. */
const KEEPALIVE_MS = 5 * 60_000;
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** Start; returns a function that stops it. */
export function startLive({ call, onVersion, onGitHub, socket = (url) => new WebSocket(url) }: LiveDeps): () => void {
  let ws: WebSocket | null = null;
  let connecting = false;
  let stopped = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let leave: ReturnType<typeof setTimeout> | undefined;
  let keepalive: ReturnType<typeof setInterval> | undefined;

  const visible = () => document.visibilityState !== "hidden";

  const check = () =>
    call<{ version: number | null }>("GET", "/live").then(
      (r) => void (r.version != null && !stopped && onVersion(r.version, null)),
      () => {},
    );

  function again() {
    clearTimeout(retry);
    if (stopped || !visible()) return;
    const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures++);
    retry = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  }

  async function connect() {
    clearTimeout(retry);
    if (stopped || connecting || ws || !visible()) return;
    connecting = true;
    try {
      // The browser can't send its sign-in with a WebSocket, so it trades it for a one-time ticket.
      const t = await call<{ url?: string; ticket?: string; version?: number }>("POST", "/live");
      if (!t.url || !t.ticket) return stop(); // Not set up on this server.
      // Even when sockets are blocked on this network, each try brings the version.
      if (t.version != null && !stopped) onVersion(t.version, null);
      if (stopped || !visible()) return;
      open(`${t.url}?ticket=${encodeURIComponent(t.ticket)}`);
    } catch {
      again();
    } finally {
      connecting = false;
    }
  }

  function open(url: string) {
    const s = (ws = socket(url));
    s.onopen = () => {
      failures = 0;
      // Changes between the ticket and now: the server knows this connection from here on.
      void check();
      clearInterval(keepalive);
      keepalive = setInterval(() => {
        s.send("ping");
        // A connection can die without a word (a sleeping laptop, a changed network).
        void check();
      }, KEEPALIVE_MS);
    };
    s.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data)) as { v?: unknown; from?: unknown; github?: unknown };
        if (typeof m.v === "number") onVersion(m.v, typeof m.from === "string" ? m.from : null);
        if (m.github === true) onGitHub?.();
      } catch {
        // Not ours.
      }
    };
    s.onclose = () => {
      if (ws !== s) return;
      drop();
      again();
    };
  }

  /** Forget the socket, closing it if it is still open. */
  function drop() {
    const s = ws;
    ws = null;
    clearInterval(keepalive);
    s?.close();
  }

  const onVisibility = () => {
    clearTimeout(leave);
    if (!visible()) {
      clearTimeout(retry);
      leave = setTimeout(drop, HIDDEN_MS);
      return;
    }
    // Not on every reconnect: those happen on a timer, with nobody there.
    onGitHub?.();
    if (ws) void check();
    else {
      failures = 0;
      void connect();
    }
  };
  const onOnline = () => {
    // The old connection belongs to the old network.
    drop();
    failures = 0;
    void connect();
  };

  function stop() {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(leave);
    drop();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
  }

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  void connect();
  return stop;
}
