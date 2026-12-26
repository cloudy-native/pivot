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
#   STEPHEN_ACCOUNT  the AWS account number to insist on (optional)
#   STEPHEN_PLAN     own (default), or free for the hosted app: see docs/design/hosted.md
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (diff|deploy)}
case "$action" in diff | deploy) ;; *) echo "unknown action: $action" >&2; exit 2 ;; esac
shift
cd "$(dirname "$0")/.."
region=${STEPHEN_REGION:-us-east-1}
stack=${STEPHEN_STACK:-Stephen}
domain=${STEPHEN_DOMAIN:-}
lower() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
plan=$(lower "${STEPHEN_PLAN:-own}")

if [ -n "${PIVOT_DOMAIN_PROD:-}${PIVOT_DOMAIN_DEV:-}" ] && [ -z "$domain" ]; then
  echo "PIVOT_DOMAIN_PROD and PIVOT_DOMAIN_DEV are now one setting: STEPHEN_DOMAIN. Rename it in infra/.env." >&2
  exit 1
fi

if [ "$action" = deploy ]; then
  if [ "$(lower "${STEPHEN_SIGNUPS:-closed}")" = open ] && [ "$plan" != free ]; then
    echo "STEPHEN_SIGNUPS=open needs STEPHEN_PLAN=free, or strangers get accounts without limits. To add people you know, use: bun run ops invite <email>" >&2
    exit 1
  fi
  if [ "$plan" = free ] && [ "$region" != us-east-1 ]; then
    echo "STEPHEN_PLAN=free needs STEPHEN_REGION=us-east-1: the firewall in front of CloudFront can't be made anywhere else." >&2
    exit 1
  fi
  # Other people's data only meets released code. A -test stack is for trying the Free plan on a branch.
  if [ "$plan" = free ] && [[ $stack != *-test ]]; then
    changes=$(git status --porcelain)
    tag=$(git describe --tags --exact-match --match 'v[0-9]*' 2>/dev/null) || tag=
    if [ -n "$changes" ] || [ -z "$tag" ]; then
      echo "$stack is on the free plan, which deploys only a release without local changes. Run: git fetch --tags && git checkout <tag>" >&2
      exit 1
    fi
    echo "Deploying $tag to $stack" >&2
  fi
fi
check_account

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
  live=1
}
live=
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

# The free plan holds the API to 20 Lambdas at once by reserving them, and AWS keeps up to 100 unreserved. A new account may
# be allowed only 10 in total, which caps the API by itself: enough to set the stack up, not to open it.
unset PIVOT_API_RESERVE
if [ "$plan" = free ]; then
  limit=$(aws lambda get-account-settings --region "$region" --query AccountLimit.ConcurrentExecutions --output text)
  [[ $limit =~ ^[0-9]+$ ]] || { echo "Couldn't read this account's Lambda limit: $limit" >&2; exit 1; }
  if [ "$limit" -lt 120 ]; then
    if [ "$(lower "${STEPHEN_SIGNUPS:-closed}")" = open ]; then
      echo "This account may run only $limit Lambdas at once, and opening sign-ups needs 120. Ask AWS for more (docs/design/hosted.md), or set STEPHEN_SIGNUPS=closed." >&2
      exit 1
    fi
    echo "This account may run only $limit Lambdas at once, so none are reserved for the API. Deploy again once AWS raises it to 120 or more." >&2
    export PIVOT_API_RESERVE=none
  fi
fi

# Changing either of these by accident does harm that deploying again doesn't undo, so ask.
if [ -n "$live" ]; then
  live_host=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Outputs[?contains(OutputKey,'WebUrl')].OutputValue | [0]" --output text)
  live_host=${live_host#https://}
  # Its CloudFront address is not one it can lose.
  case "$live_host" in *.cloudfront.net | None) live_host= ;; esac
  live_plan=$(aws lambda get-function-configuration --region "$region" --function-name "$(lower "$stack")-ops" \
    --query Environment.Variables.PIVOT_PLAN --output text)
  # A stack from before there were plans.
  if [ -z "$live_plan" ] || [ "$live_plan" = None ]; then live_plan=own; fi

  if [ -n "$live_host" ] && [ -z "$domain" ]; then
    echo "$stack has its own domain, but STEPHEN_DOMAIN is not set. Set it in infra/.env, or set it to none to remove the domain." >&2
    exit 1
  fi
  changes=
  if [ -n "$live_host" ] && [ "$domain" != none ] && [ "$(lower "$domain")" != "$live_host" ]; then
    changes+="  Its address goes from $live_host to $domain. Passkeys made at the old one stop working."$'\n'
  fi
  if [ "$plan" != "$live_plan" ]; then
    changes+="  Its plan goes from $live_plan to $plan."
    if [ "$plan" = free ]; then changes+=" New accounts get limits, and nightly exports older than 35 days are deleted."; fi
    changes+=$'\n'
  fi
  if [ -n "$changes" ]; then
    printf 'This changes %s:\n%s' "$stack" "$changes" >&2
    confirm=
    read -r -p "Type $stack to go on: " confirm || true
    [ "$confirm" = "$stack" ] || { echo "Nothing was deployed." >&2; exit 1; }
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
