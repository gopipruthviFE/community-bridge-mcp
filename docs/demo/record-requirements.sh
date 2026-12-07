#!/usr/bin/env bash
# Records docs/demo/requirements.cast:
#   asciinema rec --cols 112 --rows 36 -i 2 -c docs/demo/record-requirements.sh docs/demo/requirements.cast
# Real commands, real output. Pacing only: a pause before each requirement (▶) so it can be read.
cd "$(dirname "$0")/../.."
export FORCE_COLOR=1
p() { printf '\033[1;32m~/community-bridge-mcp $\033[0m '; }
say() { printf '\n\033[1;36m# %s\033[0m\n' "$1"; sleep 1.8; }
typecmd() { p; local s="$1"; for ((i=0;i<${#s};i++)); do printf '%s' "${s:i:1}"; sleep 0.03; done; sleep 0.4; printf '\n'; }
pace() { while IFS= read -r l; do [[ $l == *"▶"* ]] && sleep 1.3; printf '%s\n' "$l"; sleep 0.05; done; }
clear
say "Requirements walkthrough: each check makes real MCP calls and asserts the spec (docs/SPEC.md)"
typecmd "npm run -s build && npm run -s demo:requirements"
npm run -s build && npm run -s demo:requirements 2>&1 | pace
sleep 3
say "NFR-2 / AC-15: competing approvals from 10 separate processes cannot overspend"
typecmd "./node_modules/.bin/vitest run test/concurrency.test.ts --reporter=verbose"
./node_modules/.bin/vitest run test/concurrency.test.ts --reporter=verbose
sleep 5
