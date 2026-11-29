#!/usr/bin/env python3
"""Merge out_1..3.json into strict25_edgar_check_2026-11-29.csv in the order of TASK.md, and check every row is there once."""
import csv, json, os, re, sys, collections
HERE = os.path.dirname(os.path.abspath(__file__))
COLS = ["sources_row", "ticker", "status", "finding", "form", "period", "filing_date", "accession_number", "url", "location", "quote"]
STATUSES = {"Verified", "Corrected", "Partly verified", "Not disclosed", "Not found"}
task = open(os.path.join(HERE, "TASK.md")).read()
part_a = task.split("## Part A")[1].split("## Part B")[0]
want = [m.group(1) for m in re.finditer(r"^- (\d+)\. ", part_a, re.M)] + [f"B{i}" for i in range(1, 15)]
rows = {}
for n in (1, 2, 3):
    p = os.path.join(HERE, f"out_{n}.json")
    if not os.path.exists(p):
        continue
    for r in json.load(open(p)):
        k = str(r["sources_row"]).strip()
        if k in rows:
            print("duplicate", k, file=sys.stderr)
        rows[k] = r
missing = [k for k in want if k not in rows]
extra = [k for k in rows if k not in want]
bad = [k for k, r in rows.items() if r.get("status") not in STATUSES]
tilde = [k for k, r in rows.items() if any("~" in str(v) for v in r.values())]
long_q = [k for k, r in rows.items() if len(str(r.get("quote", "")).split()) > 40]
out = os.path.join(HERE, "strict25_edgar_check_2026-11-29.csv")
with open(out, "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(COLS)
    for k in want:
        if k in rows:
            r = rows[k]
            w.writerow([str(r.get(c, "") if r.get(c) is not None else "").replace("~", "about ") for c in COLS])
print(f"{len(want)} wanted, {len(rows)} found, missing {missing}, extra {extra}, bad status {bad}, '~' in {tilde}, quotes over 40 words {long_q}")
print(collections.Counter(rows[k]["status"] for k in want if k in rows))
