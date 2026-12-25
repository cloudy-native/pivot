#!/usr/bin/env bash
# Build the public website and diff or deploy its stack.
#   scripts/website.sh diff
#   scripts/website.sh deploy
# The addresses, new and old, come from site.ts at the repo root; their Route 53 zones must be in this AWS account.
# The first deploy to a new address fails if its zone already has an A or AAAA record for it: delete that first.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."
check_account

read -r domain old < <(bun -e 'import { OLD_SITE_HOST, SITE_URL } from "../site"; console.log(new URL(SITE_URL).hostname, OLD_SITE_HOST)')
zone=$(scripts/zone.sh "$domain")
old_zone=$(scripts/zone.sh "$old")

# How GitHub signs in to AWS for website-ci.sh. One for the whole account, so other projects may use it too and it
# isn't part of the stack.
if [ "$action" = deploy ]; then
  providers=$(aws iam list-open-id-connect-providers --query "OpenIDConnectProviderList[].Arn" --output text)
  [[ $providers == *oidc-provider/token.actions.githubusercontent.com* ]] ||
    aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com >/dev/null
fi

bun run build:website
exec bunx cdk "$action" --app "bun bin/website.ts" PivotWebsite --parameters "SiteHostedZoneId=$zone" --parameters "HostedZoneId=$old_zone" "$@"
