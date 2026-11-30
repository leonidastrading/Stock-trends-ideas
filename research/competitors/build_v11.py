"""
v11 of the Strict 25 workbook: competitors checked against each company's own annual report, the missing competitor
figures filled (SEC XBRL for IQV, UL, VNOM; annual reports for foreign-listed and private rivals where published),
overlapping-segment figures from the rivals' own filings, and share evidence added or second-sourced.
Inputs: v10.xlsx, edgar_results.json, and (when present) foreign.json, private.json, share_missing.json, share_second.json.
"""
import json, os, re, copy
import openpyxl
from openpyxl.styles import Font, Alignment, PatternFill
from openpyxl.utils import get_column_letter

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "v10.xlsx")
OUT = os.path.join(HERE, "Strict_25_research_and_allocation_2026-11-28_v11.xlsx")
TODAY = "30 Nov 2026"

def load(name, default):
    p = os.path.join(HERE, name)
    return json.load(open(p)) if os.path.exists(p) else default

E = load("edgar_results.json", {})
FOREIGN = load("foreign.json", [])
PRIVATE = load("private.json", [])
SHARE_MISSING = load("share_missing.json", [])
SHARE_SECOND = load("share_second.json", [])

wb = openpyxl.load_workbook(SRC)
cf = wb["Competitor figures"]
cs = wb["Competitors"]
src = wb["Sources"]
chg = wb["Changes"]

BLUE = Font(color="0000FF")
WRAP = Alignment(wrap_text=True, vertical="top")
changes = []      # (sheet, cells, change, why)
sources = []      # (ticker, kind, source text, finding)

def style_like(dst, srcc):
    dst.font = copy.copy(srcc.font); dst.fill = copy.copy(srcc.fill); dst.border = copy.copy(srcc.border)
    dst.alignment = copy.copy(srcc.alignment); dst.number_format = srcc.number_format

def pct(x):
    return "n/a" if x is None else f"{x * 100:.1f}%"

# ------------------------------------------------------------------ map the Competitor figures rows
rows = {}   # (company ticker, competitor index 0..2) -> row; (ticker, None) -> company row
for r in range(5, cf.max_row + 1):
    t, kind = cf.cell(r, 1).value, cf.cell(r, 2).value
    if not t or not kind:
        continue
    if kind == "Company":
        rows[(t, None)] = r
    elif str(kind).startswith("Competitor"):
        rows[(t, int(str(kind).split()[-1]) - 1)] = r
TICKERS = [t for (t, i) in rows if i is None]

# ------------------------------------------------------------------ 1. new columns on Competitor figures: O..R
hdr = cf.cell(4, 13)
newcols = {15: "In the company's own annual report?", 16: "Overlapping segment, latest fiscal year (from the rival's filing)",
           17: "Segment revenue growth", 18: "Segment operating margin"}
for c, title in newcols.items():
    cell = cf.cell(4, c, title); style_like(cell, hdr)
cf.column_dimensions["O"].width = 46; cf.column_dimensions["P"].width = 60
cf.column_dimensions["Q"].width = 12; cf.column_dimensions["R"].width = 12

tenk = E.get("tenk", {})
for t in TICKERS:
    k = tenk.get(t)
    if not k:
        continue
    r0 = rows[(t, None)]
    cell = cf.cell(r0, 15, f"{k['doc']}. Names: {k['named']}."); cell.alignment = WRAP
    for i in range(3):
        r = rows.get((t, i))
        if not r:
            continue
        name = cf.cell(r, 3).value
        if k["hits"][i]:
            v = "Named in it."
        elif not any(k["hits"]):
            v = "Not named: the report names no competitors."
        else:
            v = "Not named in it."
        cf.cell(r, 15, v).alignment = WRAP
        basis = cf.cell(r, 14).value or ""
        if basis.startswith("My selection; not yet checked against the 10-K"):
            new = ("My selection, confirmed: named in the company's own annual report (" + k["doc"] + ")." if k["hits"][i]
                   else "My selection; the company's annual report (" + k["doc"] + ") " + ("names no competitors." if not any(k["hits"]) else "does not name this one."))
            cf.cell(r, 14, new + basis[len("My selection; not yet checked against the 10-K."):])
changes.append(("Competitor figures", "O4:O104 (new)", "New column: whether each competitor is named in the company's own latest 10-K or 20-F, with the full list of names the report gives on the company row.", f"v11 ({TODAY}): Vadim asked to check the competitors; item 1 of 'Still to source'"))
changes.append(("Competitor figures", "N (Basis), 75 competitor rows", "'My selection; not yet checked against the 10-K' replaced by the result of that check: confirmed as named, not named, or the report names no competitors.", "v11: competitor check against each company's annual report on EDGAR"))
for t in TICKERS:
    if t in tenk:
        sources.append((t, "Primary", f"{t} annual report, competition section: {tenk[t]['doc']} (EDGAR).", f"Used for: competitor check. Names: {tenk[t]['named']}. {tenk[t]['verdict']}"))

# segments
seg = E.get("segments", {})
for key, s in seg.items():
    t, rt = key.split("|")
    r = next((rows[(t, i)] for i in range(3) if (t, i) in rows and cf.cell(rows[(t, i)], 4).value == rt), None)
    if not r:
        print("segment row not found", key); continue
    cf.cell(r, 16, s["text"]).alignment = WRAP
    for c, v in ((17, s.get("g")), (18, s.get("m"))):
        cell = cf.cell(r, c, v if v is not None else "n/a"); cell.number_format = "0.0%"; cell.font = BLUE if v is not None else Font()
    sources.append((t, "Primary", f"{rt} annual report on EDGAR, segment table: {re.search(r'\(([^()]*filed[^()]*)\)', s['text']).group(1) if 'filed' in s['text'] else 'see text'}.", f"Used for: overlapping segment of {rt}: {s['text']}"))
changes.append(("Competitor figures", "P4:R104 (new)", "New columns: the overlapping segment's revenue, growth and margin from the rival's own latest 10-K or 40-F, where only part of the rival competes (22 pairs; 4 rivals do not report the overlapping part).", "v11: item 4 of 'Still to source'"))

# ------------------------------------------------------------------ 2. figures for IQV, UL, VNOM
for rt, f in E.get("missing_us", {}).items():
    for (t, i), r in rows.items():
        if i is not None and cf.cell(r, 4).value == rt:
            for c, k in ((7, "growth"), (8, "margin"), (9, "roe"), (10, "fpe")):
                cell = cf.cell(r, c, f[k]); cell.font = BLUE
            cf.cell(r, 14, (cf.cell(r, 14).value or "") + f" Figures (v11): {f['basis']}")
            sources.append((t, "Primary", f"{rt}: SEC XBRL company facts (data.sec.gov) and Nasdaq consensus EPS and close, read {TODAY}.", f"Used for: {rt} figures. {f['basis']}"))
changes.append(("Competitor figures", "G:J for IQV (row 31), VNOM (row 51), UL (row 102)", "Figures filled from the companies' own SEC XBRL data (trailing four quarters for IQV and VNOM; FY2025 for Unilever, which reports half-yearly) and forward P/E from the 17 Nov 2026 close over Nasdaq's FY2027 consensus EPS. Basis in column N.", "v11: item 3 of 'Still to source' (the data source had returned nothing for these three)"))

# ------------------------------------------------------------------ 3. foreign-listed and private rivals
RIVAL_KEYS = ["fujifilm", "tokyo electron", "asm international", "nikon", "canon", "mediatek", "samsung", "yara", "aston martin",
              "infineon", "mars", "fidelity", "tp-link", "blue yonder", "shanghai micro", "smee", "koch", "lamborghini", "mclaren",
              "alsco", "wuerth", "cerro", "cambridge-lee", "nibco"]


def fill_rival(entry, label):
    nm = entry.get("name", "")
    low = nm.lower().replace("ü", "ue")
    key = next((k for k in RIVAL_KEYS if k in low), None)
    hit = [(t, i, r) for (t, i), r in rows.items() if i is not None and key and key in str(cf.cell(r, 3).value).lower()]
    if not hit:
        print("no row for", nm); return 0
    done = 0
    for t, i, r in hit:
        vals = {7: entry.get("revenue_growth"), 8: entry.get("operating_margin"), 9: None if entry.get("roe_not_meaningful") else entry.get("roe"), 10: entry.get("forward_pe")}
        seg_by_name = E.get("segments_by_name", {}).get(f"{t}|{key}")
        if seg_by_name:
            cf.cell(r, 16, seg_by_name["text"]).alignment = WRAP
            for c, v in ((17, seg_by_name.get("g")), (18, seg_by_name.get("m"))):
                cell = cf.cell(r, c, v if v is not None else "n/a"); cell.number_format = "0.0%"; cell.font = BLUE if v is not None else Font()
        if all(v is None for v in vals.values()):
            continue
        for c, v in vals.items():
            if v is not None:
                cell = cf.cell(r, c, v); cell.font = BLUE
        srcs = "; ".join(f"{s.get('title') or s.get('publisher') or ''} ({s.get('published', '')})" for s in entry.get("sources", [])[:3])
        fy = entry.get("fiscal_year_label") or ""
        cf.cell(r, 14, (cf.cell(r, 14).value or "") + f" Figures (v11, {label}): {fy}, from {srcs}. {entry.get('notes') or ''}".rstrip())
        done += 1
    for s in [x for x in entry.get("sources", []) if "not used" not in str(x.get("primary_or_secondary", ""))][:4]:
        sources.append((hit[0][0], "Primary" if str(s.get("primary_or_secondary", "")).startswith("primary") else "Secondary",
                        f"{s.get('title', '')}. {s.get('published', '')}. {s.get('url', '')}", f"Used for: {nm} figures ({label}). Quote: {str(s.get('quote', ''))[:300]}"))
    return done

nf = sum(fill_rival(e, "annual report") for e in FOREIGN)
npv = sum(fill_rival(e, "owner's report") for e in PRIVATE)
if nf or npv:
    changes.append(("Competitor figures", "G:J, foreign-listed and private rivals", f"Figures added for {nf} foreign-listed and {npv} private or subsidiary rival rows from their own (or their owners') latest annual reports, as found on {TODAY}; fiscal-year basis, stated in column N. Rivals that publish nothing stay n/a.", "v11: item 3 of 'Still to source'"))

# ------------------------------------------------------------------ 3b. regenerate the growth and margin gap sentences
crow = {cs.cell(r, 1).value: r for r in range(6, 31)}
SHORT = {"Tokyo Electron": "TEL", "ASM International": "ASMI", "Shanghai Micro": "SMEE", "Lamborghini": "Lamborghini", "Aston Martin": "Aston Martin",
         "McLaren": "McLaren", "Fujifilm": "Fujifilm", "Fidelity": "Fidelity", "Wuerth": "Wuerth", "Blue Yonder": "Blue Yonder", "Infineon": "Infineon",
         "Nikon": "Nikon", "Canon": "Canon", "MediaTek": "MediaTek", "Samsung": "Samsung", "Yara": "Yara"}

def label(r):
    tk = cf.cell(r, 4).value
    if tk:
        return tk
    nm = str(cf.cell(r, 3).value)
    return next((v for k, v in SHORT.items() if nm.startswith(k)), nm.split()[0])

def gap_sentence(t):
    out, any_rival = [], False
    for col, what, top, bottom in ((7, "Revenue growth", "fastest", "slowest"), (8, "Operating margin", "highest", "lowest")):
        me = cf.cell(rows[(t, None)], col).value
        if not isinstance(me, (int, float)):
            continue
        others = [(label(rows[(t, i)]), cf.cell(rows[(t, i)], col).value) for i in range(3) if (t, i) in rows]
        others = [(n, v) for n, v in others if isinstance(v, (int, float))]
        if not others:
            continue
        any_rival = True
        allv = sorted([me] + [v for _, v in others], reverse=True)
        k, n = allv.index(me) + 1, len(allv)
        rank = top if k == 1 else bottom if k == n else {2: "second", 3: "third"}.get(k, f"number {k}")
        out.append(f"{what}: {t} {me * 100:.1f}% against " + ", ".join(f"{nm} {v * 100:.1f}%" for nm, v in others) + f", so {rank} of {n}.")
    if not any_rival:
        return "No competitor has published figures, so there is no growth or margin gap to show."
    return ("Growth and margin gap (figures at right; updated in v11, where rivals without a US listing are on their own latest "
            "fiscal year, see Basis on the Competitor figures sheet): " + " ".join(out))

for t, r in crow.items():
    f = cs.cell(r, 6).value or ""
    k = min([x for x in (f.find("Growth and margin gap"), f.find("No listed competitor has figures")) if x >= 0], default=-1)
    if k >= 0:
        cs.cell(r, 6, f[:k] + gap_sentence(t))
changes.append(("Competitors", "F6:F30 (closing sentence)", "The 'Growth and margin gap' sentence recomputed for all 25 from the filled figures, now including foreign-listed and private rivals where they publish figures (fiscal-year basis).", "v11: the new figures change several rankings (ASML, RACE and MLI had no rival figures before)"))

# ------------------------------------------------------------------ 4. share evidence: missing and second sources
for s in SHARE_MISSING:
    t = s["ticker"]
    if s.get("finding_type") in ("share figure", "ranking") and t in crow:
        r = crow[t]
        add = f" v11 ({TODAY}): {s['finding']}"
        cs.cell(r, 6, (cs.cell(r, 6).value or "") + add)
        cf.cell(rows[(t, None)], 13, (cf.cell(rows[(t, None)], 13).value or "") + add)
        for so in s.get("sources", [])[:3]:
            cs.cell(r, 7, (cs.cell(r, 7).value or "") + f"\n{so.get('research_firm') or so.get('publisher')}, via {so.get('publisher')} ({so.get('published')})")
            sources.append((t, "Secondary", f"{so.get('publisher')}: {so.get('research_firm', '')}. {so.get('published', '')}. {so.get('url', '')}", f"Used for: share evidence (v11). {s['finding']} Quote: {str(so.get('quote', ''))[:300]}"))
for s in SHARE_SECOND:
    t = s["ticker"]
    if t in crow and s.get("verdict") and s["verdict"] != "no second source found":
        r = crow[t]
        add = f" Second source (v11, {TODAY}), {s['verdict']}: {s['second_source_finding']}"
        cs.cell(r, 6, (cs.cell(r, 6).value or "") + add)
        cf.cell(rows[(t, None)], 13, (cf.cell(rows[(t, None)], 13).value or "") + add)
        for so in s.get("sources", [])[:2]:
            cs.cell(r, 7, (cs.cell(r, 7).value or "") + f"\n{so.get('research_firm') or so.get('publisher')}, via {so.get('publisher')} ({so.get('published')})")
            sources.append((t, "Secondary", f"{so.get('publisher')}: {so.get('research_firm', '')}. {so.get('published', '')}. {so.get('url', '')}", f"Used for: second source for the share evidence (v11): {s['verdict']}. Quote: {str(so.get('quote', ''))[:300]}"))

for s in SHARE_SECOND:
    t = s["ticker"]
    if t in crow and s.get("verdict") == "no second source found":
        add = f" Second source (v11, {TODAY}): none found. {s['second_source_finding']}"
        cs.cell(crow[t], 6, (cs.cell(crow[t], 6).value or "") + add)
        cf.cell(rows[(t, None)], 13, (cf.cell(rows[(t, None)], 13).value or "") + add)
changes.append(("Competitors", "F6:G30; Competitor figures M (company rows)", f"Share evidence added for the 9 companies that had none (IDXX, MANH, CF, CTAS, DECK, FAST, MLI, MPWR, QLYS), and a second source sought for 19: found for 17 (6 agree, 11 partly agree), none for QCOM and MANH. Each addition is marked v11 with its source and date; sources in column G and on the Sources sheet.", "v11: item 2 of 'Still to source'"))

# verdicts that the new evidence changes (column E, and the opening of M on Competitor figures)
NEW_E = {
    "IDXX": "IDEXX leads, with almost half of veterinary diagnostics",
    "MANH": "Rated a leader; no research-firm share figure",
    "CF": "Largest, with about 40% of North American ammonia capacity",
    "DECK": "HOKA tied first in US running shoes, but growing slower than On",
    "FAST": "First among fastener distributors; a fragmented market",
    "MLI": "4% of a global market; no US share found",
    "MPWR": "About half of one key Nvidia power socket; no overall share",
    "QLYS": "Third: Tenable 33.5%, Rapid7 21.5%, Qualys 19.4%",
}
for t, v in NEW_E.items():
    old = cs.cell(crow[t], 5).value
    cs.cell(crow[t], 5, v)
    m = cf.cell(rows[(t, None)], 13).value or ""
    if old and m.startswith(old):
        cf.cell(rows[(t, None)], 13, v + m[len(old):])
changes.append(("Competitors", "E (8 rows: IDXX, MANH, CF, DECK, FAST, MLI, MPWR, QLYS); Competitor figures M", "Short verdicts rewritten to match the new share evidence.", "v11: the verdict follows the evidence"))

# On's growth: the workbook's 22% was constant-currency
r = crow["DECK"]
for sheet, cell in ((cs, (r, 6)), (cf, (rows[("DECK", None)], 13))):
    v = sheet.cell(*cell).value
    if "On up about 22% in Q2 2026" in v:
        sheet.cell(*cell, v.replace("On up about 22% in Q2 2026", "On up 13.5% in Q2 2026 as reported (21.6% in constant currency, per its filing)"))
changes.append(("Competitors", "F", "DECK: On's Q2 2026 growth corrected from 'about 22%' to 13.5% as reported (21.6% was the constant-currency figure).", "v11: second-source check against On's own filing"))

# ------------------------------------------------------------------ 5. Cintas wording
r = crow["CTAS"]
if (cs.cell(r, 5).value or "").startswith("Large enough that the FTC objects"):
    cs.cell(r, 5, "Large enough that FTC staff reportedly want to block the merger")
    cf_r = rows[("CTAS", None)]
    cf.cell(cf_r, 13, cf.cell(cf_r, 13).value.replace("Large enough that the FTC objects to the merger", "Large enough that FTC staff reportedly want to block the merger"))
add = " From the filings (v11): " + E["ctas_unf"]
cs.cell(r, 6, cs.cell(r, 6).value + add)
cf.cell(rows[("CTAS", None)], 13, cf.cell(rows[("CTAS", None)], 13).value + add)
sources.append(("CTAS", "Primary", "Cintas 10-K for the year to 31 May 2026 (filed 29 Jul 2026) and 8-K of 6 Oct 2026 (EDGAR).", "Used for: UniFirst merger status. " + E["ctas_unf"]))
changes.append(("Competitors", "E20, F20; Competitor figures M61", "Verdict softened from 'the FTC objects' to 'FTC staff reportedly want to block': the source is a press report and the FTC had not voted. Merger status from Cintas's own filings added.", "v11: the filings show a second request and a timing agreement to 11 Dec 2026, not an FTC decision"))

# ------------------------------------------------------------------ 6. one-row view: two new columns X, Y
h = cs.cell(4, 7)
for c, title, w in ((24, "Checked against its own annual report", 60), (25, "Overlapping segments of the rivals (latest fiscal year)", 70)):
    cell = cs.cell(4, c, title); style_like(cell, h); cs.column_dimensions[get_column_letter(c)].width = w
for t, r in crow.items():
    k = tenk.get(t)
    if k:
        cs.cell(r, 24, f"{k['verdict']} {k['doc']} names: {k['named']}.").alignment = WRAP
    segs = []
    for i in range(3):
        rr = rows.get((t, i))
        if rr and cf.cell(rr, 16).value:
            segs.append(f"{i + 1}. {cf.cell(rr, 16).value}")
    if segs:
        cs.cell(r, 25, "\n".join(segs)).alignment = WRAP
changes.append(("Competitors", "X4:X30, Y4:Y30 (new)", "Two new columns: the result of the annual-report check, with the names each report gives, and the overlapping-segment figures of the rivals.", "v11: competitor check and item 4 of 'Still to source'"))

# ------------------------------------------------------------------ 7. notes
cf["A2"] = cf["A2"].value.replace(
    "The competitors and the overlap descriptions are my selection from general knowledge, not yet checked against each company's own 10-K 'Competition' section, except Mueller's, which are the names its 10-K gives.",
    "The competitors and the overlap descriptions are my selection; v11 checked each against the company's own latest 10-K or 20-F (column O): 14 companies' reports name all three, ASML's names two of three, and 10 reports name no competitors at all, so for those the selection rests on the share evidence only.")
cs["A2"] = cs["A2"].value.replace("The competitors are my selection, not yet checked against each company's own filings, except Mueller's.",
    "The competitors are my selection; column X gives the result of checking them against each company's own annual report (v11).")

cs["A32"] = ("Counts are on the Competitor figures sheet. After v11, of the 25: a share figure from a named research firm or public data "
             "source for 15 (FTNT, UI, LRCX, ASML, QCOM, AMAT, MSFT, QLYS, TSM, GOOGL, ANET, IDXX, CF, DECK, MLI; for CF it is capacity, "
             "and for MLI a global figure); a ranking or scale comparison for 7 (IBKR, NVDA, MANH, MEDP, TPL, RACE, FAST); and only a "
             "narrow estimate, an unsourced range or the company's own measure for 3 (MPWR, CTAS, PG). A second source was found for 17 of "
             "the 19 checked (6 agree, 11 partly agree; none for QCOM and MANH). For 9 of the 17 the second source is the companies' own "
             "filings rather than another research firm.")
cf["A106"] = ("Still to source (after v11, " + TODAY + "): (1) forward P/E for the foreign-listed rivals (no free consensus source could be "
              "read); (2) figures for the rivals that publish none: Mars (Antech), TP-Link, SMEE, Koch Fertilizer, Alsco, Cerro, "
              "Cambridge-Lee and NIBCO, plus Blue Yonder's operating result and McLaren's 2025 accounts (due by 31 Dec 2026; the row "
              "shows 2024, read by OCR from the scanned filing); (3) a research-firm share for Manhattan and Fastenal, a US-only share for "
              "Mueller, an overall power-chip share for MPS, and a second source for QCOM and MANH; (4) segment figures where the rival does "
              "not report the overlapping part (Broadcom wireless, Oracle supply-chain software, CrowdStrike exposure management, Samsung "
              "foundry and System LSI); SAP's was not checked. Done in v11: each company's own competitor list (column O), figures for IQV, "
              "UL and VNOM, the foreign-listed rivals and five private ones, and overlapping-segment figures (columns P to R).")
changes.append(("Competitor figures; Competitors", "A106; A32", "'Still to source' and the evidence counts rewritten after the v11 work.", "v11"))

# ------------------------------------------------------------------ 8. Sources rows
last = src.max_row
tmpl = [src.cell(last, c) for c in range(1, 7)]
for i, (t, kind, text, finding) in enumerate(sources, start=1):
    r = last + i
    vals = [t, "Source", kind, text, finding, f"v11 ({TODAY})"]
    for c, v in enumerate(vals, start=1):
        cell = src.cell(r, c, v); style_like(cell, tmpl[c - 1])
changes.append(("Sources", f"A{last + 1}:F{last + len(sources)}", f"{len(sources)} source rows added for the v11 competitor work, each with what it was used for.", "v11: sources for every new figure and finding"))

# ------------------------------------------------------------------ 9. Changes rows (newest first, renumbered)
n = len(changes)
chg.insert_rows(5, n)
for i, (sheet, cells, change, why) in enumerate(changes):
    r = 5 + i
    for c, v in enumerate([i + 1, "v11", sheet, cells, change, why], start=1):
        cell = chg.cell(r, c, v); style_like(cell, chg.cell(5 + n, c))
for r in range(5 + n, chg.max_row + 1):
    v = chg.cell(r, 1).value
    if isinstance(v, int):
        chg.cell(r, 1, v + n)
chg["A1"] = chg["A1"].value.replace("v10 of 30 Nov 2026)", "v10 and v11 of 30 Nov 2026)")

wb.save(OUT)
print("saved", OUT, "changes", n, "sources", len(sources))
