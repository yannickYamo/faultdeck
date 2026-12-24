#!/usr/bin/env bash
# Save complete command output and the tested adapter in a fresh staging area.
set -euo pipefail
cd "$(dirname "$0")/.."
run=$(mktemp -d)
trap 'rm -rf "$run"' EXIT
mkdir "$run/examples"
cp examples/retrying.mjs "$run/examples/"
mkdir "$run/node_modules"
ln -s "$PWD" "$run/node_modules/faultdeck"
agent="$run/examples/retrying.mjs"
out="$run/examples/recovery.mjs"
exec 3>media/commands.txt
run_step() {
  printf '%q ' "$@" >&3
  printf '\n' >&3
  "$@"
}
run_step node cli.mjs chaos "$agent" examples/trial.json >media/original.jsonl && exit 2 || test "$?" = 1
run_step node cli.mjs discover media/original.jsonl >media/discovery.json
run_step node cli.mjs diagnose media/original.jsonl >media/diagnosis.json
run_step node cli.mjs repair "$agent" examples/trial.json examples/outcomes.json "$out" >media/experiment.json
run_step node cli.mjs chaos "$out" examples/trial.json >media/recovered.jsonl
run_step node cli.mjs test media/recovered.jsonl media/original.jsonl --contract examples/outcomes.json --ci >media/release.json
cp "$out" media/recovery.mjs.txt
sed -i "s|$run/examples|examples|g;s/ *$//" media/commands.txt
cat media/experiment.json
