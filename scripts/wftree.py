#!/usr/bin/env python3
"""wftree.py — full agent->tool tree of a workflow run, with runtimes stamped.

Seeded from wfperf.py; extends it from phase-level timing down to TOOL-level:
each agent's tool calls get exec time (tool_use -> tool_result gap), plus a
model+overhead figure (wall minus tool time). Reads on-disk transcripts only,
no model needed.

Data sources (all under ~/.claude/projects/<proj>/<session>/):
  subagents/workflows/wf_<id>/
    journal.jsonl        {type, agentId, key, result}      — results, no timing
    agent-<id>.jsonl     full transcript: per-record ts/timestamp, message.usage,
                         message.model, tool_use / tool_result blocks  <- timing lives here
    agent-<id>.meta.json {"agentType": "..."}              — type only

What it CAN'T show yet (see TODO): the session->run/task spawn edges (top of the
tree) and per-agent queue-wait under the concurrency cap (an agent's first ts is
when it STARTED, not when it was created).

Usage:
  python wftree.py                  # newest run across all projects
  python wftree.py wf_ae79a8b4      # by run id / prefix
  python wftree.py /path/to/wf_dir
  python wftree.py --tools          # expand every tool call with exec ms
  python wftree.py --top 5          # cap tool lines per agent (implies --tools)
  python wftree.py --md out.md      # also write a markdown copy
"""
import json, os, glob, sys
from datetime import datetime, timezone

PROJECTS = os.path.expanduser("~/.claude/projects")

# Prompt-signature -> phase label. No clean label field exists on disk (journal
# `key` is a hash, meta is just the agent type), so we classify by the opening
# task text of each agent's first user message. ~95% reliable; unmatched -> "?".
SIGS = [
    ("profile this repository", "detect"),
    ("inventory of every static check", "gating"),
    ("measure size objectively", "size"),
    ("measure test reality", "test-reality"),
    ("measure maintainers and bus factor", "maintainers"),
    ("measure dependency freshness", "deps"),
    ("currently green or red", "test-exec"),
    ("how well a future llm agent can navigate", "nav"),
    ("auditing contract drift", "drift"),
    ("guardrails this repo could enforce", "gaps"),
    ("duplication hunter for the", "dup"),
    ("adversarially verify this duplication", "verify-dup"),
    ("assess bus-factor risk", "knowledge"),
    ("analyse the data model", "datamodel"),
    ("completeness critic flagged", "investigate"),
    ("completeness critic for a maintainability", "critic"),
    ("how maintainable for a future ai", "grade-ai"),
    ("handed to a human developer", "grade-human"),
    ("adversarially reconcile", "reconcile"),
    ("writing the final maintainability review", "report"),
]


def parse_ts(s):
    if not isinstance(s, str):
        return None
    t = s.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(t).timestamp()
    except Exception:
        try:
            return datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(
                tzinfo=timezone.utc).timestamp()
        except Exception:
            return None


def find_run(arg):
    if arg and os.path.isdir(arg) and os.path.exists(os.path.join(arg, "journal.jsonl")):
        return arg
    runs = [d for d in glob.glob(os.path.join(PROJECTS, "*", "*", "subagents", "workflows", "wf_*"))
            if os.path.exists(os.path.join(d, "journal.jsonl"))]
    if arg:
        runs = [d for d in runs if os.path.basename(d) == arg or os.path.basename(d).startswith(arg)]
        if not runs:
            sys.exit(f"no run matching {arg!r} under {PROJECTS}")
    if not runs:
        sys.exit(f"no workflow runs found under {PROJECTS}")
    return max(runs, key=lambda d: os.path.getmtime(os.path.join(d, "journal.jsonl")))


def rec_ts(r):
    return parse_ts(r.get("ts") or r.get("timestamp"))


def first_user_text(recs):
    for r in recs:
        if r.get("type") == "user":
            c = (r.get("message") or {}).get("content")
            if isinstance(c, str):
                return c
            if isinstance(c, list):
                for b in c:
                    if isinstance(b, dict) and b.get("type") == "text":
                        return b.get("text", "")
    return ""


def classify(txt):
    t = txt.lower()
    for sig, name in SIGS:
        if sig in t:
            return name
    return "?"


def analyze_agent(path):
    recs = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                try:
                    recs.append(json.loads(line))
                except Exception:
                    pass
    asst = [r for r in recs if r.get("type") == "assistant"]
    if not asst:
        return None
    # tool pairing: tool_use.id -> ts (from assistant), tool_result.tool_use_id -> ts (from user)
    tu, tr, names = {}, {}, {}
    for r in recs:
        ts = rec_ts(r)
        c = (r.get("message") or {}).get("content")
        if isinstance(c, list):
            for b in c:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use":
                    tu[b.get("id")] = ts
                    names[b.get("id")] = b.get("name", "?")
                elif b.get("type") == "tool_result":
                    tid = b.get("tool_use_id")
                    if tid is not None:
                        tr[tid] = ts
    tools = []
    for i, t0 in tu.items():
        t1 = tr.get(i)
        ms = round((t1 - t0) * 1000) if (t0 and t1 and t1 >= t0) else None
        tools.append({"name": names.get(i, "?"), "ms": ms})
    ts_all = [rec_ts(r) for r in recs]
    ts_all = [t for t in ts_all if t]
    t0, t1 = (min(ts_all), max(ts_all)) if ts_all else (None, None)
    wall = (t1 - t0) if t0 else 0.0
    # tool_time = UNION of [tool_use, tool_result] intervals, not the sum: parallel
    # tool calls in one turn overlap, so summing would exceed wall. Merge overlaps.
    iv = sorted((tu[i], tr[i]) for i in tu if tu.get(i) and tr.get(i) and tr[i] >= tu[i])
    tool_time, cs, ce = 0.0, None, None
    for s, e in iv:
        if ce is None or s > ce:
            if ce is not None:
                tool_time += ce - cs
            cs, ce = s, e
        else:
            ce = max(ce, e)
    if ce is not None:
        tool_time += ce - cs
    out = sum((r.get("message") or {}).get("usage", {}).get("output_tokens", 0) or 0 for r in asst)
    return {
        "id": os.path.basename(path).replace("agent-", "").replace(".jsonl", ""),
        "phase": classify(first_user_text(recs)),
        "model": (asst[0].get("message") or {}).get("model", "?").replace("claude-", ""),
        "turns": len(asst),
        "out": out,
        "t0": t0, "t1": t1, "wall": wall,
        "tool_time": tool_time,
        "model_time": max(0.0, wall - tool_time),  # model + harness overhead
        "tools": tools,
    }


def fmt(sec):
    return f"{sec/60:.1f}m" if sec >= 90 else f"{sec:.0f}s"


def main():
    a = sys.argv[1:]
    show_tools = "--tools" in a
    md_path = None
    top = None
    if "--md" in a:
        i = a.index("--md"); md_path = a[i + 1]; del a[i:i + 2]
    if "--top" in a:
        i = a.index("--top"); top = int(a[i + 1]); del a[i:i + 2]; show_tools = True
    a = [x for x in a if x != "--tools"]

    run = find_run(a[0] if a else None)
    wfid = os.path.basename(run)
    rows = [r for r in (analyze_agent(f) for f in glob.glob(os.path.join(run, "agent-*.jsonl"))) if r and r["t0"]]
    rows.sort(key=lambda r: r["t0"])
    if not rows:
        sys.exit(f"{wfid}: no agent transcripts with timestamps")

    run0 = min(r["t0"] for r in rows); run1 = max(r["t1"] for r in rows)
    run_wall = run1 - run0
    sum_wall = sum(r["wall"] for r in rows)
    out_tot = sum(r["out"] for r in rows)

    L = []
    def p(s=""):
        L.append(s)

    p(f"RUN {wfid}  |  wall {fmt(run_wall)}  |  {len(rows)} agents  |  "
      f"out {out_tot:,} tok  |  parallelism {sum_wall/run_wall:.1f}x")
    p(f"     (parallelism = sum-of-agent-walls / run-wall; 1.0 = fully serial)")
    p()

    # group by phase, ordered by earliest start
    from collections import defaultdict
    byp = defaultdict(list)
    for r in rows:
        byp[r["phase"]].append(r)
    order = sorted(byp, key=lambda ph: min(x["t0"] for x in byp[ph]))

    for ph in order:
        g = sorted(byp[ph], key=lambda r: -r["wall"])
        span0 = min(x["t0"] for x in g) - run0
        span1 = max(x["t1"] for x in g) - run0
        models = ",".join(sorted({x["model"][:6] for x in g}))
        p(f"+- [{ph}]  n={len(g)}  start +{span0:.0f}s  end +{span1:.0f}s  "
          f"span {fmt(span1-span0)}  ({models})")
        for r in g:
            p(f"|    {r['phase']:12} {fmt(r['wall']):>6}  "
              f"(model {fmt(r['model_time'])} / tool {fmt(r['tool_time'])})  "
              f"turns {r['turns']:<3} out {r['out']:>6}  {r['model']}")
            if show_tools and r["tools"]:
                tl = sorted(r["tools"], key=lambda t: -(t["ms"] or 0))
                if top:
                    tl = tl[:top]
                for t in tl:
                    ms = f"{t['ms']}ms" if t["ms"] is not None else "?"
                    p(f"|        {t['name']:<18} {ms}")
    p()

    # critical path: overlap-cluster agents into sequential waves
    waves = []
    for r in sorted(rows, key=lambda r: r["t0"]):
        for w in waves:
            if r["t0"] < w["end"] - 0.5:
                w["end"] = max(w["end"], r["t1"]); w["items"].append(r); break
        else:
            waves.append({"start": r["t0"], "end": r["t1"], "items": [r]})
    p("CRITICAL PATH (overlap-clustered waves):")
    total = 0.0
    for i, w in enumerate(waves, 1):
        span = w["end"] - w["start"]; total += span
        slow = max(w["items"], key=lambda x: x["wall"])
        phases = ",".join(sorted({x["phase"] for x in w["items"]}))
        p(f"  wave{i:<2} {fmt(span):>6}  n={len(w['items']):<2} "
          f"gated-by {slow['phase']}({fmt(slow['wall'])})  [{phases}]")
    p(f"  -> critical-path total {fmt(total)} of {fmt(run_wall)} wall")

    out = "\n".join(L)
    print(out)
    if md_path:
        with open(md_path, "w", encoding="utf-8") as f:
            f.write(f"# Workflow timing — {wfid}\n\n_Source: `{run}`_\n\n```\n{out}\n```\n")
        print(f"\n[wrote {md_path}]")


if __name__ == "__main__":
    main()
