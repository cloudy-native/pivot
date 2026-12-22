# Working on Pivot

## Design docs change with the code

A pull request that changes architecture, data flow, sign-in or tokens, infrastructure, the data model or how something
behaves updates the docs that describe it, in the same pull request:

| Changed | Update |
| --- | --- |
| Architecture, data flow, auth, live updates, storage | `docs/design.md` |
| Stack contents, settings, deploy, ops commands, tenancy, Jira mapping | `README.md`, and `docs/install.md` if people installing see it |
| MCP tools, resources, prompts, tokens | `docs/agents.md`, the tool list in `README.md`, and any skill in `skills/` that uses them |
| What people see or do in the app | `docs/guide.md` |
| Security or tenancy | `blog/how-pivot-is-built.md`, which makes public claims about both |

If nothing needs to change, say so in the pull request. Describe what is built, not what is planned.
