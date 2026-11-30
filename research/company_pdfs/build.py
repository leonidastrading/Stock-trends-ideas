#!/usr/bin/env python3
"""
One PDF per company from the Strict 25 workbook: every tab's information on that company, its logo, its website (from
its own 10-K or 20-F), and a five-year weekly price chart (OHLC bars with volume, from Nasdaq's daily history).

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


# ------------------------------------------------------------------ PDF

def build(wb, ticker, out_dir):
    ss = getSampleStyleSheet()
    body = ParagraphStyle("b", parent=ss["BodyText"], fontName="Helvetica", fontSize=8.2, leading=10.4, textColor=INK, alignment=TA_LEFT)
    label = ParagraphStyle("l", parent=body, fontName="Helvetica-Bold", textColor=MUTED)
    small = ParagraphStyle("s", parent=body, fontSize=6.8, leading=8.6)
    h1 = ParagraphStyle("h1", parent=body, fontName="Helvetica-Bold", fontSize=17, leading=20)
    h2 = ParagraphStyle("h2", parent=body, fontName="Helvetica-Bold", fontSize=10.5, leading=13, textColor=ACCENT, spaceBefore=8, spaceAfter=3, keepWithNext=1)
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\n", "<br/>")

    secs = sections_for(wb, ticker)
    alloc = dict(secs.get("Allocation", []))
    name = alloc.get("Company", ticker)
    site, site_src = website(ticker)
    bars, first, last = weekly_bars(ticker)
    logo = get(f"https://financialmodelingprep.com/image-stock/{ticker}.png", binary=True)

    story = []
    # Header: logo, name, ticker, website.
    head = Table([[Image(io.BytesIO(logo), width=0.85 * inch, height=0.85 * inch, kind="proportional"),
                   [Paragraph(esc(name), h1), Spacer(1, 3),
                    Paragraph(f"<b>{ticker}</b> · {esc(alloc.get('Theme', ''))} · Role: {esc(alloc.get('Role (judgment)', ''))}", body),
                    Paragraph(f'Website: <link href="https://{site}" color="#1f4e8c">{site}</link> <font color="#616e7c">(from its {site_src})</font>' if site else "Website: not found in its annual report", body)]]],
                 colWidths=[1.0 * inch, 6.4 * inch])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    story += [head, Spacer(1, 6)]

    # Key figures strip.
    keys = [("Weight in use", alloc.get("Weight in use")), ("Equal weight", alloc.get("Equal weight (tested)")), ("Judgment weight", alloc.get("Judgment weight (untested)")),
            ("Composite score", alloc.get("Composite score")), ("Valuation score", alloc.get("Valuation score")), ("Red-flag level", alloc.get("Red-flag level")),
            ("Backtest rank", alloc.get("Backtest rank (QuantConnect)")), ("CEO", f"{alloc.get('CEO', '')} ({alloc.get('Founder or hire', '')}, {alloc.get('CEO age (28 Nov 2026)', '')})")]
    strip = Table([[Paragraph(esc(k), label) for k, _ in keys[:4]], [Paragraph(esc(v or ""), body) for _, v in keys[:4]],
                   [Paragraph(esc(k), label) for k, _ in keys[4:]], [Paragraph(esc(v or ""), body) for _, v in keys[4:]]], colWidths=[1.85 * inch] * 4)
    strip.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, RULE), ("INNERGRID", (0, 0), (-1, -1), 0.25, RULE), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f4f6f8")),
                               ("BACKGROUND", (0, 2), (-1, 2), colors.HexColor("#f4f6f8")), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story += [strip, Spacer(1, 8)]
    story += [Image(chart_png(ticker, bars, first, last), width=7.4 * inch, height=3.9 * inch), Paragraph(f"Weekly open, high, low and close from Nasdaq's daily history ({len(bars)} weeks; last daily bar {last:%d %b %Y}). Green: week closed up; red: down.", small)]

    # Every tab's information on the company.
    order = ["Allocation", "Scores", "Research", "Moat & red flags", "Screen figures"]
    keys_sorted = [k for k in order if k in secs] + [k for k in secs if k not in order]
    for title in keys_sorted:
        pairs = [(h, v) for h, v in secs[title] if h not in ("Company",)]
        if not pairs:
            continue
        t = Table([[Paragraph(esc(h), label), Paragraph(esc(v), body)] for h, v in pairs], colWidths=[1.9 * inch, 5.5 * inch])
        t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.25, RULE), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
        story += [Paragraph(esc(title), h2), t]

    src = sources_for(wb, ticker)
    if src:
        story += [PageBreak(), Paragraph(f"Sources and re-checks ({len(src)})", h2)]
        t = Table([[Paragraph(x, label) for x in ("Type", "Kind", "Source or claim", "Re-check finding", "Re-check source")]] + [[Paragraph(esc(c), small) for c in r] for r in src],
                  colWidths=[0.8 * inch, 0.65 * inch, 2.35 * inch, 2.1 * inch, 1.5 * inch], repeatRows=1)
        t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.25, RULE), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f4f6f8"))]))
        story.append(t)
    ch = changes_for(wb, ticker)
    if ch:
        story += [Spacer(1, 8), Paragraph(f"Workbook changes that touched {ticker} ({len(ch)})", h2)]
        t = Table([[Paragraph(x, label) for x in ("Version", "Sheet", "Cell or section", "Change", "Why")]] + [[Paragraph(esc(c), small) for c in r] for r in ch],
                  colWidths=[0.5 * inch, 0.85 * inch, 1.45 * inch, 2.5 * inch, 2.1 * inch], repeatRows=1)
        t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.25, RULE), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f4f6f8"))]))
        story.append(t)
    story += [Spacer(1, 8), Paragraph("How the weights follow the great investors (the workbook's Principles tab)", h2)]
    t = Table([[Paragraph(esc(c), small) for c in r] for r in principles(wb)], colWidths=[1.2 * inch, 2.9 * inch, 3.3 * inch])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.25, RULE)]))
    story.append(t)

    def frame(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 6.8)
        canvas.setFillColor(MUTED)
        canvas.drawString(0.55 * inch, 0.4 * inch, f"{name} ({ticker}) · Strict 25 research workbook v8 (28-29 Nov 2026) · Research, not personal financial advice.")
        canvas.drawRightString(letter[0] - 0.55 * inch, 0.4 * inch, f"Page {doc.page}")
        canvas.restoreState()

    path = os.path.join(out_dir, f"{ticker} - {re.sub(r'[^A-Za-z0-9 .&-]+', '', name).strip()}.pdf")
    doc = SimpleDocTemplate(path, pagesize=letter, leftMargin=0.55 * inch, rightMargin=0.55 * inch, topMargin=0.5 * inch, bottomMargin=0.6 * inch, title=f"{name} ({ticker})", author="Trend scout research")
    doc.build(story, onFirstPage=frame, onLaterPages=frame)
    return path


if __name__ == "__main__":
    wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
    out = sys.argv[2]
    os.makedirs(out, exist_ok=True)
    for t in sys.argv[3:]:
        print(build(wb, t.upper(), out))
        time.sleep(1)
