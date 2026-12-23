#!/usr/bin/env bash
# Runs epubcheck over the generated conformance matrix. Requires java;
# downloads (and caches) the pinned epubcheck release on first use.
set -euo pipefail
cd "$(dirname "$0")/.."

EPUBCHECK_VERSION="5.4.0"
CACHE_DIR="${EPUBCHECK_CACHE:-.epubcheck}"
JAR="$CACHE_DIR/epubcheck-$EPUBCHECK_VERSION/epubcheck.jar"

if ! command -v java >/dev/null 2>&1; then
  echo "conformance: java not found — skipping (CI runs this)"
  exit 0
fi

if [ ! -f "$JAR" ]; then
  mkdir -p "$CACHE_DIR"
  echo "downloading epubcheck $EPUBCHECK_VERSION..."
  curl -fsSL -o "$CACHE_DIR/epubcheck.zip" \
    "https://github.com/w3c/epubcheck/releases/download/v$EPUBCHECK_VERSION/epubcheck-$EPUBCHECK_VERSION.zip"
  unzip -q -o "$CACHE_DIR/epubcheck.zip" -d "$CACHE_DIR"
fi

node scripts/gen-conformance-epubs.mjs

fail=0
for f in .conformance/*.epub; do
  if java -jar "$JAR" "$f" --failonwarnings -q; then
    echo "PASS $f"
  else
    echo "FAIL $f"
    java -jar "$JAR" "$f" --failonwarnings 2>&1 | tail -20 || true
    fail=1
  fi
done
exit $fail
