#!/usr/bin/env bash
# Fail fast, with the fix, when a build prerequisite is missing.
set -euo pipefail
missing=0
need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "error: '$1' not found. $2" >&2
    missing=1
  fi
}
need cargo "Install Rust: https://rustup.rs"
need cargo-lambda "Install it: brew tap cargo-lambda/cargo-lambda && brew install cargo-lambda (or: uv tool install cargo-lambda)"
if command -v rustup >/dev/null 2>&1 && ! rustup target list --installed | grep -qx aarch64-unknown-linux-gnu; then
  echo "error: Rust target aarch64-unknown-linux-gnu missing. Run: rustup target add aarch64-unknown-linux-gnu" >&2
  missing=1
fi
exit $missing
