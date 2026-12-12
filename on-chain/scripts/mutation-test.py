#!/usr/bin/env python3
"""Mutation test for Tenure's validators.

Every check inside an `and { ... }` block of a validator is replaced by `True`,
one at a time, and the whole Aiken suite runs against the mutant. A check is
"killed" when at least one test fails without it. A check that survives is one
no test depends on: either a missing test or a redundant check.

Run from on-chain/: python3 scripts/mutation-test.py  (about 5 s per mutant)
The source files are restored after every mutant, even on Ctrl-C.
"""
import re
import subprocess
import sys
from pathlib import Path

FILES = ["validators/position.ak", "validators/pot.ak"]

# Targeted mutants outside the check lists: (file, original text, mutant text).
EXTRA = [
    ("validators/pot.ak", "list.has(tx.extra_signatories, terms.sponsor)", "True"),
    ("lib/tenure/utils.ak", "if now - datum.since < datum.cliff {", "if now - datum.since < 0 {"),
    ("lib/tenure/utils.ak", "let stop = if now < datum.end {", "let stop = if True {"),
    ("validators/position.ak", "let fee = earned * fee_bps / 10_000", "let fee = 0"),
    ("validators/position.ak", "let now = utils.lower_bound(tx)", "let now = utils.upper_bound(tx)"),
    ("validators/position.ak", "let ub = utils.upper_bound(tx)", "let ub = utils.lower_bound(tx)"),
    # Loyalty curve.
    ("lib/tenure/utils.ak", "( step.bps - previous ) * ( duration - step.after )", "0"),
    ("lib/tenure/utils.ak", "if duration > step.after {", "if True {"),
    ("lib/tenure/utils.ak", "(list.length(boosts) <= max_boosts, 0, 10_000)", "(True, 0, 10_000)"),
    ("lib/tenure/utils.ak", "ok && step.after > last_after && step.bps >= last_bps", "ok && step.bps >= last_bps"),
    ("lib/tenure/utils.ak", "ok && step.after > last_after && step.bps >= last_bps", "ok && step.after > last_after"),
    # Seats: tokens burn only in pairs.
    ("validators/position.ak", "Some(other) -> ok && quantity(other) == Some(-1)", "Some(other) -> ok"),
    ("validators/position.ak", "None -> False", "None -> ok"),
]


def clauses(lines):
    """(start, end) line ranges of each top-level check in every `and {` block."""
    found = []
    for i, line in enumerate(lines):
        if not line.rstrip().endswith("and {"):
            continue
        outer = len(line) - len(line.lstrip())
        inner = None
        start = None
        j = i + 1
        while j < len(lines):
            text = lines[j]
            indent = len(text) - len(text.lstrip())
            stripped = text.strip()
            if stripped.startswith("}") and indent == outer:
                if start is not None:
                    found.append((start, j))
                break
            if stripped.startswith(("}", ")")):
                pass  # closes the current check, which spans several lines
            elif stripped and not stripped.startswith("//"):
                if inner is None:
                    inner = indent
                if indent == inner:
                    if start is not None:
                        found.append((start, j))
                    start = j
            elif stripped.startswith("//") and start is not None and indent == (inner or indent):
                found.append((start, j))
                start = None
            j += 1
    return found


def main():
    results = []
    for path in FILES:
        source = Path(path).read_text()
        lines = source.split("\n")
        for start, end in clauses(lines):
            check = " ".join(l.strip() for l in lines[start:end]).rstrip(",")
            indent = lines[start][: len(lines[start]) - len(lines[start].lstrip())]
            mutant = lines[:start] + [indent + "True,"] + lines[end:]
            try:
                Path(path).write_text("\n".join(mutant))
                run = subprocess.run(["aiken", "check"], capture_output=True, text=True)
            finally:
                Path(path).write_text(source)
            out = run.stdout + run.stderr
            compiled = "error[" not in out.lower() and "aiken::check" not in out and "while parsing" not in out.lower()
            killed = run.returncode != 0
            failing = sorted(set(re.findall(r'"title":\s*"([^"]+)",\s*"status":\s*"fail"', out)))
            results.append((path, start + 1, check, killed, compiled, failing))
            mark = "killed " if killed else "SURVIVED"
            print(f"{mark} {path}:{start + 1}  {check[:90]}", flush=True)
    for path, original, replacement in EXTRA:
        source = Path(path).read_text()
        assert source.count(original) == 1, f"{original!r} not found once in {path}"
        try:
            Path(path).write_text(source.replace(original, replacement))
            run = subprocess.run(["aiken", "check"], capture_output=True, text=True)
        finally:
            Path(path).write_text(source)
        killed = run.returncode != 0
        line = source[: source.index(original)].count("\n") + 1
        results.append((path, line, f"{original} -> {replacement}", killed, True, []))
        print(f"{'killed ' if killed else 'SURVIVED'} {path}:{line}  {original} -> {replacement}", flush=True)
    survived = [r for r in results if not r[3]]
    print(f"\n{len(results)} mutants, {len(results) - len(survived)} killed, {len(survived)} survived")
    return 1 if survived else 0


if __name__ == "__main__":
    sys.exit(main())
