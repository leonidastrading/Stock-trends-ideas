#!/usr/bin/env python3
"""Merge out3_a/b/c and out3_roe into strict25_check3_part1_2026-11-29.csv, ordered F1..F35, and check every item is there."""
import csv, json, os, re, collections
HERE = os.path.dirname(os.path.abspath(__file__))
COLS = ["item", "ticker", "status", "finding", "form", "period", "filing_date", "accession_number", "url", "location", "quote"]
STATUSES = {"Verified", "Corrected", "Partly verified", "Not disclosed", "Not found"}
rows = []
for n in ("a", "b", "c", "roe"):
    p = os.path.join(HERE, f"out3_{n}.json")
    if os.path.exists(p):
        rows += json.load(open(p))
num = lambda r: int(re.sub(r"\D", "", str(r["item"])) or 0)
rows.sort(key=lambda r: (num(r), str(r.get("ticker", ""))))
have = {num(r) for r in rows}
missing = [f"F{i}" for i in range(1, 36) if i not in have]
bad = [(r["item"], r.get("ticker")) for r in rows if r.get("status") not in STATUSES]
tilde = [(r["item"], r.get("ticker")) for r in rows if any("~" in str(v) for v in r.values())]
long_q = [(r["item"], r.get("ticker")) for r in rows if len(str(r.get("quote", "")).split()) > 40]
with open(os.path.join(HERE, "strict25_check3_part1_2026-11-29.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(COLS)
    for r in rows:
        w.writerow(["" if r.get(c) is None else str(r.get(c)).replace("~", "about ") for c in COLS])
print(f"{len(rows)} lines, items missing {missing}, bad status {bad}, '~' in {tilde}, quotes over 40 words {long_q}")
print(collections.Counter(r["status"] for r in rows))
print(collections.Counter(r["status"] for r in rows if num(r) < 34))
