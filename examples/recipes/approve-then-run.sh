#!/bin/sh
# Runs a command only after a person has approved that exact command.
#
#   approve-then-run.sh "Why this, why now" -- command [arguments...]
#
# HUMAN_REVIEW_TOKEN   the app's token (needed)
# HUMAN_REVIEW_URL     default http://127.0.0.1:7806
# HUMAN_REVIEW_KIND    default deploy.release. The app must be allowed to ask for it
# HUMAN_REVIEW_KEY     your own id for this run, so that running it again doesn't ask twice
# HUMAN_REVIEW_TIMEOUT seconds to wait for the answer, default 3600
#
# Exit code: the command's, or 1 if it was not approved. Nothing runs without an approval.
set -eu

[ "$#" -ge 3 ] && [ "$2" = "--" ] || { echo "Usage: $0 \"why\" -- command [arguments...]" >&2; exit 2; }
why=$1
shift 2
cli="$(dirname "$0")/../../src/cli.ts"
hr() { node "$cli" "$@"; }
json() { script=$1; shift; node -e "$script" -- "$@"; }

# The person sees the command and the folder exactly, quoted as a shell would need them.
request=$(json '
  const [why, kind, key, folder, ...command] = process.argv.slice(1);
  const q = String.fromCharCode(39);
  const quote = (word) => /^[\w@%+=:,./-]+$/.test(word) ? word : q + word.replaceAll(q, q + "\\" + q + q) + q;
  console.log(JSON.stringify({
    kind, why, key: key || undefined, askedBy: "approve-then-run.sh",
    content: { type: "fields", title: `Run ${command[0].split("/").at(-1)}`, fields: [
      { label: "Command", value: command.map(quote).join(" "), format: "code" },
      { label: "Folder", value: folder, format: "code" },
    ] },
  }));
' "$why" "${HUMAN_REVIEW_KIND:-deploy.release}" "${HUMAN_REVIEW_KEY:-}" "$PWD" "$@")

asked=$(printf '%s' "$request" | hr ask)
id=$(printf '%s' "$asked" | json 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).requestId)')
echo "Asked for approval: $id. Waiting for the answer." >&2

if ! hr wait "$id" --timeout "${HUMAN_REVIEW_TIMEOUT:-3600}" >&2; then
  echo "Not approved, so nothing ran." >&2
  exit 1
fi

# Uses the approval, once, and runs only if it covers this exact command.
used=$(hr use "$id")
id=$(printf '%s' "$used" | json 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).requestId)')
if ! printf '%s' "$used" | json '
  const used = JSON.parse(require("fs").readFileSync(0, "utf8")).content;
  process.exit(JSON.stringify(used) === JSON.stringify(JSON.parse(process.argv[1]).content) ? 0 : 1);
' "$request"; then
  hr result "$id" failed >/dev/null
  echo "The approval covers other content, so nothing ran." >&2
  exit 1
fi

status=0
# The command doesn't get the token: it could ask for approvals with it.
(unset HUMAN_REVIEW_TOKEN; "$@") || status=$?
if [ "$status" -eq 0 ]; then outcome=sent; else outcome=failed; fi
hr result "$id" "$outcome" >/dev/null || echo "The command ran and ended with $status, but this could not be reported for $id." >&2
exit "$status"
