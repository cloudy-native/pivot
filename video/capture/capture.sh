#!/bin/sh
# Retakes states/ from the real app: runs a copy of web/ with the film's own projects (seed.ts) and saves its pages.
#   PLAYWRIGHT=/tmp/shots bun run capture     (npm i --no-save --prefix /tmp/shots playwright)
set -e
cd "$(dirname "$0")/../.."
T=$(mktemp -d)
trap 'kill $PID 2>/dev/null; rm -rf "$T"' EXIT
git ls-files -z web VERSION logo.ts site.ts | tar --null -cf - -T - | tar -xf - -C "$T"
cp video/capture/seed.ts "$T/web/src/data/seed.ts"
cp video/capture/doc-demo.mjs video/capture/film.mjs "$T/web/scripts/"
mkdir "$T/out"
(cd "$T/web" && bun install --frozen-lockfile)
(cd "$T/web" && exec bun node_modules/vite/bin/vite.js --port 5198 --strictPort) & PID=$!
until curl -sfo /dev/null http://localhost:5198/; do kill -0 $PID; sleep 1; done
PIVOT_URL=http://localhost:5198/ OUT="$T/out/" node "$T/web/scripts/film.mjs"
NOW=2026-12-24T18:15:00Z PIVOT_URL=http://localhost:5198/ OUT="$T/out/" node "$T/web/scripts/film.mjs" history
[ -z "$SHOTS" ] || cp "$T"/out/*.png "$SHOTS"
cp "$T"/out/*.html "$T/out/app.css" video/states/
