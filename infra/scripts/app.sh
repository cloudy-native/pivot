#!/usr/bin/env bash
# Build the app and diff or deploy it:
#   bun run deploy
#   bun run diff
#   bun run deploy:test    a separate copy, Pivot-test, on its CloudFront address
# Settings (environment or infra/.env; the environment wins):
#   PIVOT_REGION   region of the stack (default us-east-1)
#   PIVOT_DOMAIN   the app's own address (optional); "none" takes it away again
#   PIVOT_DB_SIZE  size of the database: nano, small or large (default large)
#   PIVOT_STACK    name of the stack (default Pivot); another name is a separate copy with its own data
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."
region=${PIVOT_REGION:-us-east-1}
stack=${PIVOT_STACK:-Pivot}
domain=${PIVOT_DOMAIN:-}

if [ -n "${PIVOT_DOMAIN_PROD:-}${PIVOT_DOMAIN_DEV:-}" ] && [ -z "$domain" ]; then
  echo "PIVOT_DOMAIN_PROD and PIVOT_DOMAIN_DEV are now one setting: PIVOT_DOMAIN. Rename it in infra/.env." >&2
  exit 1
fi

if [ "$action" = diff ]; then exec bunx cdk diff "$stack" "$@"; fi

exists() { aws cloudformation describe-stacks --region "$region" --stack-name "$1" >/dev/null 2>&1; }
if [ -z "${PIVOT_STACK:-}" ] && ! exists Pivot; then
  # Before the stages were merged the stack was Pivot-prod or Pivot-dev: don't quietly start an empty one beside it.
  for old in Pivot-prod Pivot-dev; do
    if exists "$old"; then
      echo "Your Pivot is the stack $old. Set PIVOT_STACK=$old in infra/.env to keep updating it, or PIVOT_STACK=Pivot to start a new, empty one." >&2
      exit 1
    fi
  done
fi

if [ -z "$domain" ]; then
  # A forgotten setting would delete the address and strand the passkeys tied to it.
  if live=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Parameters[?ParameterKey=='HostedZoneId'].ParameterValue" --output text 2>/dev/null) && [ -n "$live" ] && [ "$live" != None ]; then
    echo "$stack has its own domain, but PIVOT_DOMAIN is not set. Set it in infra/.env, or set it to none to remove the domain." >&2
    exit 1
  fi
fi
if [ "$domain" = none ]; then domain=; fi
# Before the build, so a missing zone fails in seconds.
if [ -n "$domain" ]; then zone=$(scripts/zone.sh "$domain"); fi

bun run build:lambdas
bun run build:web
if [ -z "$domain" ]; then exec bunx cdk deploy "$stack" "$@"; fi

cert_stack="$stack-$region-Cert"
bunx cdk deploy "$cert_stack" --parameters "HostedZoneId=$zone"
cert=$(aws cloudformation describe-stacks --region us-east-1 --stack-name "$cert_stack" \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)
exec bunx cdk deploy "$stack" --parameters "HostedZoneId=$zone" --parameters "CertificateArn=$cert" "$@"
