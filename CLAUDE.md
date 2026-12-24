# Working on Pivot

## Design docs change with the code

A pull request that changes architecture, data flow, sign-in or tokens, infrastructure, the data model or how something
behaves updates the docs that describe it, in the same pull request:

| Changed | Update |
| --- | --- |
| Architecture, data flow, auth, live updates, storage | `docs/design.md` |
| Stack contents, settings, deploy, ops commands, tenancy, Jira mapping | `README.md`, and `docs/install.md` if people installing see it |
| MCP tools, resources, prompts, tokens | `docs/agents.md`, the tool list in `README.md`, and any skill in `skills/` that uses them |
| A skill | its example in `docs/skills.md` |
| What people see or do in the app | `docs/guide.md`, and its pictures (`web/scripts/doc-shots.mjs`) |
| A noun people meet, or what it means | `docs/words.md` |
| Versions, release notes, the release workflow | `docs/design.md` |
| Security or tenancy | `blog/how-pivot-is-built.md`, which makes public claims about both |

If nothing needs to change, say so in the pull request. Describe what is built, not what is planned.

## Release notes come from pull requests

Every pull request description has a `## Release notes` section ([template](.github/pull_request_template.md)). A daily
workflow copies its bullets into `CHANGELOG.md` and raises the version, so don't edit `CHANGELOG.md` or `VERSION` for a
new change.

- Write for people who use Pivot: one plain sentence per bullet, what they can do now, no task keys or file names.
- Start a bug fix with "Fix". Write "None" for anything they wouldn't notice (refactors, tests, internal docs).
- Pivot is free, with the source (O'Saasy license). Don't call it open source.
