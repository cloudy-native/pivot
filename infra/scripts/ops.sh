#!/usr/bin/env bash
# Run a DB op on a stage via the pivot-<stage>-ops Lambda.
#   scripts/ops.sh dev migrate
#   scripts/ops.sh dev reset you@example.com   # wipe + reseed that user's workspace
#   scripts/ops.sh dev reset                   # every workspace on the stage
#   scripts/ops.sh dev export                  # JSON of all data to the backup bucket now
#   scripts/ops.sh dev restore exports/2026/12/21/pivot-dev-20261221T190000Z.json
#   scripts/ops.sh dev restore ./pivot-dev-20261221T190000Z.json   # local file: uploaded first
#   scripts/ops.sh prod release you@example.com   # let that owner back in with a new account
#   scripts/ops.sh prod release all               # every owner
# Release is for after a restore into a fresh stack, where every account is
# new: the next sign-in with the same verified email takes the workspace over.
# Reset is refused unless the stage allows it (dev only). Restore replaces ALL
# data on the stage (after saving the current data under pre-restore/) and asks
# you to type the stage name first.
set -euo pipefail
stage=${1:?stage (dev|prod)}
action=${2:?action (migrate|reset|release|export|restore)}
arg=${3:-}
region=${RELAY_REGION:-us-east-1}
fn="pivot-$stage-ops"
case "$action" in
  migrate) payload='{"action":"migrate"}' ;;
  export) payload='{"action":"export"}' ;;
  reset) payload=$(EMAIL="$arg" bun -e 'const e=process.env.EMAIL;console.log(JSON.stringify(e?{action:"reset",email:e}:{action:"reset"}))') ;;
  release)
    [ -n "$arg" ] || { echo "release needs an email, or all" >&2; exit 2; }
    payload=$(ARG="$arg" bun -e 'const a=process.env.ARG;console.log(JSON.stringify(a==="all"?{action:"release",all:true}:{action:"release",email:a}))')
    ;;
  restore)
    [ -n "$arg" ] || { echo "restore needs an S3 key or a local export file" >&2; exit 2; }
    key=$arg
    if [ -f "$arg" ]; then
      bucket=$(aws lambda get-function-configuration --region "$region" --function-name "$fn" \
        --query Environment.Variables.BACKUP_BUCKET --output text)
      key="uploads/$(date -u +%Y%m%dT%H%M%SZ)-$(basename "$arg")"
      aws s3 cp --region "$region" "$arg" "s3://$bucket/$key" >/dev/null
      echo "uploaded to s3://$bucket/$key"
    fi
    read -r -p "This replaces ALL Pivot data on $stage with $key. Type pivot-$stage to go on: " confirm
    payload=$(KEY="$key" CONFIRM="$confirm" bun -e 'console.log(JSON.stringify({action:"restore",key:process.env.KEY,confirm:process.env.CONFIRM}))')
    ;;
  *) echo "unknown action: $action" >&2; exit 2 ;;
esac
out=$(mktemp)
trap 'rm -f "$out"' EXIT
aws lambda invoke \
  --region "$region" \
  --function-name "$fn" \
  --cli-binary-format raw-in-base64-out \
  --cli-read-timeout 660 \
  --payload "$payload" \
  "$out" >/dev/null
cat "$out"; echo
grep -q '"errorMessage"' "$out" && exit 1 || true
