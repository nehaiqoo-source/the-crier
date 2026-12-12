#!/bin/sh
# Local testing helper: runs the agent every N seconds (default 300 = 5 min) so
# data/log.json fills up with a few real calls without waiting for the eventual
# GitHub Actions schedule. Ctrl+C to stop.
#
#   scripts/loop.sh            # every 5 minutes
#   scripts/loop.sh 60         # every 60 seconds
INTERVAL="${1:-300}"
cd "$(dirname "$0")/.."
while true; do
  node --env-file-if-exists=.env.local scripts/agent.ts
  echo "sleeping ${INTERVAL}s..."
  sleep "$INTERVAL"
done
