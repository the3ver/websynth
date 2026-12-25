#!/usr/bin/env bash
# Claude Code Stop hook: runs the quiet check at the end of a turn, exit 2 sends the agent back with the findings.
# Skips states already checked: fingerprint = HEAD + diff against HEAD + untracked files, kept in .git/claude-check-state.
# A red state is checked once; if the agent stops again without changing anything, the hook lets it stop (no loop).
# Checks the tree the agent works in: `cwd` of the hook input, which follows a switch into a worktree while
# CLAUDE_PROJECT_DIR stays on the start folder (the fallback when cwd is outside this repository).
# CHECK_CMD overrides the check (tests use a stand-in).
set -uo pipefail
input=$(cat)
source "$(dirname "${BASH_SOURCE[0]//\\//}")/repo-root.sh"
root=$(repo_root "$(json_field "$input" cwd)") || root=$(repo_root "${CLAUDE_PROJECT_DIR:-}") ||
  root=$(repo_root "$PWD") || exit 0
cd "$root" || exit 0
check=${CHECK_CMD:-bash scripts/check.sh}
state="$(git rev-parse --absolute-git-dir)/claude-check-state"

fingerprint() {
  {
    git rev-parse HEAD 2>/dev/null
    git diff HEAD --binary 2>/dev/null
    git ls-files --others --exclude-standard -z | xargs -0 -r sha1sum
  } | sha1sum | cut -d' ' -f1
}

fp=$(fingerprint)
last=$(cat "$state" 2>/dev/null || true)
[ "$last" = "green $fp" ] && exit 0
if [ "$last" = "red $fp" ] && printf '%s' "$input" | grep -q '"stop_hook_active": *true'; then
  exit 0
fi

out=$($check 2>&1)
if [ $? -eq 0 ]; then
  echo "green $fp" > "$state"
  exit 0
fi
echo "red $fp" > "$state"
printf '%s\n' "$out" >&2
exit 2
