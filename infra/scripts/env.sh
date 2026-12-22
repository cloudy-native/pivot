# Sourced by the other scripts: load infra/.env. `bun run` gives .env to bun programs but not to shell scripts.
# As in bun, a variable that is already set wins over the file.
# RELAY_REGION is the old name of PIVOT_REGION and still works.
if [ -z "${PIVOT_REGION+set}" ] && [ -n "${RELAY_REGION:-}" ]; then export PIVOT_REGION="$RELAY_REGION"; fi
env_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.env"
if [ -f "$env_file" ]; then
  # Patterns in variables: macOS's bash 3.2 reads them more reliably than inline ones.
  assignment='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  double='^"([^"]*)"' single="^'([^']*)'"
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ $assignment ]] || continue
    key=${BASH_REMATCH[2]} value=${BASH_REMATCH[3]}
    if [ "$key" = RELAY_REGION ]; then key=PIVOT_REGION; fi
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
