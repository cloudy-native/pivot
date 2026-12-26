#!/bin/sh
# Copies what the film borrows (libraries, fonts, sound effects) out of node_modules into build/.
set -e
cd "$(dirname "$0")"
M=node_modules
mkdir -p build/lib build/assets/fonts build/assets/sfx build/compositions
cp hyperframes.json meta.json build/
cp $M/gsap/dist/gsap.min.js build/lib/
echo 'import * as THREE from "three"; window.THREE = THREE;' > build/lib/three.entry.mjs
bun build build/lib/three.entry.mjs --minify --format=iife --outfile=build/lib/three.global.js
cp $M/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2 $M/dejavu-fonts-ttf/ttf/DejaVuSans.ttf $M/dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf $M/dejavu-fonts-ttf/ttf/DejaVuSansMono-Bold.ttf build/assets/fonts/
cp $M/hyperframes/dist/skills/media-use/audio/assets/sfx/*.mp3 build/assets/sfx/
