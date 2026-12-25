#!/usr/bin/env bash
# Make the website's copy of the explainer video, and its poster, from a full-size render.
# Usage: video/web.sh [render.mp4] [second to take the poster from]      (needs ffmpeg)
set -euo pipefail
cd "$(dirname "$0")"
in="${1:-stephen-day.mp4}"
at="${2:-16.6}"
ffmpeg -v error -y -i "$in" -map 0:v:0 -map 0:a:0 -map_metadata -1 -c:v libx264 -preset slow -crf 31 -pix_fmt yuv420p \
  -c:a aac -b:a 96k -movflags +faststart web/stephen-day.mp4
ffmpeg -v error -y -ss "$at" -i "$in" -frames:v 1 -vf scale=1600:-2 -c:v libwebp -quality 82 web/stephen-day.webp
ls -l web
