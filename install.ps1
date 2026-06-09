<#
.SYNOPSIS
  Install the maintainability-review skill, workflow, dump command, and helper
  script into your Claude Code config directory.

.EXAMPLE
  .\install.ps1                  # install into $env:CLAUDE_CONFIG_DIR or ~\.claude
  .\install.ps1 -Dir C:\path     # install into a specific config dir
  .\install.ps1 -Uninstall       # remove the files this script installs
#>
[CmdletBinding()]
param(
  [string]$Dir,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot

if ($Dir) {
  $target = $Dir
} elseif ($env:CLAUDE_CONFIG_DIR) {
  $target = $env:CLAUDE_CONFIG_DIR
} else {
  $target = Join-Path $HOME '.claude'
}
$default = Join-Path $HOME '.claude'

# repo-relative path (forward slashes) -> install-relative path
$files = @(
  'skills/maintainability-review/SKILL.md',
  'workflows/maintainability-review.js',
  'commands/dump-workflow.md',
  'scripts/dump-workflow.py',
  'scripts/wftree.py'
)

function Local([string]$p) { $p -replace '/', '\' }

if ($Uninstall) {
  foreach ($f in $files) {
    $dest = Join-Path $target (Local $f)
    if (Test-Path $dest) { Remove-Item $dest -Force; "removed  $dest" }
  }
  $skillDir = Join-Path $target 'skills\maintainability-review'
  if ((Test-Path $skillDir) -and -not (Get-ChildItem $skillDir -Force)) { Remove-Item $skillDir -Force }
  "uninstalled from $target"
  return
}

"Installing into: $target"

foreach ($f in $files) {
  $dest = Join-Path $target (Local $f)
  $parent = Split-Path $dest -Parent
  New-Item -ItemType Directory -Force $parent | Out-Null
  if (Test-Path $dest) { "overwriting $dest" } else { "writing     $dest" }
  Copy-Item (Join-Path $repo (Local $f)) $dest -Force
}

# The skill + dump command reference ~/.claude/... literally. If installing to a
# non-default config dir, rewrite those references so they point at the real dir.
if ($target -ne $default) {
  foreach ($f in @('skills/maintainability-review/SKILL.md', 'commands/dump-workflow.md')) {
    $dest = Join-Path $target (Local $f)
    $forward = $target -replace '\\', '/'
    (Get-Content $dest -Raw).Replace('~/.claude', $forward) |
      Set-Content $dest -Encoding utf8 -NoNewline
  }
  "rewrote ~/.claude references -> $target in the skill + dump command"
}

@"

Done. Installed:
  - skill    maintainability-review   (trigger: "run the maintainability review")
  - workflow maintainability-review   (the multi-agent engine)
  - command  /dump-workflow           (recover a run's per-agent outputs)
  - script   dump-workflow.py
  - script   wftree.py                (agent->tool timing tree of a run)

Restart Claude Code (or start a new session) so it picks up the new skill.
"@
