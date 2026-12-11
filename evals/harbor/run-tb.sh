#!/usr/bin/env bash
# Run a Terminal-Bench 2.1 task list through Harbor with the Gezel adapter.
#
#   evals/harbor/run-tb.sh <task list> <job name> <model id> [harbor run options]
#
#   evals/harbor/run-tb.sh evals/harbor/tasks/tb21-local10.txt qwen4-local10 \
#     qwen4-35b-a3b-q4 --ak context_window=262144 --ak server_type=llama-cpp
#
# GEZEL_HARBOR_SERVER is the model's endpoint as the task containers see it
# (default http://host.docker.internal:8091/v1). GEZEL_SERVER_KEY is its key:
# the adapter reads it from this environment, so it never appears on a command
# line (a server without a key accepts the default, "local"). Trials run one at
# a time (GEZEL_HARBOR_CONCURRENCY, or -n): Harbor's default of four would queue
# behind a server with one slot and run out of time. Results land in
# evals/harbor/.cache/jobs/<job name>. See README.md.
set -euo pipefail

if [ "$#" -lt 3 ]; then
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
list="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
job="$2"
model="$3"
shift 3

tasks=()
while IFS= read -r task || [ -n "$task" ]; do
  task="${task%%#*}"
  task="${task//[[:space:]]/}"
  [ -n "$task" ] && tasks+=(-i "$task")
done < "$list"
[ "${#tasks[@]}" -gt 0 ] || { echo "no tasks in $list" >&2; exit 2; }
[ -d "$here/.cache/tb21/tasks" ] || { echo "Terminal-Bench 2.1 is not in $here/.cache/tb21 (see README.md)" >&2; exit 2; }

export GEZEL_SERVER_KEY="${GEZEL_SERVER_KEY:-local}"
cd "$here"
PYTHONPATH="$here" exec uvx --from harbor==0.28.0 harbor run -q \
  -p .cache/tb21/tasks "${tasks[@]}" \
  -a gezel_agent:GezelAgent -m "$model" \
  --ak "server_url=${GEZEL_HARBOR_SERVER:-http://host.docker.internal:8091/v1}" \
  -n "${GEZEL_HARBOR_CONCURRENCY:-1}" \
  -o .cache/jobs --job-name "$job" "$@"
