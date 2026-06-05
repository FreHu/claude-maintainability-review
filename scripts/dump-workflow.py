#!/usr/bin/env python3
"""
dump-workflow.py — recover a workflow run's per-agent outputs as markdown.

Every Workflow run journals each agent's structured result to
  <session>/subagents/workflows/wf_<id>/journal.jsonl
This script renders those results to one markdown file per agent, so the
findings survive even if the final Report step crashed (e.g. a 529). No model
needed — it's a deterministic JSON->markdown dump.

Usage:
  python dump-workflow.py                 # newest run across all sessions
  python dump-workflow.py wf_aad6a746-ad8 # a specific run id
  python dump-workflow.py /full/path/to/wf_dir
  python dump-workflow.py --out D:/some/dir [run]

Output dir defaults to ./workflow-dump-<wfid>/ under the current directory.
"""
import json, os, re, sys, glob

PROJECTS = os.path.expanduser(r"~/.claude/projects")

def find_run(arg):
    if arg and os.path.isdir(arg) and os.path.exists(os.path.join(arg, "journal.jsonl")):
        return arg
    pattern = os.path.join(PROJECTS, "*", "*", "subagents", "workflows", "wf_*")
    runs = [d for d in glob.glob(pattern) if os.path.exists(os.path.join(d, "journal.jsonl"))]
    if arg:  # treat as a run id (full or prefix)
        runs = [d for d in runs if os.path.basename(d) == arg or os.path.basename(d).startswith(arg)]
        if not runs:
            sys.exit(f"no run matching {arg!r} under {PROJECTS}")
    if not runs:
        sys.exit(f"no workflow runs with a journal found under {PROJECTS}")
    return max(runs, key=lambda d: os.path.getmtime(os.path.join(d, "journal.jsonl")))

def scalar(v):
    if v is None: return "_none_"
    if isinstance(v, bool): return "yes" if v else "no"
    return str(v)

def md(v, lvl=2):
    out = []
    if isinstance(v, dict):
        for k, val in v.items():
            title = re.sub(r"(?<!^)(?=[A-Z])", " ", k).strip().capitalize()
            if isinstance(val, (dict, list)) and val:
                out.append(f"\n{'#'*min(lvl,6)} {title}\n"); out.append(md(val, lvl+1))
            else:
                out.append(f"- **{title}:** {scalar(val)}")
    elif isinstance(v, list):
        for i, item in enumerate(v):
            if isinstance(item, dict):
                head = next((item[k] for k in ("title","name","boundary","file","check","area","unit","dimension") if item.get(k)), f"Item {i+1}")
                out.append(f"\n{'#'*min(lvl,6)} {str(head)[:120]}\n"); out.append(md(item, lvl+1))
            elif isinstance(item, list):
                out.append(md(item, lvl))
            else:
                out.append(f"- {scalar(item)}")
    else:
        out.append(scalar(v))
    return "\n".join(out)

def slug(r, agent_id):
    if isinstance(r, dict):
        for k in ("boundary","dimension","area","unit","check","title","name"):
            if r.get(k):
                s = re.sub(r"[^a-z0-9]+", "-", str(r[k]).lower()).strip("-")
                if s: return s[:48]
        ks = "-".join(sorted(r.keys())[:3])
        s = re.sub(r"[^a-z0-9]+", "-", ks.lower()).strip("-")
        if s: return s[:48]
    return agent_id[:10]

def main():
    a = sys.argv[1:]
    out = None
    if "--out" in a:
        i = a.index("--out"); out = a[i+1]; del a[i:i+2]
    run = find_run(a[0] if a else None)
    wfid = os.path.basename(run)
    out = out or os.path.join(os.getcwd(), f"workflow-dump-{wfid}")
    os.makedirs(out, exist_ok=True)

    recs = [json.loads(l) for l in open(os.path.join(run, "journal.jsonl"), encoding="utf-8")]
    results = [o for o in recs if o.get("type") == "result"]
    written, errors, seen = [], [], {}
    for o in results:
        r = o.get("result"); aid = o.get("agentId", "unknown")
        base = slug(r, aid)
        n = seen.get(base, 0); seen[base] = n + 1
        fname = f"{base}.md" if n == 0 else f"{base}-{n+1}.md"
        body = md(r) if isinstance(r, dict) else f"```\n{r}\n```"
        if not isinstance(r, dict):
            errors.append(fname)
        with open(os.path.join(out, fname), "w", encoding="utf-8") as f:
            f.write(f"# {base}  ({aid})\n\n_From workflow run {wfid}, journal.jsonl — verbatim, no model re-synthesis._\n\n{body}\n")
        written.append(fname)

    idx = [f"# Workflow run {wfid} — per-agent outputs\n",
           f"Source: `{run}`\n",
           f"{len(written)} agent results dumped" + (f" ({len(errors)} were non-dict / errors)" if errors else "") + ".\n",
           "## Files\n"] + [f"- [`{f}`]({f})" for f in sorted(written)]
    open(os.path.join(out, "README.md"), "w", encoding="utf-8").write("\n".join(idx) + "\n")
    print(f"run: {run}")
    print(f"wrote {len(written)} files -> {out}")
    if errors:
        print("non-dict/error results:", ", ".join(errors))

if __name__ == "__main__":
    main()
