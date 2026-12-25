# Working on Stephen

## Design docs change with the code

A pull request that changes architecture, data flow, sign-in or tokens, infrastructure, the data model or how something
behaves updates the docs that describe it, in the same pull request:

| Changed | Update |
| --- | --- |
| Architecture, storage | `docs/design.md` |
| How a feature works inside: data flow, auth, live updates | its page in `docs/design/` |
| Stack contents, settings, deploy, ops commands, tenancy, Jira mapping | `README.md`, and `docs/install.md` if people installing see it |
| MCP tools, resources, prompts, the command line | `docs/agent-tools.md`, and any skill in `skills/` that uses them |
| Tokens, sign-in or setup of agents | `docs/agents.md` |
| A skill | its example in `docs/skills.md` |
| What people see or do in the app | its page in `docs/` (listed in `website/src/lib/docs.ts`); pictures come later, see below |
| What happens between GitHub, tasks and people | `docs/github-cases.md`, and its drawings in `website/scripts/cases.ts` |
| A noun people meet, or what it means | `docs/words.md` |
| Something the comparison page marks for Stephen | `website/src/lib/compare.ts` |
| Versions, release notes, the release workflow | `docs/design/releases.md` |
| Security or tenancy | `blog/how-stephen-is-built.md`, which makes public claims about both |

If nothing needs to change, say so in the pull request. Describe what is built, not what is planned.

Pictures get a pull request of their own. A feature changes the words; once the features under way have merged, one pull
request retakes the pictures they made out of date (`web/scripts/doc-shots.mjs`). Pictures can't be merged, so two branches
that both retake them always conflict.

## Where code goes

Name a file after its feature, the same in every layer: `db/src/pivot/milestones.rs`, `api/src/mcp/milestones.rs`,
`api/src/tests/milestones.rs`, `web/src/app/Milestones.tsx`, `docs/design/milestones.md`. Add to the feature's file, not to
the shared one above it.

- A migration is one file in `services/db/migrations`; nothing lists it.
- An MCP tool is its description and its code in the feature's file, a line in `tools!` (`mcp.rs`), and a row in
  `docs/agent-tools.md`.
- A test that needs a service starts from `base(url)` and names only that service.

## Release notes come from pull requests

Every pull request description has a `## Release notes` section ([template](.github/pull_request_template.md)). A daily
workflow copies its bullets into `CHANGELOG.md` and raises the version, so don't edit `CHANGELOG.md` or `VERSION` for a
new change.

- Write for people who use Stephen: one plain sentence per bullet, what they can do now, no task keys or file names.
- Start a bug fix with "Fix". Write "None" for anything they wouldn't notice (refactors, tests, internal docs).
- Stephen is free, with the source on GitHub (O'Saasy license, plus a term: no hosting for others, free or paid, without
  written consent). Don't call it open source.
