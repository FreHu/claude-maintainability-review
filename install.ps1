<#
.SYNOPSIS
  Install the maintainability-review workflow, dump command, and helper
  scripts into your Claude Code config directory.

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
  # legacy: older versions installed a skill wrapper; the workflow is now the sole surface
  $skillFile = Join-Path $target 'skills\maintainability-review\SKILL.md'
  if (Test-Path $skillFile) { Remove-Item $skillFile -Force; "removed  $skillFile" }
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

# legacy: older versions installed a skill wrapper alongside the workflow. The workflow is
# now the sole surface, so remove a stale skill on upgrade.
$skillFile = Join-Path $target 'skills\maintainability-review\SKILL.md'
if (Test-Path $skillFile) { Remove-Item $skillFile -Force }
$skillDir = Join-Path $target 'skills\maintainability-review'
if ((Test-Path $skillDir) -and -not (Get-ChildItem $skillDir -Force)) { Remove-Item $skillDir -Force }

# The dump command references ~/.claude/... literally. If installing to a non-default
# config dir, rewrite those references so they point at the real dir.
if ($target -ne $default) {
  $dest = Join-Path $target (Local 'commands/dump-workflow.md')
  $forward = $target -replace '\\', '/'
  (Get-Content $dest -Raw).Replace('~/.claude', $forward) |
    Set-Content $dest -Encoding utf8 -NoNewline
  "rewrote ~/.claude references -> $target in the dump command"
}

@"

Done. Installed:
  - workflow maintainability-review   (the multi-agent engine; trigger: "run the maintainability review")
  - command  /dump-workflow           (recover a run's per-agent outputs)
  - script   dump-workflow.py
  - script   wftree.py                (agent->tool timing tree of a run)

Restart Claude Code (or start a new session) so it picks up the new workflow.
"@
