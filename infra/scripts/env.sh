# Sourced by the other scripts: load infra/.env. `bun run` gives .env to bun programs but not to shell scripts.
# As in bun, a variable that is already set wins over the file.
env_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.env"
if [ -f "$env_file" ]; then
  # Patterns in variables: macOS's bash 3.2 reads them more reliably than inline ones.
  assignment='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  double='^"([^"]*)"' single="^'([^']*)'"
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ $assignment ]] || continue
    key=${BASH_REMATCH[2]} value=${BASH_REMATCH[3]}
    # Ignored, a region under another name would mean a new, empty stack in the default region.
    if [[ $key == *_REGION && $key != PIVOT_REGION && $key != AWS_* ]]; then
      echo "infra/.env: $key is not a setting. The region is PIVOT_REGION." >&2
      exit 1
    fi
    # So is a misspelled one: PIIVOT_DB_SIZE=nano would leave the database large without a word.
    case $key in
      PIVOT_REGION | PIVOT_DOMAIN | PIVOT_DOMAIN_PROD | PIVOT_DOMAIN_DEV | PIVOT_STACK | PIVOT_DB_SIZE | PIVOT_PLAN | PIVOT_SIGNUPS) ;;
      PIVOT_* | *_DOMAIN | *_STACK | *_DB_SIZE | *_PLAN | *_SIGNUPS)
        echo "infra/.env: $key is not a setting. The settings are PIVOT_REGION, PIVOT_DOMAIN, PIVOT_DB_SIZE, PIVOT_PLAN, PIVOT_SIGNUPS and PIVOT_STACK." >&2
        exit 1
        ;;
    esac
    [ -z "${!key+set}" ] || continue
    if [[ $value =~ $double || $value =~ $single ]]; then
      value=${BASH_REMATCH[1]}
    else
      value=${value%%#*}
      value=${value%"${value##*[![:space:]]}"}
    fi
    export "$key=$value"
  done <"$env_file"
fi
