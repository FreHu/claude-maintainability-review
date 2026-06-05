---
description: Dump a workflow run's per-agent outputs to markdown (recovers findings even if the final report crashed)
argument-hint: "[wf_runId | run-dir path] (optional — defaults to the newest run)"
allowed-tools: Bash(python:*), Bash(py:*)
---

Run the workflow-dump helper to recover a Workflow run's per-agent results as one markdown file per agent (plus an index). This reads the run's `journal.jsonl` and renders it deterministically — no model re-synthesis — so findings survive even if the final Report step crashed (e.g. a 529).

Execute:

```bash
python ~/.claude/scripts/dump-workflow.py $ARGUMENTS
```

Notes:
- With no argument it picks the **newest** run across all sessions. Pass a `wf_<id>` (full or prefix) or a run-dir path to target a specific run.
- Output goes to `./workflow-dump-<wfid>/` under the current directory unless the script is given `--out <dir>` (you can append that to `$ARGUMENTS`).
- If `python` isn't found, retry with `py`.

After it runs, report the output directory and file count, and call out any results the script flagged as non-dict / errors (these are usually the crashed final agent). If there's an obvious headline file (e.g. a worst-boundary or a critic/investigation finding), point the user to it.
