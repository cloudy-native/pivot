/**
 * Sections that moved to a page of their own on 2026-12-26, by the address they
 * had. A #section never reaches the server, so scripts/moved.ts sends the
 * browser on.
 */
export const MOVED: Record<string, Record<string, string>> = {
  "/docs/": {
    "get-a-notification-when-an-agent-needs-you": "/docs/devices/#get-a-notification-when-an-agent-needs-you",
    "connect-github": "/docs/github/",
    "wait-for-a-build": "/docs/github-cases/#a-task-waits-for-a-build",
    "close-a-milestone-with-a-release": "/docs/github-cases/#a-release-closes-a-milestone",
    "security-alerts-become-tasks": "/docs/github-cases/#a-security-alert-becomes-a-task",
    "if-something-is-missing": "/docs/github/#reconnect",
    "work-through-a-project": "/docs/tasks/",
    "head-for-a-milestone": "/docs/milestones/",
    "open-a-task": "/docs/tasks/#open-a-task",
    "close-work-with-evidence": "/docs/tasks/#finish-work-with-evidence",
    "tell-agents-what-they-need-to-know": "/docs/tasks/#tell-agents-what-they-need-to-know",
    "see-what-changed": "/docs/history/",
    "what-it-cost": "/docs/history/#what-it-cost",
    "one-project-or-one-task": "/docs/history/#one-project-or-one-task",
    "take-your-data-with-you": "/docs/import-export/#take-your-data-with-you",
    "shelve-and-revive": "/docs/stages/",
    "do-anything-from-the-keyboard": "/docs/devices/#do-anything-from-the-keyboard",
    "import-from-jira": "/docs/import-export/#import-from-jira",
    "import-from-github-or-linear": "/docs/import-export/#import-from-github-or-linear",
  },
  "/docs/tasks/": {
    "close-work-with-evidence": "/docs/tasks/#finish-work-with-evidence",
  },
  "/docs/agents/": {
    "generic-curl": "/docs/agent-tools/#try-it-with-curl",
    "the-command-line": "/docs/agent-tools/#the-command-line",
    "what-the-server-offers": "/docs/agent-tools/",
    tools: "/docs/agent-tools/#tools",
    "ask-what-changed": "/docs/agent-tools/#ask-what-changed",
    resources: "/docs/agent-tools/#resources",
    prompts: "/docs/agent-tools/#prompts",
    troubleshooting: "/docs/troubleshooting/",
  },
};
