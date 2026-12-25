#!/usr/bin/env bash
# Let .github/workflows/website.yml deploy the website. Once, after `bun run deploy:website`, signed in to AWS and with
# `gh` signed in as the repository's owner. Safe to run again.
#   scripts/website-ci.sh
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$(dirname "$0")/.."
check_account

repo=$(bun -e 'import { REPO_URL } from "../site"; console.log(new URL(REPO_URL).pathname.slice(1))')
role=$(aws cloudformation describe-stacks --region us-east-1 --stack-name PivotWebsite \
  --query "Stacks[0].Outputs[?OutputKey=='DeployRole'].OutputValue" --output text)
[ -n "$role" ] && [ "$role" != None ] || { echo "PivotWebsite has no deploy role yet: run 'bun run deploy:website' first" >&2; exit 1; }

# Only main and release tags may use the environment that the role trusts.
env="repos/$repo/environments/website"
gh api -X PUT "$env" --input - >/dev/null <<<'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
allowed=$(gh api "$env/deployment-branch-policies" --jq '.branch_policies[] | "\(.type) \(.name)"')
for p in "branch main" "tag v*"; do
  grep -qxF "$p" <<<"$allowed" || gh api "$env/deployment-branch-policies" -f "type=${p%% *}" -f "name=${p#* }" >/dev/null
done
gh variable set WEBSITE_DEPLOY_ROLE --repo "$repo" --body "$role"
echo "Ready. Deploy with: gh workflow run website.yml --repo $repo"
