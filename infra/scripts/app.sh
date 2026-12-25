#!/usr/bin/env bash
# Build the app and diff or deploy it:
#   bun run deploy
#   bun run diff
#   bun run deploy:test    a separate copy, Stephen-test, on its CloudFront address
# Settings (environment or infra/.env; the environment wins; env.sh also takes their old PIVOT_ names):
#   STEPHEN_REGION   region of the stack (default us-east-1)
#   STEPHEN_DOMAIN   the app's own address (optional); "none" takes it away again
#   STEPHEN_DB_SIZE  size of the database: nano, small or large (default large)
#   STEPHEN_SIGNUPS  open lets anyone create an account; closed (default) leaves it to `bun run ops invite`
#   STEPHEN_STACK    name of the stack (default Stephen); another name is a separate copy with its own data
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."
region=${STEPHEN_REGION:-us-east-1}
stack=${STEPHEN_STACK:-Stephen}
domain=${STEPHEN_DOMAIN:-}

if [ -n "${PIVOT_DOMAIN_PROD:-}${PIVOT_DOMAIN_DEV:-}" ] && [ -z "$domain" ]; then
  echo "PIVOT_DOMAIN_PROD and PIVOT_DOMAIN_DEV are now one setting: STEPHEN_DOMAIN. Rename it in infra/.env." >&2
  exit 1
fi

# The database's name and admin are fixed when it is created, so build with the ones it has.
db_names() {
  local out status cluster
  if ! out=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].[StackStatus, Outputs[?contains(OutputKey,'ClusterArn')].OutputValue | [0]]" --output text 2>&1); then
    # No stack yet: a new database takes the default names.
    [[ $out == *"does not exist"* ]] && return
    echo "$out" >&2
    exit 1
  fi
  read -r status cluster <<<"$(tr '\n' ' ' <<<"$out")"
  if [ -z "$cluster" ] || [ "$cluster" = None ]; then
    case "$status" in ROLLBACK_COMPLETE | REVIEW_IN_PROGRESS) return ;; esac
    echo "$stack is $status and names no database. Look at it in the CloudFormation console first." >&2
    exit 1
  fi
  out=$(aws rds describe-db-clusters --region "$region" --db-cluster-identifier "$cluster" \
    --query "DBClusters[0].[DatabaseName, MasterUsername]" --output text)
  read -r PIVOT_DB_NAME PIVOT_DB_ADMIN <<<"$out"
  if [ -z "$PIVOT_DB_NAME" ] || [ "$PIVOT_DB_NAME" = None ] || [ -z "$PIVOT_DB_ADMIN" ]; then
    echo "Couldn't read the name of the database of $stack." >&2
    exit 1
  fi
  export PIVOT_DB_NAME PIVOT_DB_ADMIN
}
unset PIVOT_DB_NAME PIVOT_DB_ADMIN
db_names
db=(--parameters "$stack:DatabaseName=${PIVOT_DB_NAME:-pivot}")

if [ "$action" = diff ]; then exec bunx cdk diff "$stack" "$@"; fi

# Whether a stack exists. Any answer but yes or no stops the script: a failed look-up must not pass for "no stack yet".
exists() {
  local out
  out=$(aws cloudformation describe-stacks --region "$region" --stack-name "$1" --query "Stacks[0].StackStatus" --output text 2>&1) && return 0
  [[ $out == *"does not exist"* ]] && return 1
  echo "$out" >&2
  exit 1
}
if [ -z "${STEPHEN_STACK:-}" ] && ! exists Stephen; then
  # The stack was Pivot, and Pivot-prod or Pivot-dev before that: don't quietly start an empty one beside it.
  for old in Pivot Pivot-prod Pivot-dev; do
    if exists "$old"; then
      echo "Your Stephen is the stack $old. Set STEPHEN_STACK=$old in infra/.env to keep updating it, or STEPHEN_STACK=Stephen to start a new, empty one." >&2
      exit 1
    fi
  done
fi

if [ -z "$domain" ]; then
  # A forgotten setting would delete the address and strand the passkeys tied to it.
  if live=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Parameters[?ParameterKey=='HostedZoneId'].ParameterValue" --output text 2>/dev/null) && [ -n "$live" ] && [ "$live" != None ]; then
    echo "$stack has its own domain, but STEPHEN_DOMAIN is not set. Set it in infra/.env, or set it to none to remove the domain." >&2
    exit 1
  fi
fi
if [ "$domain" = none ]; then domain=; fi
# Before the build, so a missing zone fails in seconds.
if [ -n "$domain" ]; then zone=$(scripts/zone.sh "$domain"); fi

bun run build:lambdas
bun run build:web
if [ -z "$domain" ]; then exec bunx cdk deploy "$stack" "${db[@]}" "$@"; fi

cert_stack="$stack-$region-Cert"
bunx cdk deploy "$cert_stack" --parameters "HostedZoneId=$zone"
cert=$(aws cloudformation describe-stacks --region us-east-1 --stack-name "$cert_stack" \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)
exec bunx cdk deploy "$stack" "${db[@]}" --parameters "HostedZoneId=$zone" --parameters "CertificateArn=$cert" "$@"
