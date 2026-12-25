#!/usr/bin/env bash
# Prepare this AWS account for the CDK, once per account and region. Run it as `bun run bootstrap`.
# us-east-1 too: certificates for CloudFront live there.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
check_account
account=$(aws sts get-caller-identity --query Account --output text)
region=${STEPHEN_REGION:-us-east-1}
targets=("aws://$account/$region")
if [ "$region" != us-east-1 ]; then targets+=("aws://$account/us-east-1"); fi
# Away from cdk.json: it would run the app, which needs the Lambdas built.
cdk="$(cd "$(dirname "$0")/.." && pwd)/node_modules/.bin/cdk"
cd "$(mktemp -d)"
exec "$cdk" bootstrap "${targets[@]}" "$@"
