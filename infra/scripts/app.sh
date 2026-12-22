#!/usr/bin/env bash
# Build the app and diff or deploy a stage. Run through bun, which loads infra/.env:
#   bun run deploy:prod
#   bun run diff:prod
# Settings (environment or infra/.env):
#   RELAY_REGION                          region of the stack (default us-east-1)
#   PIVOT_DOMAIN_DEV, PIVOT_DOMAIN_PROD   the stage's own address (optional); "none" takes it away again
set -euo pipefail
stage=${1:?stage (dev|prod)}
action=${2:?action (diff|deploy)}
case "$stage" in dev) domain=${PIVOT_DOMAIN_DEV:-} ;; prod) domain=${PIVOT_DOMAIN_PROD:-} ;; *) echo "unknown stage: $stage" >&2; exit 2 ;; esac
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift 2
cd "$(dirname "$0")/.."
region=${RELAY_REGION:-us-east-1}
stack="Pivot-$stage"

if [ "$action" = diff ]; then exec bunx cdk diff "$stack" "$@"; fi

if [ -z "$domain" ]; then
  # A forgotten setting would delete the address and strand the passkeys tied to it.
  if live=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Parameters[?ParameterKey=='HostedZoneId'].ParameterValue" --output text 2>/dev/null) && [ -n "$live" ] && [ "$live" != None ]; then
    name=PIVOT_DOMAIN_$(tr '[:lower:]' '[:upper:]' <<<"$stage")
    echo "$stack has its own domain, but $name is not set. Set it in infra/.env, or set it to none to remove the domain." >&2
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
