#!/usr/bin/env bash
# install.sh — install the maintainability-review workflow, dump command,
# and helper scripts into your Claude Code config directory.
#
# Usage:
#   ./install.sh                 # install into $CLAUDE_CONFIG_DIR or ~/.claude
#   ./install.sh --dir /path     # install into a specific config dir
#   ./install.sh --uninstall     # remove the files this script installs
#
# Cross-platform: works on macOS, Linux, and Git Bash on Windows.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
MODE="install"

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) TARGET="$2"; shift 2 ;;
    --uninstall) MODE="uninstall"; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

# repo-relative source -> install-relative destination
FILES=(
  "workflows/maintainability-review.js"
  "commands/dump-workflow.md"
  "scripts/dump-workflow.py"
  "scripts/wftree.py"
)

if [ "$MODE" = "uninstall" ]; then
  for f in "${FILES[@]}"; do
    if [ -f "$TARGET/$f" ]; then rm -f "$TARGET/$f"; echo "removed  $TARGET/$f"; fi
  done
  # legacy: older versions installed a skill wrapper; the workflow is now the sole surface
  if [ -f "$TARGET/skills/maintainability-review/SKILL.md" ]; then
    rm -f "$TARGET/skills/maintainability-review/SKILL.md"; echo "removed  $TARGET/skills/maintainability-review/SKILL.md"
  fi
  rmdir "$TARGET/skills/maintainability-review" 2>/dev/null || true
  echo "uninstalled from $TARGET"
  exit 0
fi

echo "Installing into: $TARGET"
DEFAULT="$HOME/.claude"

for f in "${FILES[@]}"; do
  dest="$TARGET/$f"
  mkdir -p "$(dirname "$dest")"
  [ -f "$dest" ] && echo "overwriting $dest" || echo "writing     $dest"
  cp "$REPO/$f" "$dest"
done

# legacy: older versions installed a skill wrapper alongside the workflow. The workflow is
# now the sole surface, so remove a stale skill on upgrade.
rm -f "$TARGET/skills/maintainability-review/SKILL.md" 2>/dev/null || true
rmdir "$TARGET/skills/maintainability-review" 2>/dev/null || true

# The dump command references ~/.claude/... literally. If installing to a non-default
# config dir, rewrite those references so they point at the real dir.
if [ "$TARGET" != "$DEFAULT" ]; then
  esc="${TARGET//\\/\\\\}"; esc="${esc//&/\\&}"
  sed -i.bak "s|~/.claude|$esc|g" "$TARGET/commands/dump-workflow.md" && rm -f "$TARGET/commands/dump-workflow.md.bak"
  echo "rewrote ~/.claude references -> $TARGET in the dump command"
fi

chmod +x "$TARGET/scripts/dump-workflow.py" 2>/dev/null || true
chmod +x "$TARGET/scripts/wftree.py" 2>/dev/null || true

cat <<EOF

Done. Installed:
  - workflow maintainability-review   (the multi-agent engine; trigger: "run the maintainability review")
  - command  /dump-workflow           (recover a run's per-agent outputs)
  - script   dump-workflow.py
  - script   wftree.py                (agent->tool timing tree of a run)

Restart Claude Code (or start a new session) so it picks up the new workflow.
EOF
