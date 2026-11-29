#!/usr/bin/env python3
"""Merge out2_a..c.json into strict25_edgar_check2_2026-11-29.csv (C1..C30 then D1..D3) and check every item is there once."""
import csv, json, os, collections
HERE = os.path.dirname(os.path.abspath(__file__))
COLS = ["item", "ticker", "status", "finding", "form", "period", "filing_date", "accession_number", "url", "location", "quote"]
STATUSES = {"Verified", "Corrected", "Partly verified", "Not disclosed", "Not found"}
want = [f"C{i}" for i in range(1, 31)] + [f"D{i}" for i in range(1, 4)]
rows = {}
for g in "abc":
    p = os.path.join(HERE, f"out2_{g}.json")
    if os.path.exists(p):
        for r in json.load(open(p)):
            k = str(r["item"]).strip().upper()
            if k in rows:
                print("duplicate", k)
            rows[k] = r
missing = [k for k in want if k not in rows]
bad = [k for k, r in rows.items() if r.get("status") not in STATUSES]
tilde = [k for k, r in rows.items() if any("~" in str(v) for v in r.values())]
long_q = [k for k, r in rows.items() if len(str(r.get("quote", "")).split()) > 40]
with open(os.path.join(HERE, "strict25_edgar_check2_2026-11-29.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(COLS)
    for k in want:
        if k in rows:
            w.writerow(["" if rows[k].get(c) is None else str(rows[k].get(c)).replace("~", "about ") for c in COLS])
print(f"{len(want)} wanted, {len(rows)} found, missing {missing}, bad status {bad}, '~' in {tilde}, quotes over 40 words {long_q}")
print(collections.Counter(rows[k]["status"] for k in want if k in rows))
