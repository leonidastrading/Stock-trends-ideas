#!/usr/bin/env python3
"""
One readable PDF per company from the Strict 25 workbook: the company's research from every tab, arranged as a report
(the business, why it wins, what could go wrong, management, ownership and pay, valuation, scores, the quality screen,
verdict, then short notes on the data), with its logo, its website (from its own 10-K or 20-F) and a five-year weekly
price chart (OHLC bars with volume, from Nasdaq's daily history). Sources and the workbook's change log are left out.

  python3 research/company_pdfs/build.py WORKBOOK.xlsx OUT_DIR TICKER [TICKER ...]

Logos come from financialmodelingprep.com/image-stock/<TICKER>.png (the same source as the scout's cards); websites
from the company's latest annual report on EDGAR (research/edgar/sec.py). Prices are Nasdaq's split-adjusted closes.
This is research, not advice.
"""
import io, json, os, re, sys, time, urllib.request, datetime as dt
from collections import OrderedDict

import openpyxl
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.dates import date2num, DateFormatter, YearLocator
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle)

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "edgar"))
import sec  # noqa: E402

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
CACHE = os.path.join(HERE, "cache")
os.makedirs(CACHE, exist_ok=True)

INK, MUTED, RULE, ACCENT, POS, NEG = colors.HexColor("#1f2933"), colors.HexColor("#616e7c"), colors.HexColor("#d9dee4"), colors.HexColor("#1f4e8c"), "#2f855a", "#c53030"


def get(url, binary=False, accept="*/*"):
    path = os.path.join(CACHE, re.sub(r"[^A-Za-z0-9]+", "_", url)[-180:])
    if os.path.exists(path):
        data = open(path, "rb").read()
    else:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        open(path, "wb").write(data)
    return data if binary else data.decode("utf8", "ignore")


# ------------------------------------------------------------------ workbook

def fmt(value, number_format):
    """A cell as the workbook shows it (percent, money, plain number), not the raw float."""
    if value is None:
        return ""
    if isinstance(value, (dt.datetime, dt.date)):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, (int, float)):
        f = number_format or ""
        if "%" in f:
            dec = len(f.split(".")[1].split("%")[0]) if "." in f else 0
            return f"{value * 100:.{dec}f}%"
        if "$" in f:
            return f"${value:,.0f}" if abs(value) >= 100 else f"${value:,.2f}"
        if isinstance(value, int) or float(value).is_integer():
            return f"{int(value):,}" if abs(value) >= 10000 else str(int(value))
        return f"{value:,.2f}" if abs(value) >= 100 else f"{value:.4g}" if abs(value) < 1 else f"{value:.2f}"
    return str(value).strip()


def sections_for(wb, ticker):
    """Every tab: each table whose first column is a ticker, its header and this company's rows, under the nearest title."""
    out = OrderedDict()
    for ws in wb.worksheets:
        if ws.title in ("Changes", "Sources", "Principles"):
            continue
        header, title = None, ws.title
        for r in range(1, ws.max_row + 1):
            a = ws.cell(r, 1).value
            if isinstance(a, str) and a.strip() == "Ticker":
                header = [ws.cell(r, c).value for c in range(1, ws.max_column + 1)]
                continue
            if isinstance(a, str) and re.match(r"^\d+\.\s", a.strip()) and not any(ws.cell(r, c).value is not None for c in range(2, 4)):
                title = f"{ws.title}: {a.strip()}"
                header = None
                continue
            if header and isinstance(a, str) and a.strip() == ticker:
                pairs = []
                group = ""
                for c in range(2, ws.max_column + 1):
                    h, cell = header[c - 1], ws.cell(r, c)
                    h = str(h).strip() if h else ""
                    # Column headings that only make sense after the one that opens their group (Profit Y-4, Y-3 ...; Trailing now, 5-yr low ...).
                    m = re.match(r"^(Profit|Equity|ROE|Trailing|Forward|P/E on current-year consensus|P/E on next-year consensus)\b", h)
                    if m:
                        group = m.group(1)
                    elif group and re.match(r"^(Y-\d|Last year|Last year-end|High|Low|5-yr (low|median|high)|Now against median|Five-year average)$", h):
                        h = f"{group} · {h}"
                    v = fmt(cell.value, cell.number_format)
                    if h and v not in ("", "None"):
                        pairs.append((h, v))
                out.setdefault(title, []).extend(pairs)
    return out


def sources_for(wb, ticker):
    ws = wb["Sources"]
    rows = []
    for r in range(4, ws.max_row + 1):
        if str(ws.cell(r, 1).value or "").strip() == ticker:
            rows.append([fmt(ws.cell(r, c).value, None) for c in range(2, 7)])
    return rows


def changes_for(wb, ticker):
    ws = wb["Changes"]
    rows = []
    pat = re.compile(rf"(^|[^A-Z]){re.escape(ticker)}([^A-Z]|$)")
    for r in range(5, ws.max_row + 1):
        cells = [fmt(ws.cell(r, c).value, None) for c in range(2, 7)]
        if pat.search(cells[2] or "") or pat.search(cells[3] or ""):
            rows.append(cells)
    return rows


def principles(wb):
    ws = wb["Principles"]
    return [[fmt(ws.cell(r, c).value, None) for c in range(1, 4)] for r in range(4, ws.max_row + 1) if ws.cell(r, 1).value]


# ------------------------------------------------------------------ outside data

def website(ticker):
    """The company's own website, as its latest 10-K or 20-F states it."""
    for form in ("10-K", "20-F"):
        rows = sec.filings(ticker, form, "2025-01-01")
        if not rows:
            continue
        date, fm, acc, _, _, url = rows[0]
        text = sec.text(url)
        hits = re.findall(r"(?:https?://)?(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|io|ai|co|nl|it|tw|org))", text, re.I)
        hits = [h.lower() for h in hits if "sec.gov" not in h.lower()]
        if hits:
            best = max(set(hits), key=hits.count)
            return best, f"{fm} filed {date}"
    return None, None


def weekly_bars(ticker, years=5, end=dt.date(2026, 11, 28)):
    start = dt.date(end.year - years, end.month, end.day)
    url = f"https://api.nasdaq.com/api/quote/{ticker}/historical?assetclass=stocks&fromdate={start}&todate={end}&limit=9999"
    rows = json.loads(get(url, accept="application/json"))["data"]["tradesTable"]["rows"]
    num = lambda s: float(str(s).replace("$", "").replace(",", ""))
    daily = sorted((dt.datetime.strptime(r["date"], "%m/%d/%Y").date(), num(r["open"]), num(r["high"]), num(r["low"]), num(r["close"]), num(r["volume"])) for r in rows)
    weeks = OrderedDict()
    for d, o, h, l, c, v in daily:
        k = d - dt.timedelta(days=d.weekday())  # Monday of the week
        if k not in weeks:
            weeks[k] = [d, o, h, l, c, v]
        else:
            w = weeks[k]
            w[0], w[2], w[3], w[4], w[5] = d, max(w[2], h), min(w[3], l), c, w[5] + v
    return [(k, *w[1:]) for k, w in weeks.items()], daily[0][0], daily[-1][0]


def chart_png(ticker, bars, first, last):
    fig, (ax, axv) = plt.subplots(2, 1, figsize=(7.4, 3.9), dpi=200, sharex=True, gridspec_kw={"height_ratios": [4, 1]})
    for (d, o, h, l, c, v) in bars:
        x = date2num(d)
        col = POS if c >= o else NEG
        ax.vlines(x, l, h, color=col, linewidth=0.7)
        ax.hlines(o, x - 2.2, x, color=col, linewidth=0.7)
        ax.hlines(c, x, x + 2.2, color=col, linewidth=0.7)
        axv.bar(x, v / 1e6, width=5, color=col, alpha=0.55, linewidth=0)
    ax.set_title(f"{ticker}: weekly bars, {first:%d %b %Y} to {last:%d %b %Y} (split-adjusted)", fontsize=8.5, loc="left", color="#1f2933")
    ax.set_ylabel("Price ($)", fontsize=7)
    axv.set_ylabel("Vol (M)", fontsize=7)
    for a in (ax, axv):
        a.tick_params(labelsize=6.5)
        a.grid(axis="y", color="#e5e9ee", linewidth=0.5)
        for s in ("top", "right"):
            a.spines[s].set_visible(False)
    axv.xaxis.set_major_locator(YearLocator())
    axv.xaxis.set_major_formatter(DateFormatter("%Y"))
    fig.tight_layout(h_pad=0.4)
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    buf.seek(0)
    return buf


# ------------------------------------------------------------------ PDF (a readable company report)

AMBER = "#b7791f"
LEVEL_COLOUR = {"high": NEG, "medium": AMBER, "low": POS, "none": POS}


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def tidy(text):
    """Workbook text as readable paragraphs: update notes labelled, audit tags softened, numbered points as bullets."""
    text = str(text or "").strip()
    if not text:
        return []
    text = re.sub(r"\[from memory, unverified\]", "(not confirmed)", text)
    text = re.sub(r"\[inference, unverified\]", "(inference)", text)
    text = re.sub(r"\[(unverified|from memory)\]", "(not confirmed)", text)
    paras = []
    for raw in [p.strip(" /") for p in re.split(r"\n+", text) if p.strip(" /")]:
        # Data, price and web re-check notes are audit trail, not the story: left out of the report.
        if re.match(r"^(Web|Data|Price|Source|Sources) check\b", raw, re.I):
            continue
        label = ""
        m = re.match(r"^(Filing check|Re-check|Checked|Second check|Update)\s*\(?(\d{1,2} \w{3} \d{4})\)?\s*:?\s*", raw)
        if m:
            label, raw = f"Update, {m.group(2)}: ", raw[m.end():]
        items = re.split(r"(?:^|\s)(?=\d\)\s)", raw)
        if len([i for i in items if re.match(r"\d\)\s", i)]) >= 2:
            lead = items[0] if not re.match(r"\d\)\s", items[0]) else ""
            if lead or label:
                paras.append(("p", label + lead.strip()))
            for i in items:
                if re.match(r"\d\)\s", i):
                    paras.append(("li", re.sub(r"^\d\)\s*", "", i).strip()))
        else:
            paras.append(("p", label + raw))
    return paras


LEVEL_WORDS = r"(high|medium|low|none|mixed|tailwind|threat)"


def level_of(text):
    """The level a red-flag cell opens with ("HIGH: ...", "Low-medium: ...", "Mixed: ...", "Tailwind"), and the rest."""
    t = str(text or "").strip()
    m = re.match(rf"^{LEVEL_WORDS}(?:\s*[-/]\s*{LEVEL_WORDS})?\b(?:\s*(?:and bet|\(.*?\)))?\s*[:.]?\s*", t, re.I)
    if not m:
        return None, t
    words = [w.lower() for w in (m.group(1), m.group(2)) if w]
    rest = t[m.end():].strip()
    return "-".join(words), (rest[:1].upper() + rest[1:]) if rest else ""


def level_colour(lv):
    worst = {"high": 3, "threat": 3, "medium": 2, "mixed": 2, "low": 1, "none": 0, "tailwind": 0}
    n = max((worst.get(w, -1) for w in (lv or "").split("-")), default=-1)
    return {3: NEG, 2: AMBER, 1: POS, 0: POS}.get(n)


def build(wb, ticker, out_dir):
    ss = getSampleStyleSheet()
    body = ParagraphStyle("b", parent=ss["BodyText"], fontName="Helvetica", fontSize=9.3, leading=12.6, textColor=INK, alignment=TA_LEFT, spaceAfter=4)
    bullet = ParagraphStyle("li", parent=body, leftIndent=12, bulletIndent=2, spaceAfter=2)
    lead = ParagraphStyle("lead", parent=body, fontSize=10.5, leading=14.5)
    small = ParagraphStyle("s", parent=body, fontSize=7.6, leading=9.8, textColor=MUTED, spaceAfter=3)
    label = ParagraphStyle("l", parent=body, fontName="Helvetica-Bold", fontSize=7.4, leading=9, textColor=MUTED, spaceAfter=0)
    value = ParagraphStyle("v", parent=body, fontName="Helvetica-Bold", fontSize=11.5, leading=13.5, spaceAfter=0)
    h1 = ParagraphStyle("h1", parent=body, fontName="Helvetica-Bold", fontSize=20, leading=23)
    h2 = ParagraphStyle("h2", parent=body, fontName="Helvetica-Bold", fontSize=13.5, leading=16, textColor=ACCENT, spaceBefore=10, spaceAfter=5, keepWithNext=1)
    h3 = ParagraphStyle("h3", parent=body, fontName="Helvetica-Bold", fontSize=9.8, leading=12, spaceBefore=5, spaceAfter=2, keepWithNext=1)
    cell = ParagraphStyle("c", parent=body, fontSize=8.4, leading=10.8, spaceAfter=0)
    cellb = ParagraphStyle("cb", parent=cell, fontName="Helvetica-Bold")

    secs = sections_for(wb, ticker)
    get_ = lambda title: dict(secs.get(title, []))
    alloc, research, moat, scores, screen = get_("Allocation"), get_("Research"), get_("Moat & red flags"), get_("Scores"), get_("Screen figures")
    back = dict(secs.get("Backtest data", []))
    val = next((dict(v) for k, v in secs.items() if k.startswith("Checks (v7): 1.")), {})
    roe = next((dict(v) for k, v in secs.items() if k.startswith("Checks (v7): 3.")), {})
    splits = next((dict(v) for k, v in secs.items() if k.startswith("Checks (v7): 5.")), {})
    name = alloc.get("Company", ticker)
    site, site_src = website(ticker)
    bars, first, last = weekly_bars(ticker)
    logo = get(f"https://financialmodelingprep.com/image-stock/{ticker}.png", binary=True)

    story = []

    def text_block(t, style=body):
        out = []
        for kind, p in tidy(t):
            out.append(Paragraph(esc(p), bullet, bulletText="•") if kind == "li" else Paragraph(esc(p), style))
        return out

    def field(title, t):
        if t:
            story.append(Paragraph(esc(title), h3))
            story.extend(text_block(t))

    def table(rows, widths, header=True, zebra=False):
        t = Table(rows, colWidths=widths, repeatRows=1 if header else 0)
        style = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.3, RULE), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
        if header:
            style.append(("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef2f6")))
        t.setStyle(TableStyle(style))
        return t

    # ---- Page 1: who they are, at a glance, the chart.
    head = Table([[Image(io.BytesIO(logo), width=0.9 * inch, height=0.9 * inch, kind="proportional"),
                   [Paragraph(esc(name), h1), Spacer(1, 2),
                    Paragraph(f"<b>{ticker}</b> &nbsp;·&nbsp; {esc(alloc.get('Theme', ''))}", body),
                    Paragraph(f'<link href="https://{site}" color="#1f4e8c">{site}</link>' if site else "Website not found in its annual report", body)]]],
                 colWidths=[1.05 * inch, 6.35 * inch])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    story += [head, Spacer(1, 4)]
    what = tidy(research.get("1. How it makes money (plain terms)", ""))
    if what:
        full = " ".join(p for _, p in what)
        # The research often ends with a plain two-sentence version ("Two sentences: '...'"): that is the summary.
        m = re.search(r"Two sentences:\s*['\u2018\u201c\"](.+?)['\u2019\u201d\"](?:\s|$)", full)
        summary = m.group(1) if m else " ".join(re.split(r"(?<=[.!?])\s+", re.sub(r"\s*Two sentences:.*$", "", what[0][1]))[:2])
        story.append(Paragraph(esc(summary), lead))

    pe_next = f"{val.get('P/E on next-year consensus, low', '')}-{val.get('P/E on next-year consensus · High', '')}x" if val.get("P/E on next-year consensus, low") else "n/a"
    glance = [("Weight in the portfolio", alloc.get("Weight in use", "")), ("Role", alloc.get("Role (judgment)", "")), ("Overall score (1-5)", alloc.get("Composite score", "")), ("Red-flag level", alloc.get("Red-flag level", "")),
              ("Price, 27 Nov 2026", f"${val['Close 27 Nov 2026 (US listing, $)']}" if val.get("Close 27 Nov 2026 (US listing, $)") else "n/a"), ("P/E, last 12 months", f"{val.get('Trailing GAAP P/E', 'n/a')}x"),
              (f"P/E on {val.get('Next fiscal year', 'next-year')} estimates", pe_next), ("Free-cash-flow yield", val.get("Free-cash-flow yield", "n/a"))]
    lvl = (alloc.get("Red-flag level") or "").lower()
    grid = [[Paragraph(esc(k), label) for k, _ in glance[:4]], [Paragraph(esc(v), value) for _, v in glance[:4]],
            [Paragraph(esc(k), label) for k, _ in glance[4:]], [Paragraph(esc(v), value) for _, v in glance[4:]]]
    g = Table(grid, colWidths=[1.85 * inch] * 4)
    gs = [("BOX", (0, 0), (-1, -1), 0.6, RULE), ("LINEBELOW", (0, 1), (-1, 1), 0.4, RULE), ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4), ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f7f9fb"))]
    if lvl in LEVEL_COLOUR:
        gs.append(("TEXTCOLOR", (3, 1), (3, 1), colors.HexColor(LEVEL_COLOUR[lvl])))
    g.setStyle(TableStyle(gs))
    story += [Spacer(1, 4), g, Spacer(1, 4)]
    if alloc.get("CEO"):
        story.append(Paragraph(f"<b>CEO:</b> {esc(alloc['CEO'])} ({esc(alloc.get('Founder or hire', '').lower())}, age {esc(alloc.get('CEO age (28 Nov 2026)', ''))}, in the job since {esc(alloc.get('CEO since', ''))})", body))
    story += [Image(chart_png(ticker, bars, first, last), width=7.4 * inch, height=3.9 * inch),
              Paragraph(f"Five years of weekly bars from Nasdaq's daily prices, adjusted for splits ({len(bars)} weeks to {last:%d %b %Y}). Green: the week closed higher; red: lower.", small)]

    # ---- 1. The business
    story += [PageBreak(), Paragraph("1. The business", h2)]
    field("How it makes money", research.get("1. How it makes money (plain terms)"))
    field("Revenue mix", research.get("Revenue mix"))
    field("Who the customers are", research.get("Customer concentration"))

    # ---- 2. Why it wins
    story.append(Paragraph("2. Why it earns high returns", h2))
    if moat.get("Moat (what protects it)"):
        story.append(Paragraph(f"<b>In short:</b> {esc(moat['Moat (what protects it)'])}. <b>How lasting:</b> {esc(moat.get('How lasting', ''))}.", body))
    field("The moat in detail", research.get("2. Why it earns high returns (moat)"))
    field("Will it last 10 years?", research.get("Will it last 10 years?"))

    # ---- 3. What could go wrong
    story.append(Paragraph("3. What could go wrong", h2))
    if research.get("Biggest single risk"):
        box = Table([[[Paragraph("Biggest single risk", h3)] + text_block(research["Biggest single risk"])]], colWidths=[7.4 * inch])
        box.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fff5f5")), ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#f2c4c4")), ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8)]))
        story += [box, Spacer(1, 6)]
    flags = [("Politics, regulation and geopolitics", "Politics, regulation & geopolitics"), ("AI: threat or tailwind", "AI: threat or tailwind"), ("Competition", "Competition"),
             ("Customer or product concentration", "Customer / product concentration"), ("Key person and governance", "Key person & governance"), ("Cycle and balance sheet", "Cycle & balance sheet")]
    rows = [[Paragraph("Red flag", cellb), Paragraph("Level", cellb), Paragraph("What it is", cellb)]]
    style_rows = []
    for i, (title, key) in enumerate(flags, start=1):
        lv, rest = level_of(moat.get(key, ""))
        rows.append([Paragraph(esc(title), cell), Paragraph(f"<b>{(lv or '-').replace('-', ' to ').capitalize()}</b>", cell), Paragraph(esc(rest or moat.get(key, "")), cell)])
        if level_colour(lv):
            style_rows.append(("TEXTCOLOR", (1, i), (1, i), colors.HexColor(level_colour(lv))))
    t = table(rows, [1.9 * inch, 0.7 * inch, 4.8 * inch])
    t.setStyle(TableStyle(style_rows))
    story += [t, Spacer(1, 4)]
    field("Strongest threat to the moat", moat.get("Strongest threat to the moat (research)"))
    field("What could bring it down", moat.get("What could bring it down"))
    field("What could break it", research.get("3. What could break it"))

    # ---- 4. Management
    story.append(Paragraph("4. Management", h2))
    field("What management does with the cash", research.get("4. What management does with the cash"))
    field("Is management straight with shareholders?", research.get("5. Is management straight with shareholders?"))
    field("What they said against what happened", research.get("Examples: what they said vs what happened"))
    field("About the CEO", alloc.get("CEO background and source"))

    # ---- 5. Ownership and pay
    story.append(Paragraph("5. Ownership and pay", h2))
    field("How much insiders own", research.get("6. Insider ownership"))
    field("Insider buying and selling", research.get("Insider buying/selling"))
    field("CEO pay", research.get("CEO pay"))
    field("What pay is tied to", research.get("What pay is tied to"))
    field("Shareholders' vote on pay", research.get("Say-on-pay vote"))

    # ---- 6. Valuation
    story.append(Paragraph("6. Valuation", h2))
    if val:
        rows = [[Paragraph(x, cellb) for x in ("Measure", "Value")]]
        for k, label_ in [("Close 27 Nov 2026 (US listing, $)", "Price, 27 Nov 2026 ($)"), ("Trailing GAAP P/E", "P/E on the last 12 months' earnings"),
                          ("P/E on current-year consensus, low", f"P/E on {val.get('Current fiscal year', 'current-year')} estimates, low"), ("P/E on current-year consensus · High", f"P/E on {val.get('Current fiscal year', 'current-year')} estimates, high"),
                          ("P/E on next-year consensus, low", f"P/E on {val.get('Next fiscal year', 'next-year')} estimates, low"), ("P/E on next-year consensus · High", f"P/E on {val.get('Next fiscal year', 'next-year')} estimates, high"),
                          ("Free cash flow, last four quarters (millions)", f"Free cash flow, last four quarters ({val.get('Currency of cash flow', '')} millions)"), ("Market value (billions)", "Market value (billions)"), ("Free-cash-flow yield", "Free-cash-flow yield")]:
            if val.get(k):
                rows.append([Paragraph(esc(label_), cell), Paragraph(esc(val[k]), cell)])
        story += [table(rows, [4.4 * inch, 3.0 * inch]), Spacer(1, 6)]
    if back.get("Trailing now"):
        rows = [[Paragraph(x, cellb) for x in ("P/E", "Now", "5-yr low", "5-yr median", "5-yr high", "10-yr median")]]
        for g_, med in (("Trailing", "10-yr median trailing"), ("Forward", "10-yr median forward")):
            rows.append([Paragraph(g_, cell)] + [Paragraph(esc(back.get(k, "")), cell) for k in (f"{g_} now", f"{g_} · 5-yr low", f"{g_} · 5-yr median", f"{g_} · 5-yr high", med)])
        story += [Paragraph("P/E against its own history (Morningstar)", h3), table(rows, [1.4 * inch] + [1.2 * inch] * 5), Spacer(1, 4)]
    field("Price, P/E and free-cash-flow yield against history", research.get("Valuation (price, P/E, FCF yield vs history)"))

    # ---- 7. Scores
    story.append(Paragraph("7. Scores (1 to 5, 5 is best)", h2))
    sc = [("Easy to understand", "Understand-able"), ("Moat over 10 years", "Moat (10 yrs)"), ("Resilience", "Resilience"), ("Capital allocation", "Capital allocation"),
          ("Candor", "Candor"), ("Alignment (ownership and pay)", "Alignment (ownership/pay)"), ("Valuation", "Valuation")]
    rows = []
    for title, key in sc:
        try:
            n = int(float(scores.get(key, 0)))
        except ValueError:
            n = 0
        # Five small blocks, filled up to the score.
        dots = Table([[""] * 5], colWidths=[0.22 * inch] * 5, rowHeights=[0.13 * inch])
        dots.setStyle(TableStyle([("BACKGROUND", (i, 0), (i, 0), ACCENT if i < n else colors.HexColor("#d9dee4")) for i in range(5)] + [("LINEAFTER", (0, 0), (-1, -1), 2, colors.white)]))
        rows.append([Paragraph(esc(title), cell), dots, Paragraph(str(n), cellb)])
    rows.append([Paragraph("<b>Overall (weighted)</b>", cell), Paragraph("", cell), Paragraph(esc(scores.get("Composite (1-5)", "")), cellb)])
    rows.append([Paragraph("Quality only (leaving out valuation)", cell), Paragraph("", cell), Paragraph(esc(scores.get("Quality only (excl. valuation)", "")), cell)])
    story += [table(rows, [2.8 * inch, 1.6 * inch, 3.0 * inch], header=False), Spacer(1, 4)]
    field("Why these scores", scores.get("Score notes"))

    # ---- 8. The quality screen
    story.append(Paragraph("8. The quality screen", h2))
    rows = [[Paragraph(x, cellb) for x in ("Test", "Your dashboard", "Backtest (Morningstar)")]]
    for title, dk, bk in [("Return on equity, last year (20% or more)", "ROE last year", "ROE last year (backtest)"), ("Return on equity, 5-year average (20% or more)", "ROE 5-yr avg", "ROE 5-yr avg (backtest)"),
                          ("Net margin (15% or more)", "Net margin", "Net margin (backtest)"), ("Long-term debt to equity (0 to 0.5)", "LT debt ÷ equity", "LT debt ÷ equity (backtest)"), ("Profit growth over 5 years (above 0)", None, "5-yr profit growth (backtest)")]:
        rows.append([Paragraph(esc(title), cell), Paragraph(esc(screen.get(dk, "") if dk else ""), cell), Paragraph(esc(back.get(bk, "")), cell)])
    story += [table(rows, [3.4 * inch, 2.0 * inch, 2.0 * inch]), Spacer(1, 4)]
    story.append(Paragraph(f"<b>Result:</b> {esc(screen.get('Screen result (dashboard)', ''))}. Backtest rank {esc(screen.get('Backtest rank (QuantConnect)', ''))}; dashboard and backtest agree: {esc(screen.get('Dashboard and backtest agree?', ''))}.", body))
    if roe.get("ROE · Five-year average"):
        yrs = ["Y-4", "Y-3", "Y-2", "Y-1", "Last year"]
        rows = [[Paragraph("", cellb)] + [Paragraph(y.replace("Last year", "Last FY"), cellb) for y in yrs]]
        rows.append([Paragraph("Profit (millions)", cell)] + [Paragraph(esc(roe.get(f"Profit · {y}", roe.get(f"Profit {y}", ""))), cell) for y in yrs])
        rows.append([Paragraph("Return on equity", cell)] + [Paragraph(esc(roe.get(f"ROE · {y}", roe.get(f"ROE {y}", ""))), cell) for y in yrs])
        story += [Paragraph(f"Return on equity from the company's own filings (fiscal year ending {esc(roe.get('Last fiscal year-end', ''))}; five-year average: {esc(roe.get('ROE · Five-year average', ''))})", h3), table(rows, [1.8 * inch] + [1.12 * inch] * 5)]
    if splits.get("Splits"):
        story.append(Paragraph(f"Stock splits since 2016: {esc(splits['Splits'])}.", small))

    # ---- 9. Verdict
    story.append(Paragraph("9. Verdict", h2))
    field("For a 10-year owner", research.get("Verdict for a 10-year owner"))
    field("What would make me sell", research.get("What would make me sell"))
    field("Why this weight in the portfolio", alloc.get("Why this judgment weight"))

    # ---- Notes on the data (the audit detail, kept short and small)
    notes = [("How the research squares with the screen", research.get("Check against your screen")), ("Screen figures: research check", screen.get("Research check")),
             ("Why the dashboard and backtest differ", screen.get("If not: why")), ("What the backtest figures show", back.get("What the backtest figures show")),
             ("Like-for-like return on equity", back.get("Note")), ("Scores and unconfirmed claims", scores.get("Rests on unverified claim?"))]
    notes = [(a, b) for a, b in notes if b]
    if notes:
        story += [PageBreak(), Paragraph("Notes on the data", h2)]
        for a, b in notes:
            story.append(Paragraph(esc(a), ParagraphStyle("nh", parent=small, fontName="Helvetica-Bold", textColor=INK)))
            for kind, ptxt in tidy(b):
                story.append(Paragraph(("• " if kind == "li" else "") + esc(ptxt), small))

    def frame(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(MUTED)
        canvas.drawString(0.55 * inch, 0.4 * inch, f"{name} ({ticker})  ·  Strict 25 research, 28-29 Nov 2026  ·  Research, not personal financial advice.")
        canvas.drawRightString(letter[0] - 0.55 * inch, 0.4 * inch, f"Page {doc.page}")
        canvas.restoreState()

    path = os.path.join(out_dir, f"{ticker} - {re.sub(r'[^A-Za-z0-9 .&-]+', '', name).strip()}.pdf")
    doc = SimpleDocTemplate(path, pagesize=letter, leftMargin=0.55 * inch, rightMargin=0.55 * inch, topMargin=0.55 * inch, bottomMargin=0.65 * inch, title=f"{name} ({ticker})", author="Trend scout research")
    doc.build(story, onFirstPage=frame, onLaterPages=frame)
    return path


if __name__ == "__main__":
    wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
    out = sys.argv[2]
    os.makedirs(out, exist_ok=True)
    for t in sys.argv[3:]:
        print(build(wb, t.upper(), out))
        time.sleep(1)
