# Sourced by the other scripts: load infra/.env. `bun run` gives .env to bun programs but not to shell scripts.
# As in bun, a variable that is already set wins over the file.
# Settings were PIVOT_... before the product was called Stephen. Those names still work: they set the STEPHEN_ one unless
# it is set in the same place, and the environment wins over the file whichever name each uses.
settings="REGION DOMAIN STACK DB_SIZE PLAN SIGNUPS"
# STEPHEN_ACCOUNT came later and has no old name.
old_names=
# use_old <prefix>: STEPHEN_X takes the value of <prefix>PIVOT_X if it has none.
use_old() {
  local s old new
  for s in $settings; do
    old=$1PIVOT_$s new=STEPHEN_$s
    [ -n "${!old+set}" ] || continue
    [[ " $old_names " == *" PIVOT_$s "* ]] || old_names="${old_names:+$old_names }PIVOT_$s"
    [ -n "${!new+set}" ] || export "$new=${!old}"
  done
}
use_old ""

env_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.env"
if [ -f "$env_file" ]; then
  # Patterns in variables: macOS's bash 3.2 reads them more reliably than inline ones.
  assignment='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  double='^"([^"]*)"' single="^'([^']*)'"
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ $assignment ]] || continue
    key=${BASH_REMATCH[2]} value=${BASH_REMATCH[3]}
    var=$key
    case $key in
      STEPHEN_REGION | STEPHEN_DOMAIN | STEPHEN_STACK | STEPHEN_DB_SIZE | STEPHEN_PLAN | STEPHEN_SIGNUPS | STEPHEN_ACCOUNT) ;;
      # Kept aside until the whole file is read: a new name further down wins.
      PIVOT_REGION | PIVOT_DOMAIN | PIVOT_STACK | PIVOT_DB_SIZE | PIVOT_PLAN | PIVOT_SIGNUPS) var=file_$key ;;
      # app.sh says what became of these.
      PIVOT_DOMAIN_PROD | PIVOT_DOMAIN_DEV) ;;
      AWS_*REGION) ;;
      # Ignored, a region under another name would mean a new, empty stack in the default region.
      *_REGION)
        echo "infra/.env: $key is not a setting. The region is STEPHEN_REGION." >&2
        exit 1
        ;;
      # So is a misspelled one: STEPHN_DB_SIZE=nano would leave the database large without a word.
      STEPHEN_* | PIVOT_* | *_DOMAIN | *_STACK | *_DB_SIZE | *_PLAN | *_SIGNUPS)
        echo "infra/.env: $key is not a setting. The settings are STEPHEN_REGION, STEPHEN_DOMAIN, STEPHEN_DB_SIZE, STEPHEN_PLAN, STEPHEN_SIGNUPS, STEPHEN_STACK and STEPHEN_ACCOUNT." >&2
        exit 1
        ;;
    esac
    [ -z "${!var+set}" ] || continue
    if [[ $value =~ $double || $value =~ $single ]]; then
      value=${BASH_REMATCH[1]}
    else
      value=${value%%#*}
      value=${value%"${value##*[![:space:]]}"}
    fi
    if [ "$var" = "$key" ]; then export "$key=$value"; else printf -v "$var" %s "$value"; fi
  done <"$env_file"
  use_old file_
fi
if [ -n "$old_names" ]; then
  echo "Old setting names, which still work: $old_names. They now start with STEPHEN_ instead of PIVOT_." >&2
fi

# Stop unless the AWS CLI is signed in to STEPHEN_ACCOUNT, if that is set. An AWS_PROFILE left in the shell wins over the one
# in the file, so the file alone can't say which account a command reaches.
check_account() {
  local account
  [ -n "${STEPHEN_ACCOUNT:-}" ] || return 0
  account=$(aws sts get-caller-identity --query Account --output text)
  [ "$account" = "$STEPHEN_ACCOUNT" ] && return 0
  echo "You are signed in to AWS account $account, but STEPHEN_ACCOUNT is $STEPHEN_ACCOUNT. Check AWS_PROFILE${AWS_PROFILE:+ (now $AWS_PROFILE)}." >&2
  exit 1
}
