#!/usr/bin/env bash
# Put a built website in the live stack's bucket and have CloudFront fetch it again. The files alone: what the stack is
# made of changes with website.sh. For .github/workflows/website.yml, whose AWS role may do no more than this.
#   scripts/website-upload.sh ../website/dist
set -euo pipefail
dist=${1:?built website, such as website/dist}
# Pages are pruned, so an incomplete build would take the site down.
for f in index.html 404.html _astro .well-known; do
  [ -e "$dist/$f" ] || { echo "$dist/$f is missing: not a whole build" >&2; exit 1; }
done

output() {
  local v
  v=$(aws cloudformation describe-stacks --region us-east-1 --stack-name PivotWebsite \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text)
  [ -n "$v" ] && [ "$v" != None ] || { echo "PivotWebsite has no output $1: run 'bun run deploy:website' once" >&2; exit 1; }
  echo "$v"
}
bucket=$(output Bucket)
distribution=$(output Distribution)

# The same two steps, in the same order, as lib/constructs/static-site.ts.
aws s3 sync "$dist/_astro" "s3://$bucket/_astro" --no-progress --cache-control "public, max-age=31536000, immutable"
aws s3 sync "$dist" "s3://$bucket" --no-progress --delete --exclude "_astro/*" \
  --cache-control "public, max-age=0, s-maxage=31536000, must-revalidate"
id=$(aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/*" --query Invalidation.Id --output text)
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$id"
echo "Live."
