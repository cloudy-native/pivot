# Sourced by app.sh and ops.sh after env.sh: sets `region`, and `stack` to the stack to work on, which CDK gets as STEPHEN_STACK.
# Without the setting, that is the stack this account has. Stacks made before the product was called Stephen are named
# Pivot, and keep the name: under another one CloudFormation would start an empty stack beside them.
region=${STEPHEN_REGION:-us-east-1}
stack=${STEPHEN_STACK:-}

# Whether a stack exists. Any answer but yes or no stops the script: a failed look-up must not pass for "no stack yet".
stack_exists() {
  local out
  out=$(aws cloudformation describe-stacks --region "$region" --stack-name "$1" --query "Stacks[0].StackStatus" --output text 2>&1) && return 0
  [[ $out == *"does not exist"* ]] && return 1
  echo "$out" >&2
  exit 1
}

if [ -z "$stack" ]; then
  stack=Stephen
  if stack_exists Pivot; then
    if stack_exists Stephen; then
      echo "There are two stacks in $region, Pivot and Stephen. Set STEPHEN_STACK in infra/.env to the one you use." >&2
      exit 1
    fi
    stack=Pivot
  elif ! stack_exists Stephen; then
    # Before the stages were merged the stack was Pivot-prod or Pivot-dev: don't quietly start an empty one beside it.
    for old in Pivot-prod Pivot-dev; do
      if stack_exists "$old"; then
        echo "Your Stephen is the stack $old. Set STEPHEN_STACK=$old in infra/.env to keep updating it, or STEPHEN_STACK=Stephen to start a new, empty one." >&2
        exit 1
      fi
    done
  fi
fi
export STEPHEN_STACK=$stack
