#!/usr/bin/env bash
# Records docs/demo/demo.cast: asciinema rec --cols 112 --rows 36 -i 2 -c docs/demo/record-demo.sh docs/demo/demo.cast
# Scripted terminal session: real commands, real output.
# Only pacing is added (pause before each "==" section of the demo) so it can be read.
cd "$(dirname "$0")/../.."
export FORCE_COLOR=1
p() { printf '\033[1;32m~/community-bridge-mcp $\033[0m '; }
say() { printf '\n\033[1;36m# %s\033[0m\n' "$1"; sleep 1.5; }
run() {
  p; local s="$1"
  for ((i=0;i<${#s};i++)); do printf '%s' "${s:i:1}"; sleep 0.03; done
  sleep 0.4; printf '\n'
  eval "$1"
  sleep 1.5
}
pace() { while IFS= read -r l; do [[ $l == "== "* ]] && sleep 1.6; printf '%s\n' "$l"; sleep 0.04; done; }
clear
say "Community Bridge MCP server: setup, tests and MCP client demo"
run "node -v"
run "npm ci --no-audit --no-fund --progress=false --loglevel=error"
run "npm run -s build"
say "Reset + seed the database (separate from normal startup)"
run "npm run -s db:reset"
say "All tests: unit, DB guards, multi-process concurrency, MCP end-to-end over stdio"
run "npm test -s -- --reporter=verbose"
say "MCP client demo over stdio (no LLM): discover tools -> submit -> approve -> pay -> summary"
p; s="npm run -s demo"; for ((i=0;i<${#s};i++)); do printf '%s' "${s:i:1}"; sleep 0.03; done; printf '\n'
npm run -s demo 2>&1 | pace
sleep 4
