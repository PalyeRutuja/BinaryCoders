#!/usr/bin/bash
set -x

echo "CHECK STARTED"

export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"
export ENGINE_CMD="npx tsx server.ts"
export PORT=18787
export SEARCH_INDEX=demo.json
export MODE=check
export QUERY="Freight cutoff"

echo "NODE:"
command -v node
node -v

echo "RUNNING BENCHMARK:"
./.local/run-benchmark.sh

RESULT=$?
echo "BENCHMARK EXIT CODE: $RESULT"
exit $RESULT
