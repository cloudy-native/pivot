#!/usr/bin/env bash
# Print the id of the public Route 53 zone in this AWS account that holds a domain.
#   scripts/zone.sh pivot.example.org
set -euo pipefail
domain=${1:?domain}
# The closest parent domain with a public zone here: pivot.example.org, then example.org.
name=$domain zone=
while [[ $name == *.* ]]; do
  zone=$(aws route53 list-hosted-zones-by-name --dns-name "$name" \
    --query "HostedZones[?Name=='$name.' && !(Config.PrivateZone)].Id" --output text)
  [ -n "$zone" ] && break
  name=${name#*.}
done
[ -n "$zone" ] || { echo "No public Route 53 zone for $domain in this AWS account" >&2; exit 1; }
[ "$(wc -w <<<"$zone")" -eq 1 ] || { echo "More than one public zone named $name: $zone" >&2; exit 1; }
zone=${zone#/hostedzone/}
echo "$domain in zone $name ($zone)" >&2
echo "$zone"
