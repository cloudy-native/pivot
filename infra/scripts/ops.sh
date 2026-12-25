#!/usr/bin/env bash
# Run a DB op via the stack's ops Lambda. STEPHEN_STACK picks the stack (default Pivot).
#   bun run ops migrate
#   bun run ops export                  # JSON of all data to the backup bucket now
#   bun run ops restore exports/2026/12/21/pivot-20261221T190000Z.json
#   bun run ops restore ./pivot-20261221T190000Z.json   # local file: uploaded first
#   bun run ops release you@example.com # let that owner back in with a new account
#   bun run ops release all             # every owner
#   bun run ops invite you@example.com  # make an account and mail it a temporary password; again to resend
# Release is for after a restore into a fresh stack, where every account is
# new: the next sign-in with the same verified email takes the workspace over.
# Restore replaces ALL data (after saving the current data under pre-restore/)
# and asks you to type the stack's name first.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
action=${1:?action (migrate|invite|release|export|restore)}
arg=${2:-}
region=${STEPHEN_REGION:-us-east-1}
name=$(tr '[:upper:]' '[:lower:]' <<<"${STEPHEN_STACK:-Pivot}")
fn="$name-ops"
case "$action" in
  invite)
    # Not a database op: Cognito makes the account, whether or not sign-ups are open.
    [[ $arg == ?*@?* ]] || { echo "invite needs an email" >&2; exit 2; }
    pool=$(aws cloudformation describe-stacks --region "$region" --stack-name "${STEPHEN_STACK:-Pivot}" \
      --query "Stacks[0].Outputs[?contains(OutputKey,'UserPoolId')].OutputValue" --output text)
    [ -n "$pool" ] && [ "$pool" != None ] || { echo "Couldn't find the user pool of ${STEPHEN_STACK:-Pivot}." >&2; exit 1; }
    create=(aws cognito-idp admin-create-user --region "$region" --user-pool-id "$pool" --username "$arg")
    # The password goes to that inbox, so using it proves the address, as a sign-up code does.
    if out=$("${create[@]}" --user-attributes "Name=email,Value=$arg" Name=email_verified,Value=true 2>&1); then
      echo "Invited $arg."
    elif [[ $out == *UsernameExistsException* ]]; then
      # Works until they have chosen a password; after that Cognito says so.
      "${create[@]}" --message-action RESEND >/dev/null
      echo "Sent $arg a new invitation."
    else
      echo "$out" >&2
      exit 1
    fi
    exit
    ;;
  migrate) payload='{"action":"migrate"}' ;;
  export) payload='{"action":"export"}' ;;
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
    read -r -p "This replaces ALL Stephen data in $name with $key. Type $name to go on: " confirm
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
