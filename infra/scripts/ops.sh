#!/usr/bin/env bash
# Run a DB op on a stage via the relay-<stage>-ops Lambda.
#   scripts/ops.sh dev migrate
#   scripts/ops.sh dev reset you@example.com   # wipe + reseed that user's workspace
#   scripts/ops.sh dev reset                   # every workspace on the stage
# Reset is refused unless the stage allows it (dev only).
set -euo pipefail
stage=${1:?stage (dev|prod)}
action=${2:?action (migrate|reset)}
email=${3:-}
case "$action" in
  migrate) payload='{"action":"migrate"}' ;;
  reset) payload=$(EMAIL="$email" bun -e 'const e=process.env.EMAIL;console.log(JSON.stringify(e?{action:"reset",email:e}:{action:"reset"}))') ;;
  *) echo "unknown action: $action" >&2; exit 2 ;;
esac
out=$(mktemp)
trap 'rm -f "$out"' EXIT
aws lambda invoke \
  --region "${RELAY_REGION:-us-east-1}" \
  --function-name "relay-$stage-ops" \
  --cli-binary-format raw-in-base64-out \
  --cli-read-timeout 360 \
  --payload "$payload" \
  "$out" >/dev/null
cat "$out"; echo
grep -q '"errorMessage"' "$out" && exit 1 || true
