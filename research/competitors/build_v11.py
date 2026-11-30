"""
v11 of the Strict 25 workbook (second cut, after review): competitors checked against each company's own annual report,
missing competitor figures filled, overlapping-segment figures from the rivals' own filings, share evidence merged into one
passage per company with second sources, weak sources labelled, every source row linked, row heights fitted to the text.
Inputs: v10.xlsx, edgar_results.json, foreign.json, private.json, share_missing.json, share_second.json, manual_v11.py,
tenk/meta.json. The saved file has no cached formula values; finalize.py recalculates it in LibreOffice.
"""
import json, math, os, re, copy, sys
import openpyxl
from openpyxl.styles import Font, Alignment
from openpyxl.utils import get_column_letter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, "/home/user/Stock-trends-ideas/research/edgar")
import sec  # noqa: E402  (cached EDGAR helper: filing URLs)
import manual_v11 as M  # noqa: E402

SRC = os.path.join(HERE, "v10.xlsx")
OUT = os.path.join(HERE, "build", "Strict_25_research_and_allocation_2026-11-28_v11.xlsx")
os.makedirs(os.path.dirname(OUT), exist_ok=True)
TODAY = "30 Nov 2026"


def load(name, default):
    p = os.path.join(HERE, name)
    return json.load(open(p)) if os.path.exists(p) else default


E = load("edgar_results.json", {})
FOREIGN = load("foreign.json", [])
PRIVATE = load("private.json", [])
SHARE_MISSING = load("share_missing.json", [])
SHARE_SECOND = load("share_second.json", [])
META = load("tenk/meta.json", {})

wb = openpyxl.load_workbook(SRC)
cf, cs, src, chg = wb["Competitor figures"], wb["Competitors"], wb["Sources"], wb["Changes"]

BLUE = Font(color="0000FF")
WRAP = Alignment(wrap_text=True, vertical="top")
changes, sources = [], []   # (sheet, cells, change, why); (ticker, kind, source text with link, finding)


def style_like(dst, srcc):
    dst.font = copy.copy(srcc.font); dst.fill = copy.copy(srcc.fill); dst.border = copy.copy(srcc.border)
    dst.alignment = copy.copy(srcc.alignment); dst.number_format = srcc.number_format


def latest_url(ticker, form):
    try:
        return sec.filings(ticker, form)[0][5]
    except Exception:
        return ""


def kind_of(text, default):
    low = text.lower()
    return next((lab for k, lab in M.WEAK if k in low), default)


# ------------------------------------------------------------------ rows of Competitor figures
rows = {}
for r in range(5, cf.max_row + 1):
    t, kind = cf.cell(r, 1).value, cf.cell(r, 2).value
    if t and kind == "Company":
        rows[(t, None)] = r
    elif t and str(kind or "").startswith("Competitor"):
        rows[(t, int(str(kind).split()[-1]) - 1)] = r
TICKERS = [t for (t, i) in rows if i is None]
crow = {cs.cell(r, 1).value: r for r in range(6, 31)}

# ------------------------------------------------------------------ 1. annual-report check (Competitor figures O; Competitors X)
hdr = cf.cell(4, 13)
for c, title in {15: "In the company's own annual report?", 16: "Overlapping segment, latest fiscal year (from the rival's filing)",
                 17: "Segment revenue growth", 18: "Segment operating margin"}.items():
    style_like(cf.cell(4, c, title), hdr)
for col, w in (("O", 46), ("P", 60), ("Q", 12), ("R", 12)):
    cf.column_dimensions[col].width = w

tenk = E["tenk"]
for t in TICKERS:
    k = tenk[t]
    cf.cell(rows[(t, None)], 15, f"{k['doc']}. Names: {k['named']}.").alignment = WRAP
    for i in range(3):
        r = rows.get((t, i))
        if not r:
            continue
        v = "Named in it." if k["hits"][i] else ("Not named: the report names no competitors." if not any(k["hits"]) else "Not named in it.")
        cf.cell(r, 15, v).alignment = WRAP
        basis = cf.cell(r, 14).value or ""
        old = "My selection; not yet checked against the 10-K."
        if basis.startswith(old):
            new = (f"My selection, confirmed: named in the company's own annual report ({k['doc']})." if k["hits"][i]
                   else f"My selection; the company's annual report ({k['doc']}) " + ("names no competitors." if not any(k["hits"]) else "does not name this one."))
            cf.cell(r, 14, new + basis[len(old):])
    url = META.get(t, {}).get("url", "")
    sources.append((t, "Primary", f"{t} annual report, competition section: {k['doc']}. {url}",
                    f"Used for: competitor check. Names: {k['named']}. {k['verdict']}"))
changes.append(("Competitor figures", "O4:O104 (new); N (Basis), 75 competitor rows",
                "New column O: whether each competitor is named in the company's own latest 10-K or 20-F, with the full list of names on the company row. 'My selection; not yet checked against the 10-K' in column N replaced by the result.",
                f"v11 ({TODAY}): Vadim asked to check the competitors; item 1 of 'Still to source'"))

# ------------------------------------------------------------------ 2. overlapping segments (Competitor figures P:R)
FORM = {"NTR": r"40-F"}
nseg = 0
for key, s in E["segments"].items():
    t, rt = key.split("|")
    r = next((rows[(t, i)] for i in range(3) if (t, i) in rows and cf.cell(rows[(t, i)], 4).value == rt), None)
    if not r:
        print("segment row not found", key); continue
    cf.cell(r, 16, s["text"]).alignment = WRAP
    for c, v in ((17, s.get("g")), (18, s.get("m"))):
        cell = cf.cell(r, c, v if v is not None else "n/a"); cell.number_format = "0.0%"; cell.font = BLUE if v is not None else Font()
    nseg += 1
    if s.get("no_source"):
        continue
    url = latest_url(rt, FORM.get(rt, r"(10-K|20-F)"))
    filed = re.search(r"\(([^()]*filed[^()]*)\)", s["text"])
    sources.append((t, "Primary", f"{rt} annual report, segment table ({filed.group(1) if filed else 'latest annual report'}). {url}",
                    f"Used for: overlapping segment of {rt}: {s['text']}"))
changes.append(("Competitor figures", "P4:R104 (new)",
                f"New columns: the overlapping segment's revenue, growth and margin from the rival's own latest 10-K or 40-F, where only part of the rival competes ({nseg} pairs, including the rivals that do not report the overlapping part, which the text says).",
                "v11: item 4 of 'Still to source'"))

# ------------------------------------------------------------------ 3. figures for IQV, UL, VNOM
BASIS_FIX = [("No figures: not listed in the US.", "Not listed in the US, so the market-data source has no figures; those here are from its own (or its owner's) report."),
             ("The data source returned no figures for this ticker.", "The market-data source returned nothing for this ticker; the figures here are from its SEC filings.")]


def fix_basis(r):
    v = cf.cell(r, 14).value or ""
    for a, b in BASIS_FIX:
        v = v.replace(a, b)
    cf.cell(r, 14, v)


for rt, f in E["missing_us"].items():
    for (t, i), r in rows.items():
        if i is not None and cf.cell(r, 4).value == rt:
            for c, k in ((7, "growth"), (8, "margin"), (9, "roe"), (10, "fpe")):
                cf.cell(r, c, f[k]).font = BLUE
            fix_basis(r)
            cf.cell(r, 14, cf.cell(r, 14).value + f" Figures (v11): {f['basis']}")
            cik = sec.cik(rt)
            sources.append((t, "Primary", f"{rt}: SEC XBRL company facts, read {TODAY}. https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json",
                            f"Used for: {rt} revenue, operating income, net income and equity. {f['basis']}"))
            sources.append((t, "Secondary", f"{rt}: Nasdaq consensus EPS (Zacks data) and 17 Nov 2026 close, read {TODAY}. https://www.nasdaq.com/market-activity/stocks/{rt.lower()}/earnings",
                            f"Used for: {rt} forward P/E (FY2027 consensus EPS over the 17 Nov 2026 close)."))
changes.append(("Competitor figures", "G:J for IQV (row 31), VNOM (row 51), UL (row 102)",
                "Figures filled from the companies' own SEC XBRL data (trailing four quarters for IQV and VNOM; FY2025 for Unilever, which reports half-yearly) and forward P/E from the 17 Nov 2026 close over Nasdaq's FY2027 consensus EPS. Basis in column N.",
                "v11: item 3 of 'Still to source' (the data source had returned nothing for these three)"))

# ------------------------------------------------------------------ 4. foreign-listed and private rivals
RIVAL_KEYS = ["fujifilm", "tokyo electron", "asm international", "nikon", "canon", "mediatek", "samsung", "yara", "aston martin",
              "infineon", "mars", "fidelity", "tp-link", "blue yonder", "shanghai micro", "smee", "koch", "lamborghini", "mclaren",
              "alsco", "wuerth", "cerro", "cambridge-lee", "nibco"]
# Figures for a different (older) period than the others are kept out of the comparison and given in words.
OUT_OF_PERIOD = {"mclaren": ("Not listed in the US. Its latest filed accounts are for 2024 (turnover GBP 694.0M against GBP 377.1M, up 84%; "
                             "operating loss GBP 99.1M; 3,189 cars sold), read by OCR from the scanned Companies House filing. They are a "
                             "year behind the other rivals' figures, so they are left out of the comparison; the 2025 accounts are due "
                             "by 31 Dec 2026.")}


def fill_rival(entry, label_):
    nm = entry.get("name", "")
    key = next((k for k in RIVAL_KEYS if k in nm.lower().replace("ü", "ue")), None)
    hit = [(t, i, r) for (t, i), r in rows.items() if i is not None and key and key in str(cf.cell(r, 3).value).lower()]
    if not hit:
        print("no row for", nm); return 0
    done = 0
    for t, i, r in hit:
        seg = E.get("segments_by_name", {}).get(f"{t}|{key}")
        if seg:
            cf.cell(r, 16, seg["text"]).alignment = WRAP
            for c, v in ((17, seg.get("g")), (18, seg.get("m"))):
                cell = cf.cell(r, c, v if v is not None else "n/a"); cell.number_format = "0.0%"; cell.font = BLUE if v is not None else Font()
        if key in OUT_OF_PERIOD:
            cf.cell(r, 14, (cf.cell(r, 14).value or "").replace("No figures: not listed in the US.", OUT_OF_PERIOD[key]))
            continue
        vals = {7: entry.get("revenue_growth"), 8: entry.get("operating_margin"),
                9: None if entry.get("roe_not_meaningful") else entry.get("roe"), 10: entry.get("forward_pe")}
        if all(v is None for v in vals.values()):
            continue
        for c, v in vals.items():
            if v is not None:
                cf.cell(r, c, v).font = BLUE
        fix_basis(r)
        used = [s for s in entry.get("sources", []) if "not used" not in str(s.get("primary_or_secondary", ""))]
        srcs = "; ".join(f"{s.get('title') or s.get('publisher') or ''} ({s.get('published', '')})" for s in used[:3])
        cf.cell(r, 14, cf.cell(r, 14).value + f" Figures (v11, {label_}): {entry.get('fiscal_year_label') or ''}, from {srcs}. {entry.get('notes') or ''}".rstrip())
        done += 1
    if key not in OUT_OF_PERIOD:
        for s in [x for x in entry.get("sources", []) if "not used" not in str(x.get("primary_or_secondary", ""))][:4]:
            text = f"{s.get('title', '')}. {s.get('published', '')}. {s.get('url', '')}"
            sources.append((hit[0][0], kind_of(text, "Primary" if str(s.get("primary_or_secondary", "")).startswith("primary") else "Secondary"),
                            text, f"Used for: {nm} figures ({label_}). Quote: {str(s.get('quote', ''))[:300]}"))
    else:
        s = entry["sources"][0]
        sources.append((hit[0][0], "Primary", f"{s.get('title', 'Companies House accounts')}. {s.get('published', '')}. {s.get('url', '')}",
                        f"Used for: McLaren 2024 figures, given in words only (a year older than the others; read by OCR). Quote: {str(s.get('quote', ''))[:300]}"))
    return done


nf = sum(fill_rival(e, "annual report") for e in FOREIGN)
npv = sum(fill_rival(e, "owner's report") for e in PRIVATE)
changes.append(("Competitor figures", "G:J and N, foreign-listed and private rivals",
                f"Figures added for {nf} foreign-listed and {npv} private or subsidiary rival rows from their own (or their owners') latest annual reports; fiscal-year basis, stated in column N, where 'No figures' is replaced. McLaren's latest accounts are for 2024, a year behind, so they are given in words in column N and left out of the figures and rankings. Rivals that publish nothing stay n/a.",
                "v11: item 3 of 'Still to source'"))

# ------------------------------------------------------------------ 5. share evidence, one passage per company
SS = {s["ticker"]: s for s in SHARE_SECOND}
ctas_unf = E["ctas_unf"]
base = {}
for t, r in crow.items():
    f = cs.cell(r, 6).value or ""
    k = min([x for x in (f.find("Growth and margin gap"), f.find("No listed competitor has figures")) if x >= 0], default=len(f))
    base[t] = f[:k].rstrip()

for t, text in M.EVIDENCE.items():                       # the nine merged by hand
    base[t] = text.format(ctas_unf=ctas_unf)
    cs.cell(crow[t], 7, M.SOURCES_COL[t])
for t, s in SS.items():                                   # second sources for the rest, before the gap sentence
    if t in M.EVIDENCE:
        continue
    if s["verdict"] == "no second source found":
        base[t] += f" Second source (v11): none found. {s['second_source_finding']}"
    else:
        base[t] += f" Second source (v11), {s['verdict']}: {s['second_source_finding']}"
        for so in s.get("sources", [])[:2]:
            cs.cell(crow[t], 7, (cs.cell(crow[t], 7).value or "") + f"\n{so.get('research_firm') if so.get('research_firm') and not str(so.get('research_firm')).startswith('None') else so.get('publisher')} ({so.get('published')})")
# sources rows for all share findings
for s in SHARE_MISSING + SHARE_SECOND:
    for so in s.get("sources", [])[:3]:
        text = f"{so.get('publisher')}: {so.get('research_firm', '')}. {so.get('published', '')}. {so.get('url', '')}"
        if "http" not in text:
            continue
        sources.append((s["ticker"], kind_of(text, "Secondary"), text,
                        f"Used for: share evidence (v11){': ' + s['verdict'] if s.get('verdict') else ''}. Quote: {str(so.get('quote', ''))[:300]}"))

# verdicts
for t, v in M.VERDICT.items():
    cs.cell(crow[t], 5, v)
# Competitor figures M on company rows = verdict + evidence (no gap sentence there)
for t in TICKERS:
    cf.cell(rows[(t, None)], 13, f"{cs.cell(crow[t], 5).value}. {base[t]}")
sources.append(("CTAS", "Primary", f"Cintas 10-K for the year to 31 May 2026 (filed 29 Jul 2026). {latest_url('CTAS', r'10-K')}", "Used for: UniFirst merger agreement and terms. " + ctas_unf))
sources.append(("CTAS", "Primary", "Cintas 8-K of 6 Oct 2026 (FTC second request, timing agreement). https://www.sec.gov/Archives/edgar/data/723254/000095010326015293/0000950103-26-015293.txt", "Used for: UniFirst merger status. " + ctas_unf))
agree = sum(1 for s in SHARE_SECOND if s["verdict"] == "agrees")
partly = sum(1 for s in SHARE_SECOND if s["verdict"] == "partly agrees")
none_ = [s["ticker"] for s in SHARE_SECOND if s["verdict"] == "no second source found"]
changes.append(("Competitors", "E, F, G (rows 6 to 30); Competitor figures M (company rows)",
                f"Share evidence rewritten as one passage per company. The nine that said 'no figure found' (IDXX, MANH, CF, CTAS, DECK, FAST, MLI, MPWR, QLYS) were merged by hand with the new evidence and their verdicts rewritten; IDEXX's verdict now gives the range of estimates (over 30% in 2025 to almost half in 2023) rather than the higher one. For the others a second source was sought and placed before the growth and margin sentence: found for {agree + partly} of {len(SHARE_SECOND)} ({agree} agree, {partly} partly agree), none for {' and '.join(none_)}.",
                "v11, review fixes 4 to 6: evidence was appended, not merged, in the first cut of v11"))
changes.append(("Competitors", "E20, F20",
                "Cintas: verdict softened from 'the FTC objects' to 'FTC staff reportedly want to block': the source is a press report and the FTC had not voted. Merger status from Cintas's own filings added.",
                "v11: the filings show a second request and a timing agreement to 11 Dec 2026, not an FTC decision"))
changes.append(("Competitors", "E22, F22 (DECK)",
                "Deckers: On's Q2 2026 growth corrected from 'about 22%' to 13.5% as reported (21.6% in constant currency), and the 'slower than On' verdict now rests on the same quarter, July to September 2026: On 17.2% against HOKA about 7%.",
                "v11, review fix 4: the first cut compared different periods"))

# ------------------------------------------------------------------ 6. growth and margin gap sentence, recomputed
SHORT = {"Tokyo Electron": "TEL", "ASM International": "ASMI", "Fujifilm": "Fujifilm", "Fidelity": "Fidelity", "Wuerth": "Wuerth",
         "Blue Yonder": "Blue Yonder", "Infineon": "Infineon", "Nikon": "Nikon", "Canon": "Canon", "MediaTek": "MediaTek",
         "Samsung": "Samsung", "Yara": "Yara", "Lamborghini": "Lamborghini", "Aston Martin": "Aston Martin"}


def label(r):
    tk = cf.cell(r, 4).value
    if tk:
        return tk
    nm = str(cf.cell(r, 3).value)
    return next((v for k, v in SHORT.items() if nm.startswith(k)), nm.split()[0])


def gap_sentence(t):
    out = []
    for col, what, top, bottom in ((7, "Revenue growth", "fastest", "slowest"), (8, "Operating margin", "highest", "lowest")):
        me = cf.cell(rows[(t, None)], col).value
        others = [(label(rows[(t, i)]), cf.cell(rows[(t, i)], col).value) for i in range(3) if (t, i) in rows]
        others = [(n, v) for n, v in others if isinstance(v, (int, float))]
        if not isinstance(me, (int, float)) or not others:
            continue
        allv = sorted([me] + [v for _, v in others], reverse=True)
        k, n = allv.index(me) + 1, len(allv)
        rank = top if k == 1 else bottom if k == n else {2: "second", 3: "third"}.get(k, f"number {k}")
        out.append(f"{what}: {t} {me * 100:.1f}% against " + ", ".join(f"{nm} {v * 100:.1f}%" for nm, v in others) + f", so {rank} of {n}.")
    if not out:
        return "No competitor publishes comparable figures, so there is no growth or margin gap to show."
    return ("Growth and margin gap (figures at right; rivals without a US listing are on their own latest fiscal year, see Basis on "
            "the Competitor figures sheet): " + " ".join(out))


for t, r in crow.items():
    cs.cell(r, 6, base[t] + " " + gap_sentence(t))
changes.append(("Competitors", "F6:F30 (closing sentence)",
                "The 'Growth and margin gap' sentence recomputed for all 25 from the filled figures, including foreign-listed and private rivals where they publish figures for the same period (McLaren's 2024 figures are excluded).",
                "v11: the new figures change several rankings (ASML, RACE and MLI had no rival figures before)"))

# ------------------------------------------------------------------ 7. one-row view: columns X, Y
h = cs.cell(4, 7)
for c, title, w in ((24, "Checked against its own annual report", 60), (25, "Overlapping segments of the rivals (latest fiscal year)", 70)):
    style_like(cs.cell(4, c, title), h); cs.column_dimensions[get_column_letter(c)].width = w
for t, r in crow.items():
    k = tenk[t]
    cs.cell(r, 24, f"{k['verdict']} {k['doc']} names: {k['named']}.").alignment = WRAP
    segs = [f"{i + 1}. {cf.cell(rows[(t, i)], 16).value}" for i in range(3) if (t, i) in rows and cf.cell(rows[(t, i)], 16).value]
    if segs:
        cs.cell(r, 25, "\n".join(segs)).alignment = WRAP
changes.append(("Competitors", "X4:X30, Y4:Y30 (new)", "Two new columns: the result of the annual-report check, with the names each report gives, and the overlapping-segment figures of the rivals.", "v11"))

# ------------------------------------------------------------------ 8. notes
cf["A2"] = cf["A2"].value.replace(
    "The competitors and the overlap descriptions are my selection from general knowledge, not yet checked against each company's own 10-K 'Competition' section, except Mueller's, which are the names its 10-K gives.",
    "The competitors and the overlap descriptions are my selection; v11 checked each against the company's own latest 10-K or 20-F (column O): 14 companies' reports name all three, ASML's names two of three, and 10 reports name no competitors at all, so for those the selection rests on the share evidence only.")
cs["A2"] = cs["A2"].value.replace("The competitors are my selection, not yet checked against each company's own filings, except Mueller's.",
                                  "The competitors are my selection; column X gives the result of checking them against each company's own annual report (v11).")
cs["A32"] = (f"Counts are on the Competitor figures sheet. After v11, of the 25: a share figure from a named research firm or public data "
             f"source for 14 (FTNT, UI, LRCX, ASML, QCOM, AMAT, MSFT, QLYS, TSM, GOOGL, ANET, IDXX, CF, DECK; CF's is capacity, and "
             f"IDEXX's sources disagree, from over 30% to almost half); a ranking or scale comparison for 7 (IBKR, NVDA, MANH, MEDP, TPL, "
             f"RACE, FAST); and no reliable figure, only a weak estimate or the company's own measure, for 4 (MLI, MPWR, CTAS, PG). A second "
             f"source was found for {agree + partly} of the {len(SHARE_SECOND)} checked ({agree} agree, {partly} partly agree; none for "
             f"{' and '.join(none_)}); for 9 of them it is the companies' own filings rather than another research firm. Weak sources are "
             f"labelled as such in column C of the Sources sheet.")
cf["A106"] = ("Still to source (after v11, " + TODAY + "): (1) forward P/E for the foreign-listed rivals (no free consensus source could be "
              "read); (2) figures for the rivals that publish none: Mars (Antech), TP-Link, SMEE, Koch Fertilizer, Alsco, Cerro, "
              "Cambridge-Lee and NIBCO, plus Blue Yonder's operating result and McLaren's 2025 accounts (due by 31 Dec 2026; 2024 is given "
              "in words in column N); (3) a research-firm share for Manhattan and Fastenal, any reliable share for Mueller and MPS (the "
              "only figures found are a report seller's and one analyst's), and a second source for "
              f"{' and '.join(none_)}; (4) segment figures where the rival does not report the overlapping part (Broadcom wireless, Oracle "
              "supply-chain software, CrowdStrike exposure management, Samsung foundry and System LSI); SAP's was not checked. Done in "
              "v11: each company's own competitor list (column O), figures for IQV, UL and VNOM, the foreign-listed rivals and four private "
              "ones, and overlapping-segment figures (columns P to R).")
for ws_ in (cs, cf):
    ws_["A1"] = ws_["A1"].value.replace("30 Nov 2026)", "30 Nov 2026; competitors checked and gaps filled in v11)")
cs["A2"] = cs["A2"].value.replace("The share evidence was read from the pages named on 30 Nov 2026, once, and has not been cross-checked.",
                                  "The share evidence was read from the pages named on 30 Nov 2026; v11 sought a second source for 19 companies, and column F says what was found.")
cf["A2"] = cf["A2"].value.replace("Each page was read once and not cross-checked against a second source.",
                                  "Each page was read once; v11 sought a second source for 19 companies (see the Competitors sheet, column F).")
changes.append(("Competitor figures; Competitors", "A1, A2, A106; A1, A2, A32", "Notes, 'Still to source' and the evidence counts rewritten after the v11 work; counts taken from the cells.", "v11, review fix 8"))

# ------------------------------------------------------------------ 9. Sources rows
last = src.max_row
tmpl = [src.cell(last, c) for c in range(1, 7)]
for i, (t, kind, text, finding) in enumerate(sources, start=1):
    for c, v in enumerate([t, "Source", kind, text, finding, f"v11 ({TODAY})"], start=1):
        style_like(src.cell(last + i, c, v), tmpl[c - 1])
nolink = [s for s in sources if "http" not in s[2]]
weak = sum(1 for s in sources if s[1].startswith("Weak"))
changes.append(("Sources", f"A{last + 1}:F{last + len(sources)}",
                f"{len(sources)} source rows added for the v11 competitor work, each with its link and what it was used for; {weak} are labelled weak in column C (market-report sellers, one analyst's estimate, unsourced figures, second-hand claims).",
                "v11, review fixes 7 and 8"))
print("source rows without a link:", len(nolink), nolink[:5])

# ------------------------------------------------------------------ 10. house style: "about", never "~", in everything v11 wrote
for ws_ in (cf, cs, src):
    for row in ws_.iter_rows():
        for c in row:
            if isinstance(c.value, str) and "~" in c.value and not c.value.startswith("="):
                c.value = re.sub(r"~\s*", "about ", c.value)

# ------------------------------------------------------------------ 11. Changes rows (newest first, renumbered)
n = len(changes)
chg.insert_rows(5, n)
for i, (sheet, cells, change, why) in enumerate(changes):
    for c, v in enumerate([i + 1, "v11", sheet, cells, change, why], start=1):
        style_like(chg.cell(5 + i, c, v), chg.cell(5 + n, c))
for r in range(5 + n, chg.max_row + 1):
    if isinstance(chg.cell(r, 1).value, int):
        chg.cell(r, 1, chg.cell(r, 1).value + n)
chg["A1"] = chg["A1"].value.replace("v10 of 30 Nov 2026)", "v10 and v11 of 30 Nov 2026)")

# ------------------------------------------------------------------ 12. row heights fitted to the text (review fix 1)
MAXH = 409.0


def merged_range(ws_, r, c):
    for mr in ws_.merged_cells.ranges:
        if mr.min_row <= r <= mr.max_row and mr.min_col <= c <= mr.max_col:
            return mr
    return None


def lines_needed(ws_, r, c, width):
    v = ws_.cell(r, c).value
    if not isinstance(v, str) or v.startswith("="):
        return 0
    per = max(1.0, width * 1.2)          # characters per line at 10-point Calibri, allowing for proportional type
    return sum(max(1, math.ceil(len(part) / per)) for part in v.split("\n"))


def fit(ws_, first, last_, cols, line_pt=13.5):
    tall = []                               # merged cells spanning several rows: fitted after the single rows
    for r in range(first, last_ + 1):
        lines = 1
        for c in cols:
            mr = merged_range(ws_, r, c)
            if mr and (mr.min_row != r or mr.min_col != c):
                continue
            cell = ws_.cell(r, c)
            if isinstance(cell.value, str) and not cell.value.startswith("="):
                cell.alignment = Alignment(wrap_text=True, vertical="top", horizontal=cell.alignment.horizontal)
            width = sum((ws_.column_dimensions[get_column_letter(x)].width or 8.43) for x in range(mr.min_col, mr.max_col + 1)) if mr \
                else (ws_.column_dimensions[get_column_letter(c)].width or 8.43)
            n_ = lines_needed(ws_, r, c, width)
            if mr and mr.max_row > mr.min_row:
                tall.append((mr, n_)); continue
            lines = max(lines, n_)
        ws_.row_dimensions[r].height = min(MAXH, lines * line_pt + 4)
    for mr, n_ in tall:
        need = n_ * line_pt + 4
        rs = range(mr.min_row, mr.max_row + 1)
        have = sum(ws_.row_dimensions[x].height or 15 for x in rs)
        if have < need:
            add = (need - have) / len(rs)
            for x in rs:
                ws_.row_dimensions[x].height = min(MAXH, (ws_.row_dimensions[x].height or 15) + add)


# widen the longest-text columns on Competitors so no row needs more than Excel's 409 points
longest = max(len(cs.cell(r, 6).value) for r in range(6, 31))
need = longest / (1.2 * (MAXH - 4) / 13.5) + 4
if (cs.column_dimensions["F"].width or 0) < need:
    cs.column_dimensions["F"].width = round(need)
fit(cs, 6, 30, range(1, 26))
fit(cs, 32, 32, [1])
fit(cf, 5, 104, range(1, 19))
fit(cf, 106, 106, [1])
fit(src, last + 1, last + len(sources), range(1, 7))
fit(chg, 5, 4 + n, range(1, 7))
print("Competitors F width", cs.column_dimensions["F"].width, "max height", max(cs.row_dimensions[r].height for r in range(6, 31)))

wb.save(OUT)
print("saved", OUT, "changes", n, "sources", len(sources))
