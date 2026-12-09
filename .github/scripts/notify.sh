#!/usr/bin/env bash
# Posts a workflow result to the chatbot's Discord channel.
# Usage: notify.sh <ok|fail> <deploy|index> <headline> [detail]
set -euo pipefail

status="$1"; kind="$2"; headline="$3"; detail="${4:-}"

# No secret (a fork, or before it's configured): skip, don't fail.
if [[ -z "${DISCORD_WEBHOOK_URL:-}" ]]; then
  echo "::warning::DISCORD_WEBHOOK_URL is not set; skipping notification"
  exit 0
fi

ok_deploy=(
  "The chatbot shipped. It still won't tell anyone your salary."
  "Built on the first try. Suspicious, but fine."
  "Deployed. The robot is live and only slightly smug about it."
)
ok_index=(
  "Re-indexed. 768 numbers per chunk and none of them about you personally."
  "The index is fresh. The jokes are not."
  "Vectors updated. Somewhere, a cosine got a little closer to the truth."
)
fail=(
  "It broke. Ask the chatbot why. Oh wait."
  "Red X. The similarity score between this and working is low."
  "Failed. Even Gemma would refuse to cover for this one."
)

case "$status" in
  ok)   marker='[OK]';   pool_name="ok_${kind}" ;;
  fail) marker='[FAIL]'; pool_name='fail' ;;
  *)    echo "unknown status: $status" >&2; exit 1 ;;
esac
declare -n pool="$pool_name"
roast="${pool[RANDOM % ${#pool[@]}]}"

run_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
content="**${roast}**
${marker} ${headline} · \`${GITHUB_SHA::7}\`"
if [[ -n "$detail" ]]; then
  content+="
${detail}"
fi
content+="
<${run_url}>"

# jq builds the JSON, so quotes or newlines in the text can't break it.
# allowed_mentions blocks any @everyone that sneaks into a message.
# Shows as the sender's name; GITHUB_WORKFLOW is the workflow's `name:` line.
jq -n --arg content "$content" --arg username "Chatbot · ${GITHUB_WORKFLOW}" \
  '{content: $content, username: $username, allowed_mentions: {parse: []}}' \
  | curl -fsS -X POST -H 'Content-Type: application/json' --data @- "$DISCORD_WEBHOOK_URL"
