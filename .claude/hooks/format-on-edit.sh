#!/usr/bin/env bash
# Claude Code PostToolUse hook (Edit|Write): formats the edited file with Prettier, silently.
# Only JS files in this repository or one of its worktrees, formatted with the tools of the checkout that holds
# the file (.prettierignore keeps HTML/CSS/MD out); never blocks the agent.
input=$(cat)
source "$(dirname "${BASH_SOURCE[0]//\\//}")/repo-root.sh"
file=$(json_field "$input" tool_input.file_path)
file=${file//\\//}
case "$file" in
  *.js) ;;
  *) exit 0 ;;
esac
[ -f "$file" ] || exit 0
dir=$(dirname "$file")
root=$(repo_root "$dir") || exit 0
[ -x "$root/node_modules/.bin/prettier" ] || exit 0
# path relative to the checkout: the given one may reach it through a symlink, which would dodge the ignore files
rel=$(git -C "$dir" rev-parse --show-prefix)$(basename "$file")
cd "$root" && node_modules/.bin/prettier --write --log-level silent "$rel" > /dev/null 2>&1
exit 0
