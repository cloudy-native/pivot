/**
 * What /compare/ says about Stephen and the alternatives. Everything here was read on the products' own pages, listed in
 * SOURCES, on CHECKED. Change a mark only after reading the page again, and move the date.
 */
export const CHECKED = "2026-12-24";

export const PRODUCTS = ["Stephen", "Linear", "GitHub Issues", "Jira", "Beads", "Backlog.md", "Task Master", "Done", "Weft", "Hamloy"] as const;

/** y yes, p partly (the note says how), n no, s coming soon, ? not found in the public docs. */
export type Mark = "y" | "p" | "n" | "s" | "?";

interface Row {
  feature: string;
  /** One mark per product, in the order of PRODUCTS. */
  marks: string;
  /** Has to name every product marked p. */
  note?: string;
}

export const GROUPS: { name: string; rows: Row[] }[] = [
  {
    name: "For your agents",
    rows: [
      { feature: "Agents connect over MCP", marks: "yyypynyyyy", note: "Jira lists its MCP server from the Standard plan. Backlog.md removed its own in 2.0: agents use its command line." },
      { feature: "The next task skips blocked work", marks: "y?p?yyyy?y", note: "GitHub Issues can filter out blocked issues, but doesn't pick one." },
      { feature: "Two agents can't take the same task", marks: "y???yy?yyy" },
      { feature: "An agent can ask you a question", marks: "yy?ypy?yyy", note: "Beads lists tasks labelled for a human, and you answer on the command line." },
      { feature: "Asks for proof before a task is done", marks: "y???pp?ypp", note: "Stephen and Backlog.md let you go ahead anyway. Beads can hold a task until a pull request merges or you approve. Backlog.md wants its checks ticked. Weft takes links as evidence. Hamloy shows the tests that ran." },
      { feature: "A session starts where the last one stopped", marks: "y???p??ppp", note: "Beads reprints saved memories. Done returns what changed since. Weft returns recent decisions and lessons. Hamloy returns open lists and the next task." },
      { feature: "Pull requests show on the task", marks: "yyyyp???ny", note: "Beads can wait for a pull request and record a link to it." },
      { feature: "What a session cost", marks: "y?????pp?p", note: "Stephen adds up what agents report, and many don't. Task Master shows the API cost of its own commands. Done has budgets in calls or minutes. Hamloy shows it for Claude Code, by session." },
      { feature: "Starts the agent for you", marks: "nppp??ynny", note: "Linear, GitHub Issues and Jira need a paid plan for this. Task Master and Hamloy start agents on your own computer." },
    ],
  },
  {
    name: "For you",
    rows: [
      { feature: "Board in the browser", marks: "yyyypypyyy", note: "Beads has boards made by its community. Task Master's is a VS Code extension." },
      { feature: "All your projects in one view", marks: "yyyypy?yy?", note: "Beads can pull several repos into one database." },
      { feature: "Tells you when a project goes quiet", marks: "yp??p????p", note: "Linear reminds a project's lead to post an update. Beads and Hamloy list tasks nobody has touched." },
      { feature: "A plan for today", marks: "y??????y??" },
      { feature: "One history of every agent session", marks: "yppp???ppp", note: "Linear, GitHub Issues and Jira list the sessions they started. Done has a searchable activity feed. Weft keeps history by task, Hamloy by project." },
      { feature: "A push when an agent needs you", marks: "y?p?nnnyy?", note: "GitHub Issues shows live progress of cloud sessions that have a pull request." },
      { feature: "Phone apps", marks: "pyyynnnyyp", note: "Stephen is a web app you add to your Home Screen. Hamloy is a web page." },
      { feature: "Made for teams", marks: "nyyypppyyy", note: "Beads and Backlog.md share through git. Task Master does it through Hamster, a separate product." },
    ],
  },
  {
    name: "Getting in and out",
    rows: [
      { feature: "Start without a cloud account of your own", marks: "syyyyyyyyy", note: "Hosted sign-ups coming soon. Today, Stephen runs as your private instance, in your own AWS account." },
      { feature: "Import from other trackers", marks: "yy?yy??yyp", note: "Hamloy has your assistant copy the work in." },
      { feature: "Export your work", marks: "yypyyyy??y", note: "GitHub Issues exports through its API and command line." },
      { feature: "Runs on your own computer or cloud", marks: "ynppyyy?nn", note: "GitHub Issues comes with Enterprise Server, which is sold to companies. Jira does with Data Center, which Atlassian is retiring." },
    ],
  },
];

export const KINDS = [
  { name: "Team trackers", products: "Linear, GitHub Issues, Jira", text: "You assign an issue to an agent and review its pull request. They are mature, with phone apps and many more integrations than Stephen. They are built around a team's plan, not one person's pile of projects." },
  { name: "Trackers in your repo", products: "Beads, Backlog.md, Task Master", text: "Free, and stored next to the code. They are very good at which task is ready. Beads and Backlog.md can span several repos. They live on your computer, so nothing reaches your phone." },
  { name: "Small hosted trackers", products: "Done, Weft, Hamloy", text: "The closest to Stephen. Agents claim tasks and ask you questions, and you sign up in a browser. Your data is on their servers, and the free plans limit agent calls, tasks or projects." },
];

export const PRICES = [
  { product: "Stephen", free: "Everything, with the source", paid: "Nothing to us. AWS bills you: about $1 a month fixed, plus about $0.09 for each hour the database is awake" },
  { product: "Linear", free: "2 teams, 250 issues", paid: "$10 or $16 per user a month, billed yearly. Coding sessions use credits" },
  { product: "GitHub Issues", free: "With every repo", paid: "Copilot from $10 a month, with a monthly allowance of AI credits" },
  { product: "Jira", free: "Up to 10 users", paid: "$8.48 per user a month (Standard), with 25 AI credits. Extra credits are $0.01 each" },
  { product: "Beads", free: "Everything, MIT license", paid: "Nothing" },
  { product: "Backlog.md", free: "Everything, MIT license", paid: "Nothing" },
  { product: "Task Master", free: "Everything, MIT license with Commons Clause", paid: "Nothing to them. It calls AI models with your own key or subscription" },
  { product: "Done", free: "2 workspaces, 100 agent calls a month", paid: "$5 a month, billed yearly" },
  { product: "Weft", free: "50 tasks, 200 AI calls a month", paid: "$7 per seat a month, or $5 billed yearly" },
  { product: "Hamloy", free: "1 project", paid: "€8 a month" },
];

export const SOURCES: { product: string; links: [label: string, url: string][] }[] = [
  { product: "Linear", links: [
    ["Pricing", "https://linear.app/pricing"],
    ["MCP server", "https://linear.app/docs/mcp"],
    ["How agents ask", "https://linear.app/developers/agent-interaction"],
    ["Coding sessions", "https://linear.app/changelog/2026-06-11-coding-sessions"],
    ["Sessions on mobile", "https://linear.app/changelog/2026-07-30-coding-sessions-on-mobile"],
    ["GitHub", "https://linear.app/integrations/github"],
    ["Project updates", "https://linear.app/docs/initiative-and-project-updates"],
    ["Notifications", "https://linear.app/docs/notifications"],
    ["Import", "https://linear.app/docs/import-issues"],
    ["Export", "https://linear.app/docs/exporting-data"],
  ] },
  { product: "GitHub Issues", links: [
    ["MCP server", "https://github.com/github/github-mcp-server"],
    ["Blocked issues", "https://github.blog/changelog/2025-08-21-dependencies-on-issues/"],
    ["Agent sessions", "https://github.blog/changelog/2026-03-26-agent-activity-in-github-issues-and-projects/"],
    ["Live notifications", "https://github.blog/changelog/2026-02-26-github-mobile-track-coding-agent-progress-in-real-time-with-live-notifications"],
    ["Copilot plans", "https://docs.github.com/en/copilot/get-started/plans"],
  ] },
  { product: "Jira", links: [
    ["Pricing", "https://www.atlassian.com/software/jira/pricing"],
    ["AI credits", "https://techrepublic.com/article/news-atlassian-rovo-automation-pricing"],
    ["MCP server", "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/"],
    ["Agents", "https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/"],
    ["Agent sessions", "https://support.atlassian.com/jira-software-cloud/docs/view-and-manage-agent-sessions-in-jira/"],
    ["Pull requests", "https://support.atlassian.com/jira-software-cloud/docs/view-development-information-for-an-issue/"],
    ["Import", "https://support.atlassian.com/jira-cloud-administration/docs/migrate-from-other-issue-trackers/"],
    ["Export", "https://support.atlassian.com/jira/kb/how-to-export-issues-from-jira-cloud-in-csv-format/"],
    ["Data Center", "https://www.atlassian.com/licensing/data-center-end-of-life"],
  ] },
  { product: "Beads", links: [
    ["README", "https://github.com/gastownhall/beads"],
    ["Commands", "https://github.com/gastownhall/beads/tree/main/docs/cli-reference"],
    ["Gates", "https://github.com/gastownhall/beads/blob/main/docs/workflows/gates.md"],
    ["Community tools", "https://github.com/gastownhall/beads/blob/main/docs/community-tools.md"],
  ] },
  { product: "Backlog.md", links: [
    ["README", "https://github.com/MrLesk/Backlog.md"],
    ["Commands", "https://github.com/MrLesk/Backlog.md/blob/main/CLI-INSTRUCTIONS.md"],
    ["What 2.0 removed", "https://github.com/MrLesk/Backlog.md/blob/main/MIGRATING-TO-2.0.md"],
  ] },
  { product: "Task Master", links: [
    ["README", "https://github.com/eyaltoledano/claude-task-master"],
    ["Commands", "https://github.com/eyaltoledano/claude-task-master/blob/main/apps/docs/command-reference.mdx"],
    ["VS Code board", "https://github.com/eyaltoledano/claude-task-master/blob/main/apps/extension/README.md"],
  ] },
  { product: "Done", links: [
    ["Pricing", "https://trydone.app/pricing"],
    ["MCP tools", "https://trydone.app/docs/mcp"],
    ["Notifications", "https://trydone.app/docs/guides/notifications-and-alerts"],
    ["Several agents", "https://trydone.app/for/agent-operators"],
    ["Everything it does", "https://trydone.app/llms.txt"],
  ] },
  { product: "Weft", links: [
    ["Pricing", "https://letsweft.com/pricing"],
    ["MCP tools", "https://letsweft.com/docs/mcp-tools"],
    ["Claims and receipts", "https://letsweft.com/kanban-board-for-ai-agents"],
    ["Push, import, limits", "https://letsweft.com/blog/best-kanban-board-for-mcp"],
  ] },
  { product: "Hamloy", links: [
    ["Pricing", "https://hamloy.com/pricing"],
    ["Overview", "https://hamloy.com/overview"],
    ["Claims", "https://hamloy.com/claims"],
    ["Questions", "https://hamloy.com/questions"],
    ["Proof", "https://hamloy.com/docs/proof"],
    ["Usage", "https://hamloy.com/docs/usage"],
    ["Waiting tasks", "https://hamloy.com/docs/waits-on"],
    ["Import", "https://hamloy.com/docs/import"],
  ] },
];
