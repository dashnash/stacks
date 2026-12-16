#!/usr/bin/env python3
"""Record what homelab's owner_ask.py prints for each case, so scripts/owner-ask.mjs is held to it
(homelab#1113 Phase 1: one marker format, read by one collector).

    python3 record.py <homelab checkout> > cases.json

Each case is the helper's argv, a fixed clock and random part, and for `via` a synthetic transcript tree
(no real transcript text). The result is its stdout, stderr and exit code. stderr is null where argparse
wrote it (its usage text is Python's own; the code still has to match). The tree's root is "$ROOT" in argv
and output.
"""
import datetime
import io
import json
import os
import sys
import tempfile

HOMELAB = os.path.abspath(sys.argv[1])
sys.path.insert(0, os.path.join(HOMELAB, "src/scripts/decision-ledger"))
sys.dont_write_bytecode = True
import ledger_markers as lm  # noqa: E402
import owner_ask  # noqa: E402

NOW = "2026-12-15T20:12:40Z"
H = "dashnash/stacks"
ASK = ["ask", "--repo", H, "--ref", "#204", "--session", "stacks-204-ledger"]


def typed(uuid, t, sid="sess-a", **kw):
    d = {"type": "user", "uuid": uuid, "timestamp": t, "sessionId": sid, "origin": {"kind": "human"},
         "message": {"content": "go"}}
    d.update(kw)
    return d


def queued(uuid, t, kind="human", prompt="list", mode="prompt", sid="sess-a"):
    return {"type": "attachment", "uuid": uuid, "timestamp": t, "isSidechain": False, "sessionId": sid,
            "attachment": {"type": "queued_command", "prompt": prompt, "commandMode": mode, "origin": {"kind": kind}}}


SLUG = "stacks-204-ledger"
MINE = "-home-dash-Morpheus-" + SLUG
# Every line the owner did not type, each a minute apart after the ask (00:12), and the owner's lines
# among them.
NOISE = [
    typed("x-01", "2026-12-16T00:13:01Z", message={"content": [{"type": "tool_result", "content": "x"}]}),
    typed("x-02", "2026-12-16T00:13:02Z", isSidechain=True),
    typed("x-03", "2026-12-16T00:13:03Z", isMeta=True),
    typed("x-04", "2026-12-16T00:13:04Z", isCompactSummary=True),
    typed("x-05", "2026-12-16T00:13:05Z", origin={"kind": "task-notification"}),
    typed("x-06", "2026-12-16T00:13:06Z", origin=None, message={"content": "<task-notification> done"}),
    typed("x-07", "2026-12-16T00:13:07Z", message={"content": "[Request interrupted by user]"}),
    typed("x-08", "2026-12-16T00:13:08Z", message={"content": "<command-message>sudo</command-message>\n<command-name>/sudo</command-name>"}),
    typed("x-09", "2026-12-16T00:13:09Z", message={"content": "<bash-input>ls</bash-input>"}),
    typed("x-10", "2026-12-16T00:13:10Z", message={"content": "   "}),
    typed("x-11", "2026-12-16T00:13:11Z", toolUseResult={"stdout": "x"}),
    queued("x-12", "2026-12-16T00:13:12Z", kind="peer"),
    queued("x-13", "2026-12-16T00:13:13Z", mode="bash", prompt="ls"),
    queued("x-14", "2026-12-16T00:13:14Z", prompt="/compact"),
    queued("x-15", "2026-12-16T00:13:15Z", prompt=" ! ls"),
    queued("x-16", "2026-12-16T00:13:16Z", prompt="<task-notification>x</task-notification>"),
    queued("x-17", "2026-12-16T00:13:17Z", prompt="  "),
    {"type": "assistant", "uuid": "x-18", "timestamp": "2026-12-16T00:13:18Z", "sessionId": "sess-a",
     "message": {"content": [{"type": "text", "text": "go"}]}},
    {"type": "user", "uuid": "", "timestamp": "2026-12-16T00:13:19Z", "sessionId": "sess-a", "message": {"content": "go"}},
    typed("x-20", "2026-12-16T00:13:20Z", message={"content": [{"type": "image"}]}),
    typed("x-21", "2026-12-16T00:13:21Z", message={"content": [{"type": "text", "text": "a"}, {"type": "tool_result", "content": "x"}]}),
    dict(queued("x-22", "2026-12-16T00:13:22Z"), isSidechain=True),
    dict(queued("x-23", "2026-12-16T00:13:23Z"), attachment={"type": "file", "prompt": "list", "commandMode": "prompt", "origin": {"kind": "human"}}),
    dict(queued("x-24", "2026-12-16T00:13:24Z"), type="progress"),
    typed("x-25", "2026-12-16T00:13:25Z", message={"content": [{"type": "text", "text": "<command-name>/x</command-name>"}]}),
]
TREES = {
    "noise": {(MINE, "sess-a"): NOISE},
    "typed": {(MINE, "sess-a"): NOISE + [typed("a-1", "2026-12-16T00:20:00.250Z")]},
    "old-typed": {(MINE, "sess-a"): NOISE + [typed("a-1", "2026-12-16T00:20:00Z", origin=None)]},
    "picked": {(MINE, "sess-a"): NOISE + [typed("a-1", "2026-12-16T00:20:00Z", message={"content": "x"},
                                                 toolUseResult={"questions": [], "answers": {"q": "a"}})]},
    "list": {(MINE, "sess-a"): NOISE + [typed("a-1", "2026-12-16T00:20:00Z", message={"content": [{"type": "text", "text": "ok"}]})]},
    "queued": {(MINE, "sess-a"): NOISE + [queued("q-1", "2026-12-16T00:20:00Z", prompt=[{"type": "text", "text": "yes"}]),
                                          typed("a-2", "2026-12-16T00:25:00Z")]},
    "order": {(MINE, "sess-a"): [typed("a-2", "2026-12-16T00:30:00Z"), typed("a-1", "2026-12-16T00:20:00Z"),
                                 typed("a-0", "2026-12-16T00:10:00Z")]},
    "minute": {(MINE, "sess-a"): [typed("e-1", "2026-12-16T00:12:05Z"), typed("a-4", "2026-12-16T00:14:00Z")]},
    "two": {(MINE, "sess-a"): [typed("q-5", "2026-12-16T00:20:00Z")],
            (MINE, "sess-b"): [typed("u-7", "2026-12-16T00:30:00Z", sid="sess-b")],
            ("-home-dash-Morpheus-other", "sess-c"): [typed("u-8", "2026-12-16T00:15:00Z", sid="sess-c")],
            ("-home-dash-Projects-stacks", "sess-d"): [typed("u-9", "2026-12-16T00:50:00Z", sid="sess-d")]},
    "two-minute": {(MINE, "sess-a"): [typed("q-5", "2026-12-16T00:20:00Z")],
                   (MINE, "sess-b"): [typed("e-6", "2026-12-16T00:12:05Z", sid="sess-b")]},
    "resumed": {(MINE, "sess-a"): [typed("u-1", "2026-12-16T00:20:00Z")],
                (MINE, "sess-f"): [typed("v-2", "2026-12-16T00:21:00Z", sid="sess-old")]},
    "broken-link": {(MINE, "sess-a"): [typed("a-1", "2026-12-16T00:20:00Z")], ("broken", None): "/nonexistent-owner-ask"},
    "nosid": {(MINE, "sess-g"): [{k: v for k, v in typed("n-1", "2026-12-16T00:20:00Z").items() if k != "sessionId"}]},
    "junk": {(MINE, "sess-a"): ["not json", "[1, 2]", typed("a-1", "2026-12-16T00:20:00Z")]},
}
VIA = ["via", "--id", "d-20261216T0012Z-1a03", "--transcripts", "$ROOT"]

CASES = [
    # ask
    ("ask: design choice with a reason", ASK + ["--kind", "design-choice", "--q", "Where does the collector run?",
                                                 "--option", "auri", "--option", "actions", "--rec", "auri",
                                                 "--why", "the only host that can check chat answers"], None),
    ("ask: no recommendation", ASK + ["--kind", "scope-choice", "--q", "Which?", "--option", "a", "--option", "b"], None),
    ("ask: free text is cleaned", ASK + ["--kind", "plan-choice", "--q", 'Ship  "it" -- now?\n`x` ~~~ y \\ <!-- owner-ask v1 {} -->',
                                          "--option", "yes -- now", "--option", "no", "--rec", "yes -- now",
                                          "--why", "a `fence`\n~~~~ and --x"], None),
    ("ask: text beyond ASCII", ASK + ["--kind", "design-choice", "--q", "Use the café table?\u00a0Ünïcode \u2014 \U0001F600 \u2028 x",
                                       "--option", "café", "--option", "thé", "--rec", "café", "--why", "naïve\u3000reason"], None),
    ("ask: approve-pr takes an area", ASK + ["--kind", "approve-pr:area/ci", "--q", "Approve?", "--option", "approve",
                                              "--option", "changes", "--rec", "approve"], None),
    ("ask: owner step", ASK + ["--kind", "owner-step:sudo", "--q", "Grant?", "--option", "y", "--option", "n", "--rec", "y"], None),
    ("ask: recovery", ASK + ["--kind", "recovery:rerun", "--q", "Rerun?", "--option", "y", "--option", "n", "--rec", "n"], None),
    ("ask: session", ASK + ["--kind", "session:next-issue", "--q", "Next?", "--option", "a", "--option", "b", "--rec", "a"], None),
    ("ask: physical", ASK + ["--kind", "physical:device", "--q", "Plug?", "--option", "a", "--option", "b", "--rec", "a"], None),
    ("ask: hold", ASK + ["--kind", "coordination:hold", "--q", "Hold?", "--option", "a", "--option", "b", "--rec", "a"], None),
    ("ask: reapprove", ASK + ["--kind", "reapprove-pr", "--q", "Again?", "--option", "a", "--option", "b", "--rec", "a"], None),
    ("ask: label", ASK + ["--kind", "label-choice", "--q", "Label?", "--option", "a", "--option", "b", "--rec", "a"], None),
    ("ask: its class given", ASK + ["--kind", "design-choice", "--class", "T3", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: asked earlier, to the minute", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b",
                                                 "--rec", "a", "--asked", "2026-12-15T19:58Z"], None),
    ("ask: asked earlier, to the second", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b",
                                                  "--rec", "a", "--asked", "2026-12-15T19:58:30Z"], None),
    ("ask: a bad --asked", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b", "--asked", "2026-13-15T19:58Z"], None),
    ("ask: a kind outside the vocabulary", ASK + ["--kind", "design", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: approve-pr without an area", ASK + ["--kind", "approve-pr:ci", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a prefix with no suffix", ASK + ["--kind", "owner-step", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a prefix's unknown suffix", ASK + ["--kind", "owner-step:coffee", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a class that is not the kind's", ASK + ["--kind", "design-choice", "--class", "T4", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a class outside T1-T8", ASK + ["--kind", "design-choice", "--class", "T9", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a recommendation not among the options", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b", "--rec", "c"], None),
    ("ask: one option", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a"], None),
    ("ask: the same option twice", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "a"], None),
    ("ask: options the same once cleaned", ASK + ["--kind", "design-choice", "--q", "Q?", "--option", "a--b", "--option", "a-b"], None),
    ("ask: an empty question", ASK + ["--kind", "design-choice", "--q", "  ", "--option", "a", "--option", "b"], None),
    ("ask: a bad repo", ["ask", "--repo", "stacks", "--ref", "#1", "--session", "s", "--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: a bad ref", ["ask", "--repo", H, "--ref", "204", "--session", "s", "--kind", "design-choice", "--q", "Q?", "--option", "a", "--option", "b"], None),
    ("ask: no options", ASK + ["--kind", "design-choice", "--q", "Q?"], None),
    ("ask: no kind", ASK + ["--q", "Q?", "--option", "a", "--option", "b"], None),
    # answer
    ("answer: in chat", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "auri", "--match", "yes",
                         "--via", "chat:stacks-204-ledger/65633c2e-909c-4930-b594-230dad5e7ab0"], None),
    ("answer: on GitHub, with a note", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "auri -- but later",
                                        "--match", "partial", "--via", "github:https://github.com/dashnash/stacks/pull/204#issuecomment-1",
                                        "--note", 'said "later"'], None),
    ("answer: text beyond ASCII", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "café \U0001F600", "--match", "yes",
                                   "--via", "chat:stacks-204-ledger/65633c2e-909c-4930-b594-230dad5e7ab0", "--note", "über"], None),
    ("answer: on Gitea", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "no", "--match", "no",
                          "--via", "gitea:https://styx.lab.iamdashnash.com/homelab/homelab/issues/1113#issuecomment-1"], None),
    ("answer: a bad via", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "a", "--match", "yes", "--via", "slack:x"], None),
    ("answer: a chat via with no uuid", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "a", "--match", "yes", "--via", "chat:s/xyz"], None),
    ("answer: a bad id", ["answer", "--id", "d-2026-1a03", "--answer", "a", "--match", "yes", "--via", "chat:s/65633c2e"], None),
    ("answer: an id with no such day", ["answer", "--id", "d-20261315T2012Z-1a03", "--answer", "a", "--match", "yes", "--via", "chat:s/65633c2e"], None),
    ("answer: an empty answer", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", " ", "--match", "yes", "--via", "chat:s/65633c2e"], None),
    ("answer: a match outside yes, partial, no", ["answer", "--id", "d-20261215T2012Z-1a03", "--answer", "a", "--match", "maybe", "--via", "chat:s/65633c2e"], None),
    # outcome
    ("outcome: F3", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F3", "--ref", "dashnash/stacks#210"], None),
    ("outcome: F1 with a reason", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F1", "--reason", "red -- smoke"], None),
    ("outcome: an exclusion", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F1", "--exclude",
                               "--ref", "https://github.com/dashnash/stacks/actions/runs/1", "--reason", "flaky"], None),
    ("outcome: a flag given a value", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F1", "--exclude=false", "--ref", "x"], None),
    ("outcome: a value given with =", ["outcome", "--pr=dashnash/stacks#204", "--f=F3"], None),
    ("outcome: an exclusion with no ref", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F1", "--exclude"], None),
    ("outcome: F4 with no P0 issue", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F4"], None),
    ("outcome: F4 with its P0 issue", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F4", "--ref", "dashnash/stacks#9"], None),
    ("outcome: a ref that clean() changes", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F2", "--ref", "run  42 -- red"], None),
    ("outcome: a bad pr", ["outcome", "--pr", "#204", "--f", "F3"], None),
    ("outcome: a failure outside F1-F4", ["outcome", "--pr", "dashnash/stacks#204", "--f", "F5"], None),
    ("no command", [], None),
    ("an unknown command", ["asks"], None),
]
for tree, extra, name in [
    ("typed", ["--session", SLUG], "the first typed message after the ask, past every line that is not the owner's"),
    ("old-typed", ["--session", SLUG], "a line from before origin was recorded"),
    ("picked", ["--session", SLUG], "a pick in AskUserQuestion"),
    ("list", ["--session", SLUG], "a message whose content is a list"),
    ("queued", ["--session", SLUG], "a message sent mid-turn"),
    ("noise", ["--session", SLUG], "no line is the owner's"),
    ("order", ["--session", SLUG], "the first after the ask, whatever the file order"),
    ("order", ["--session", SLUG, "--id", "d-20261216T0021Z-1a03"], "a later ask"),
    ("order", ["--session", SLUG, "--id", "d-20261216T0031Z-1a03"], "nothing after the ask"),
    ("minute", ["--session", SLUG], "a message in the ask's own minute"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:12:40Z"], "--after"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:12:00Z"], "--after at the minute's start"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:13:00Z"], "--after outside the ask's minute"),
    ("minute", ["--session", SLUG, "--after", "00:12:40"], "--after with no date"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:12Z"], "--after to the minute"),
    ("minute", ["--session", SLUG, "--id", "d-20261216T0013Z-1a03"], "a message after the ask's minute"),
    ("two", ["--session", SLUG], "two sessions of the slug"),
    ("two", ["--session", SLUG, "--in-session", "sess-b"], "--in-session"),
    ("two-minute", ["--session", SLUG], "two sessions, the earlier one's message in the ask's minute"),
    ("two-minute", ["--session", SLUG, "--after", "2026-12-16T00:12:40Z"], "two sessions, past the minute"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:12:61Z"], "--after with no such second"),
    ("minute", ["--session", SLUG, "--after", "2026-12-16T00:11:59Z"], "--after before the ask's minute"),
    ("two", ["--session", SLUG, "--in-session", "sess-z"], "--in-session with no message"),
    ("two", ["--session", "sess-d"], "a session id"),
    ("two", ["--session", "sess-a"], "a session id in a slug's folder"),
    ("two", ["--session", "nobody"], "no such session"),
    ("resumed", ["--session", SLUG], "a resumed session's lines carry their own id"),
    ("resumed", ["--session", SLUG, "--in-session", "sess-old"], "--in-session names the lines' id"),
    ("resumed", ["--session", "sess-f"], "a file whose lines are another session's"),
    ("resumed", ["--session", "sess-old"], "a session id is looked for in the file of that name"),
    ("nosid", ["--session", "sess-g"], "a line with no session id takes its file's"),
    ("junk", ["--session", SLUG], "lines that are not JSON objects are skipped"),
    ("broken-link", ["--session", SLUG], "a broken link under the root is skipped"),
    ("typed", ["--session", SLUG, "--id", "d-2026-bad"], "a bad id"),
    ("typed", ["--session", SLUG, "--id", "d-20261216T0012Z-1a03"], "the id given twice: the last counts"),
]:
    CASES.append((f"via: {name}", VIA + extra, tree))
CASES.append(("via: no session", VIA, "typed"))
CASES.append(("via: --transcripts names a file", ["via", "--id", "d-20261216T0012Z-1a03", "--session", SLUG,
              "--transcripts", f"$ROOT/{MINE}/sess-a.jsonl"], "typed"))


def run(argv, tree):
    root = None
    if tree is not None:
        root = tempfile.mkdtemp(prefix="owner-ask-")
        for (proj, name), lines in TREES[tree].items():
            if name is None:   # a symlink to `lines`
                os.symlink(lines, os.path.join(root, proj))
                continue
            os.makedirs(os.path.join(root, proj), exist_ok=True)
            with open(os.path.join(root, proj, name + ".jsonl"), "w") as fh:
                fh.write("".join((d if isinstance(d, str) else json.dumps(d)) + "\n" for d in lines))
    real = [a.replace("$ROOT", root) if root else a for a in argv]
    lm.now_utc = lambda: datetime.datetime.strptime(NOW, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
    lm.secrets.token_hex = lambda n: "1a03"
    out, err = io.StringIO(), io.StringIO()
    old = sys.stderr
    sys.stderr = err   # argparse writes its usage here
    try:
        code = owner_ask.main(real, out=out, err=err)
    except SystemExit as e:
        code = e.code
        err = None
    finally:
        sys.stderr = old
    fix = (lambda s: s.replace(root, "$ROOT")) if root else (lambda s: s)
    return {"stdout": fix(out.getvalue()), "stderr": None if err is None else fix(err.getvalue()), "code": code}


cases = []
for name, argv, tree in CASES:
    cases.append({"name": name, "argv": argv, "tree": tree, **run(argv, tree)})
trees = {k: [{"project": p, "link": lines} if f is None else
             {"project": p, "file": f, "lines": [d if isinstance(d, str) else json.dumps(d) for d in lines]}
             for (p, f), lines in v.items()] for k, v in TREES.items()}
json.dump({"now": NOW, "rand": "1a03", "trees": trees, "cases": cases}, sys.stdout, indent=1, ensure_ascii=False)
sys.stdout.write("\n")
