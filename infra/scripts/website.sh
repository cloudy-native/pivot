#!/usr/bin/env bash
# Build the public website and diff or deploy its stack.
#   scripts/website.sh diff
#   scripts/website.sh deploy
# The address comes from website/src/site.ts; its Route 53 zone must be in this AWS account.
set -euo pipefail
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."

domain=$(bun -e 'import { SITE_URL } from "../website/src/site"; console.log(new URL(SITE_URL).hostname)')
# The closest parent domain with a public zone here: pivot.example.org, then example.org.
name=$domain zone=
while [[ $name == *.* ]]; do
  zone=$(aws route53 list-hosted-zones-by-name --dns-name "$name" \
    --query "HostedZones[?Name=='$name.' && !Config.PrivateZone].Id" --output text)
  [ -n "$zone" ] && break
  name=${name#*.}
done
[ -n "$zone" ] || { echo "No public Route 53 zone for $domain in this AWS account" >&2; exit 1; }
[ "$(wc -w <<<"$zone")" -eq 1 ] || { echo "More than one public zone named $name: $zone" >&2; exit 1; }
zone=${zone#/hostedzone/}
echo "$domain in zone $name ($zone)"

bun run build:website
exec bunx cdk "$action" --app "bun bin/website.ts" PivotWebsite --parameters "HostedZoneId=$zone" "$@"
