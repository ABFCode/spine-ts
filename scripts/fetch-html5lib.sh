#!/usr/bin/env bash
# Vendors the html5lib tokenizer conformance files used by test/tokenizer.test.ts.
set -euo pipefail
cd "$(dirname "$0")/../test/html5lib"
for f in test1 test2 test3 test4 entities numericEntities unicodeChars; do
  curl -fsSL -o "$f.test" "https://raw.githubusercontent.com/html5lib/html5lib-tests/master/tokenizer/$f.test"
  echo "fetched $f.test"
done
wc -c ./*.test
