#!/usr/bin/env bash
# Build the public website and diff or deploy its stack.
#   scripts/website.sh diff
#   scripts/website.sh deploy
# The address comes from site.ts at the repo root; its Route 53 zone must be in this AWS account.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."

domain=$(bun -e 'import { SITE_URL } from "../site"; console.log(new URL(SITE_URL).hostname)')
zone=$(scripts/zone.sh "$domain")

bun run build:website
exec bunx cdk "$action" --app "bun bin/website.ts" PivotWebsite --parameters "HostedZoneId=$zone" "$@"
