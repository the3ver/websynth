# Sourced by the Stop and PostToolUse hooks.
# repo_root <dir>: toplevel of the git checkout holding <dir>, only when that is this repository's main checkout
# or one of its worktrees. The hooks run code from that tree, so nothing else qualifies. `git worktree list`
# is stricter than comparing git-common-dir, which a stray .git file pointing here would pass.
# Windows passes paths with backslashes.
hooks_dir=$(dirname "${BASH_SOURCE[0]//\\//}")

repo_root() {
  local top
  [ -n "$1" ] || return 1
  top=$(git -C "${1//\\//}" rev-parse --show-toplevel 2>/dev/null) || return 1
  git -C "$hooks_dir" worktree list --porcelain 2>/dev/null | grep -xF "worktree $top" > /dev/null || return 1
  printf '%s\n' "$top"
}

# json_field <json> <key>[.<key>]: the string at that path, empty when missing or not JSON
json_field() {
  printf '%s' "$1" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const v=process.argv[1].split(".").reduce((o,k)=>o[k],JSON.parse(d));process.stdout.write(typeof v==="string"?v:"")}catch{}})' "$2"
}
