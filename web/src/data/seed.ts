import type { Comment, Issue, IssueType, Priority, Snapshot, Sprint, Status, User } from "./types";

/**
 * Deterministic demo project: 5 epics, 3 sprints + backlog, 62 issues, 2 users.
 * Every row follows epic → story → task/bug (see hierarchy.ts).
 */

const P = "p1";
// Alex is "me": preferences start empty so Settings is yours to fill in.
// Sam's are filled in so the AI has a teammate's work style to cite.
const users: User[] = [
  { id: "u1", name: "Alex Rivera", initials: "AR", color: "#3b5bdb", priorities: "", workStyle: "", persona: null },
  {
    id: "u2",
    name: "Sam Chen",
    initials: "SC",
    color: "#c2255c",
    priorities: "Payments v2 cut-over before Black Friday. Keep duplicate and failed charges at zero.",
    workStyle:
      "I take backend, payments and performance work. Mornings are for deep work, so I prefer a few large tasks over many small ones. Pair with me on anything touching the payment service.",
    persona: "engineer",
  },
];

const EPICS: [string, string][] = [
  ["Guest checkout", "Let shoppers buy without creating an account. Target: +8% conversion on mobile."],
  ["Payments v2", "Wallet payments, saved cards and 3-D Secure 2 on the new payment service."],
  ["Search and discovery", "Typo-tolerant search, filters and better zero-result pages."],
  ["Order notifications", "Email and push for order lifecycle events with per-user preferences."],
  ["Performance budget", "Hold LCP under 1.8s at p75 and JS under 150 KB on product pages."],
];

// [epic, type, summary, points, priority, labels]
type Row = [number, IssueType, string, number | null, Priority, string[]?];
const ROWS: Row[] = [
  [0, "story", "Guest can enter shipping address without an account", 5, "high", ["checkout"]],
  [0, "story", "Offer account creation after guest order completes", 3, "medium"],
  [0, "task", "Add guest session token to cart service", 3, "high", ["backend"]],
  [0, "bug", "Cart empties when guest refreshes on payment step", 2, "highest", ["checkout"]],
  [0, "story", "Email lookup suggests sign-in for returning customers", 3, "medium"],
  [0, "task", "Rate-limit guest order creation per IP", 2, "high", ["backend", "security"]],
  [0, "story", "Guest order status page via emailed magic link", 5, "medium"],
  [0, "task", "Analytics events for guest checkout funnel", 2, "low", ["analytics"]],
  [0, "bug", "Postcode validation rejects valid Irish Eircodes", 1, "medium"],
  [0, "task", "Copy review for guest checkout screens", 1, "low", ["design"]],
  [0, "story", "Merge guest cart into account on sign-in", 3, "medium"],
  [1, "story", "Pay with Apple Pay on product and cart pages", 8, "high", ["payments"]],
  [1, "story", "Pay with Google Pay on Android Chrome", 5, "high", ["payments"]],
  [1, "task", "Migrate card tokenization to payment service v2", 8, "highest", ["backend", "payments"]],
  [1, "story", "Save card for next purchase with explicit consent", 5, "medium", ["payments"]],
  [1, "task", "3-D Secure 2 challenge flow in an iframe", 5, "high", ["payments"]],
  [1, "bug", "Declined card shows generic 500 page", 2, "highest", ["payments"]],
  [1, "task", "Webhook handler for asynchronous payment capture", 3, "high", ["backend"]],
  [1, "task", "Reconciliation report for finance (daily CSV)", 3, "low", ["backend"]],
  [1, "bug", "Duplicate charge when user double-clicks Pay", 3, "highest", ["payments"]],
  [1, "story", "Show card brand icon while typing card number", 1, "lowest", ["design"]],
  [1, "task", "Load test payment service at 3x Black Friday peak", 5, "high", ["perf"]],
  [2, "story", "Typo-tolerant product search", 8, "high", ["search"]],
  [2, "story", "Filter results by size, colour and price", 5, "medium", ["search"]],
  [2, "story", "Zero-result page suggests popular categories", 3, "medium", ["search"]],
  [2, "task", "Index product availability per store nightly", 3, "medium", ["backend"]],
  [2, "bug", "Search box loses focus after first keystroke on iOS", 2, "high", ["search", "ios"]],
  [2, "story", "Recently viewed items on the home page", 3, "low"],
  [2, "task", "Instrument search latency p50/p95", 1, "medium", ["analytics"]],
  [2, "story", "Autocomplete with product thumbnails", 5, "medium", ["search"]],
  [2, "bug", "Sorting by price ignores sale prices", 2, "high", ["search"]],
  [2, "task", "Synonym list for top 200 queries", 2, "low", ["search"]],
  [3, "story", "Order confirmation email with itemised receipt", 3, "high", ["email"]],
  [3, "story", "Shipped notification with tracking link", 3, "medium", ["email"]],
  [3, "story", "Push notification opt-in on order complete", 5, "medium", ["mobile"]],
  [3, "task", "Notification preferences page", 3, "medium"],
  [3, "task", "Move email sending to queue with retries", 3, "high", ["backend"]],
  [3, "bug", "Confirmation email shows UTC instead of local time", 1, "medium", ["email"]],
  [3, "story", "Delivery-delayed notice when carrier reports exception", 5, "low"],
  [3, "task", "Unsubscribe link compliance check (CAN-SPAM, GDPR)", 2, "high", ["legal"]],
  [3, "bug", "Push token not refreshed after app reinstall", 2, "medium", ["mobile"]],
  [3, "task", "Template previews in admin", 2, "lowest"],
  [4, "task", "Set LCP and JS budgets in CI with Lighthouse", 3, "high", ["perf"]],
  [4, "task", "Lazy-load below-the-fold product images", 2, "medium", ["perf"]],
  [4, "bug", "Hero image is 2.4 MB on product pages", 1, "highest", ["perf"]],
  [4, "task", "Split vendor bundle; drop moment.js", 3, "high", ["perf"]],
  [4, "task", "Preconnect to CDN and payment origins", 1, "low", ["perf"]],
  [4, "story", "Skeleton states for product grid", 2, "medium", ["design"]],
  [4, "task", "Cache product API responses at the edge for 60s", 5, "medium", ["backend", "perf"]],
  [4, "bug", "Layout shift when promo banner loads", 2, "high", ["perf"]],
  [4, "task", "RUM dashboard for Core Web Vitals", 3, "medium", ["analytics"]],
  [0, "task", "Accessibility pass on address form", 2, "medium", ["a11y"]],
  [1, "task", "PCI scope review with security team", 2, "high", ["security"]],
  [2, "task", "Remove legacy search endpoint", 1, "low", ["backend"]],
  [3, "task", "SMS provider evaluation", 2, "lowest"],
  // Added with the hierarchy (keys SF-61, SF-62) so tasks have a story to sit under.
  [1, "story", "Card payments run on payment service v2", null, "highest", ["payments"]],
  [4, "story", "Product pages meet the performance budget", null, "high", ["perf"]],
];

/** Task/bug row → its story row. Stories hang off their row's epic. */
const PARENT: Record<number, number> = {
  2: 0, 3: 0, 5: 0, 7: 0, 8: 0, 9: 0, 51: 0,
  13: 55, 15: 55, 16: 55, 17: 55, 18: 55, 19: 55, 21: 55, 52: 55,
  25: 23, 26: 22, 28: 22, 30: 23, 31: 22, 53: 22,
  35: 34, 36: 32, 37: 32, 39: 32, 40: 34, 41: 32, 54: 38,
  42: 56, 43: 56, 44: 56, 45: 56, 46: 56, 48: 56, 49: 56, 50: 56,
};

const DESCRIPTIONS: Partial<Record<number, string>> = {
  0: "As a first-time shopper I want to enter my address without signing up so I can finish quickly.\n\nAcceptance criteria\n- Address form works without a session\n- Autocomplete on postcode\n- Errors inline, not on submit",
  3: "Steps\n1. Add items as guest\n2. Go to payment\n3. Refresh\n\nExpected: cart kept. Actual: empty cart. Seen on Safari and Chrome.",
  13: "Card tokenization still calls the legacy gateway. Move to payment service v2 behind a flag, dual-write for one week, then cut over.",
  16: "When the issuer declines, we surface a 500. Should show the decline reason and let the user retry with another card.",
  19: "Double-click on Pay sends two capture requests. Need an idempotency key per checkout attempt and a disabled button state.",
};

// Sprint assignment by row index: closed (done), active (mixed), future, else backlog.
const CLOSED = [0, 2, 9, 13, 20, 32, 42, 46];
const ACTIVE = [3, 4, 5, 11, 15, 16, 17, 19, 22, 26, 33, 36, 37, 44, 45, 49];
const FUTURE = [6, 10, 12, 14, 23, 24, 34, 35, 43, 48];
const ACTIVE_STATUS: Status[] = [
  "in_progress", "todo", "done", "in_progress", "in_review", "in_progress", "todo", "in_review",
  "todo", "done", "done", "todo", "in_progress", "todo", "done", "todo",
];

const day = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();

export function seed(): Snapshot & { comments: Comment[] } {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t0 = today.getTime();
  // Active sprint started 6 days ago, 2-week cadence.
  const activeStart = t0 - 6 * day;
  const sprints: Sprint[] = [
    { id: "s23", projectId: P, name: "SF Sprint 23", goal: "Guest checkout MVP behind a flag", state: "closed", start: iso(activeStart - 14 * day), end: iso(activeStart), order: 0 },
    { id: "s24", projectId: P, name: "SF Sprint 24", goal: "Fix checkout blockers; start wallet payments", state: "active", start: iso(activeStart), end: iso(activeStart + 14 * day), order: 1 },
    { id: "s25", projectId: P, name: "SF Sprint 25", goal: "Ship Apple Pay and search filters", state: "future", start: iso(activeStart + 14 * day), end: iso(activeStart + 28 * day), order: 2 },
  ];

  const issues: Issue[] = [];
  let n = 1;
  const mk = (i: Omit<Issue, "id" | "projectId" | "key" | "reporterId" | "createdAt" | "updatedAt">, ageDays: number, touchedDays: number) => {
    const id = `i${n}`;
    issues.push({
      ...i,
      id,
      projectId: P,
      key: `SF-${n}`,
      reporterId: n % 3 ? "u1" : "u2",
      createdAt: iso(t0 - ageDays * day),
      updatedAt: iso(t0 - touchedDays * day + 9 * 3_600_000),
    });
    n++;
    return id;
  };

  const epicIds = EPICS.map(([summary, description], e) =>
    mk(
      { type: "epic", summary, description, status: e === 4 ? "todo" : "in_progress", priority: "high", assigneeId: e % 2 ? "u2" : "u1", parentId: null, sprintId: null, points: null, labels: [], rank: e },
      40 - e,
      3 + e,
    ),
  );

  const rowId = (r: number) => `i${EPICS.length + 1 + r}`;
  ROWS.forEach(([epic, type, summary, points, priority, labels = []], r) => {
    const a = ACTIVE.indexOf(r);
    const sprintId = CLOSED.includes(r) ? "s23" : a >= 0 ? "s24" : FUTURE.includes(r) ? "s25" : null;
    const status: Status = sprintId === "s23" ? "done" : a >= 0 ? ACTIVE_STATUS[a] : "todo";
    const assigneeId = sprintId ? (r % 2 ? "u2" : "u1") : r % 5 === 0 ? "u1" : null;
    mk(
      {
        type,
        summary,
        description: DESCRIPTIONS[r] ?? "",
        status,
        priority,
        assigneeId,
        parentId: type === "story" ? epicIds[epic] : PARENT[r] !== undefined ? rowId(PARENT[r]) : null,
        sprintId,
        points,
        labels,
        rank: r * 1000,
      },
      35 - (r % 30),
      status === "done" ? 8 : r % 17,
    );
  });

  const comments: Comment[] = [
    { id: "c1", issueId: "i9", authorId: "u2", body: "Repro'd on Safari 18 and Chrome 131. Cart cookie is set with the wrong path on the payment step.", createdAt: iso(t0 - 2 * day) },
    { id: "c2", issueId: "i9", authorId: "u1", body: "Thanks. I'll pair with backend on the session token change (SF-8) since it touches the same middleware.", createdAt: iso(t0 - 1 * day) },
    { id: "c3", issueId: "i25", authorId: "u1", body: "Idempotency key goes in the checkout attempt row. Button disable alone is not enough; we saw retries from the network layer.", createdAt: iso(t0 - 3 * day) },
    { id: "c4", issueId: "i21", authorId: "u2", body: "Blocked until security signs off PCI scope (SF-58).", createdAt: iso(t0 - 1 * day) },
  ];

  return {
    me: "u1",
    projects: [{ id: P, key: "SF", name: "Storefront", nextNumber: n }],
    users,
    sprints,
    issues,
    comments,
  };
}
