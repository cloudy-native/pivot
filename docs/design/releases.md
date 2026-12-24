# Versions and releases

`VERSION` holds the current version. The API reports it (`/api/health` and MCP's `serverInfo`) and the app shows it in
Settings; the versions in `Cargo.toml` and the `package.json` files mean nothing. `CHANGELOG.md` holds the notes, and the
website turns it into `/releases/`.

Every day at 16:00 UTC a GitHub workflow (`release.yml`) runs `scripts/release.ts`:

1. It finds the pull requests merged since `VERSION` last changed and takes the bullets under **Release notes** in each
   description, as they read at that moment. "None" adds nothing. Without the section, the title stands in.
2. With no notes there is no release. If every note starts with "Fix" the patch number goes up, otherwise the minor one.
   A major version is started by hand: Actions, release, Run workflow.
3. It commits `CHANGELOG.md` and `VERSION` straight to `main`, then tags `v1.2.3` and makes a GitHub release.

A release deploys nothing. The app and the website change when their owner next deploys them.
