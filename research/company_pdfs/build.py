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

def competitor_rows(wb, ticker):
    """The company and its three competitors from the Competitor figures sheet, as the workbook shows them."""
    if "Competitor figures" not in wb.sheetnames:
        return []
    ws = wb["Competitor figures"]
    head = {str(c.value).strip(): c.column for c in ws[4] if c.value}
    out = []
    for r in range(5, ws.max_row + 1):
        if ws.cell(r, 1).value != ticker or not str(ws.cell(r, 2).value or "").startswith(("Company", "Competitor")):
            continue
        g = lambda name: ws.cell(r, head[name]) if name in head else None
        def shown(name):
            c = g(name)
            return fmt(c.value, c.number_format) if c is not None and c.value not in (None, "") else "n/a"
        out.append({"name": str(g("Name").value or ""), "ticker": str(g("Ticker").value or ""), "listing": str(g("Listing").value or ""),
                    "overlap": str(g("Where they overlap").value or ""), "growth": shown("Revenue growth"), "margin": shown("Operating margin"),
                    "roe": shown("Return on equity"),
                    "pe": f"{g('Forward P/E').value:.1f}x" if isinstance(g("Forward P/E").value, (int, float)) else shown("Forward P/E")})
    return out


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
        # Some reports give the site without "www" (deckers.com) or on a less common ending (abc.xyz): take the
        # address the report calls its website.
        ctx = re.findall(r"(?:our|its) (?:corporate |investor relations )?(?:website|web site|internet address)[^.]{0,120}?\b((?:https?://)?(?:[a-z0-9-]+\.)+(?:com|xyz|net|io|ai|co|nl|it|tw|org))\b", text, re.I)
        # An investor-relations subdomain (ir.deckers.com) stands for the company's main site.
        ctx = [re.sub(r"^(?:https?://)?(?:ir|investors?|corporate)\.", "", re.sub(r"^https?://", "", h.lower())) for h in ctx if "sec.gov" not in h.lower()]
        if ctx:
            return max(set(ctx), key=ctx.count), f"{fm} filed {date}"
    return None, None


def weekly_bars(ticker, years=5, end=dt.date(2026, 11, 28)):
    start = dt.date(end.year - years, end.month, end.day)
    data = None
    # Nasdaq answers some date ranges with "Error while calling vendor" (UI from 28 Nov 2021, for one): such a reply is
    # dropped from the cache and the start moved a day later, up to three times.
    for shift in range(4):
        url = f"https://api.nasdaq.com/api/quote/{ticker}/historical?assetclass=stocks&fromdate={start + dt.timedelta(days=shift)}&todate={end}&limit=9999"
        data = json.loads(get(url, accept="application/json")).get("data")
        if data:
            break
        os.remove(os.path.join(CACHE, re.sub(r"[^A-Za-z0-9]+", "_", url)[-180:]))
        time.sleep(1)
    if not data:
        raise RuntimeError(f"Nasdaq returned no price history for {ticker}")
    rows = data["tradesTable"]["rows"]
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


# ------------------------------------------------------------------ news

# How each company is searched for when its workbook name would miss most coverage.
NEWS_NAME = {"GOOGL": "Alphabet OR Google", "TSM": "TSMC", "RACE": "Ferrari", "IBKR": "Interactive Brokers", "UI": "Ubiquiti",
             "PG": "Procter & Gamble", "MLI": "Mueller Industries", "CF": "CF Industries", "TPL": "Texas Pacific Land",
             "MANH": "Manhattan Associates", "MEDP": "Medpace", "MPWR": "Monolithic Power", "LRCX": "Lam Research",
             "AMAT": "Applied Materials", "DECK": "Deckers", "QLYS": "Qualys", "FAST": "Fastenal", "ANET": "Arista Networks",
             "IDXX": "IDEXX", "CTAS": "Cintas", "QCOM": "Qualcomm", "MSFT": "Microsoft", "NVDA": "Nvidia", "ASML": "ASML", "FTNT": "Fortinet"}
# Price pages, token listings, quote pages and auto-written daily movers: not news.
NEWS_JUNK = re.compile(r"coingecko|cryptorank|tradingkey|chartmill|marketbeat|stock forecasts?|live price|price chart|stock quote|"
                       r"tokenized|xstock|robinhood token|stock price today|closed (up|down) by|should you buy|top \d+ stocks|stocks? to buy|"
                       r"is it time to|zacks rank|dividend stocks|motley fool|buy now|or wait|\bvs\.? |versus|poised|what's in store|"
                       r"set to report|what to expect|preview|things to know|analyst estimates|estimates for|before q\d|ahead of (q\d|earnings)|"
                       r"\?$|undervalued|overvalued|valuation check|stock (rallies|falls|rises|drops) .{0,20}(today|this week)|"
                       r"here's why|here is why|reasons to|key takeaways|options (traders|activity)|unusual options|short interest|"
                       r"hedge fund|stake in|position in|what you need to know|outperforms broader market|lags broader market|"
                       r"\$1,?000 investment|could be a top performer|assessing .{0,40}valuation|stock performance compared|"
                       r"earnings call transcript|form 144|form 4 |technical readings|since last earnings report|investment narrative|"
                       r"valuation back in focus|call highlights|stock sees|shares: volume|price target|quick look at|all you need to know|"
                       r"today's ratings|declares (quarterly|regular)|confirms dates|to (announce|report|release) .{0,40}results|conference call|"
                       r"to present at|will present|to participate in|fireside chat|call summary|shares (sold|bought|acquired) by|sells? \d[\d,]* shares|buys? \d[\d,]* shares", re.I)
# Business events weigh more than a product blog post.
NEWS_EVENT = re.compile(r"earnings|results|quarter|revenue|guidance|outlook|forecast|acqui|to buy|buys|merger|deal|ceo|cfo|chief executive|"
                        r"resign|steps down|appoint|lawsuit|sued|settle|probe|investigat|sec |doj|antitrust|fine|recall|buyback|repurchase|"
                        r"dividend|split|downgrade|upgrade|plunge|soar|surge|tumble|slump|jump|shares (fall|rise|drop)|record|ban|tariff|"
                        r"export|breach|hack|zero-day|exploit|strike|layoff|cuts? jobs", re.I)
NEWS_JUNK_SRC = re.compile(r"coingecko|cryptorank|tradingkey|chartmill|marketbeat|kalkine|quantisnow|stocktitan|stock titan|"
                           r"defense world|etf daily news|ticker report|zacks|gurufocus|insidermonkey|insider monkey|simply wall st|"
                           r"finviz|stocksplit|dividend\.com|macroaxis|benzinga pro|moomoo|yespress|tokenpost|smartkarma", re.I)
NEWS_EARN = re.compile(r"earnings|\bq[1-4]\b|quarter|results|guidance|billings|beats?\b|miss(es)?\b", re.I)
# Different wordings of the same event, so "Third Quarter 2026 Results" and "Q3 Earnings Beat" group together.
NEWS_SYNONYMS = [(r"\bfirst[- ]quarter\b", "q1"), (r"\bsecond[- ]quarter\b", "q2"), (r"\bthird[- ]quarter\b", "q3"), (r"\bfourth[- ]quarter\b", "q4"),
                 (r"\bfiscal (20\d\d )?(q\d)\b", r"\2"), (r"\b(results|reports|profit|eps)\b", "earnings"),
                 (r"\b(acquires|acquisition|acquire|to buy|buys|buyout|takeover)\b", "acquire"), (r"\b(sales|revenues)\b", "revenue"),
                 (r"[’']s\b", "")]
NEWS_STOP = set("a an and the of to in on for with at by from as is are was be its it this that after over into about amid new says said "
                "how why what will can could may than more most up down vs inc corp company stock shares".split())


until_news = dt.date(2026, 11, 29)


def headlines(ticker, name, until=until_news, days=365):
    """The company's major news of the past year: Google News headlines grouped into stories, each story ranked by how
    many different outlets carried it (plus a bump for business events), the top 10 returned newest first."""
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime
    import urllib.parse as up
    term = NEWS_NAME.get(ticker) or re.sub(r",?\s+(Inc|Corp|Corporation|Co|Company|Ltd|Limited|N\.V\.|NV|S\.p\.A\.|plc|Holdings?|Group)\.?\s*$", "", name, flags=re.I).strip(" .,")
    q = f'"{term}"' if " OR " not in term else f"({term})"
    queries = [f"{q} when:1y", f"{q} stock when:1y", f"{q} (earnings OR guidance OR revenue) when:1y", f"{q} (acquisition OR acquires OR CEO OR lawsuit OR deal) when:1y"]
    since = until - dt.timedelta(days=days)
    seen, items = set(), []
    words_of_name = set(re.findall(r"[a-z0-9]+", term.lower()))
    for qq in queries:
        try:
            xml = get("https://news.google.com/rss/search?" + up.urlencode({"q": qq, "hl": "en-US", "gl": "US", "ceid": "US:en"}), accept="application/rss+xml")
        except Exception:
            continue
        for it in ET.fromstring(xml).iter("item"):
            title, src, link = (it.findtext("title") or "").strip(), (it.findtext("source") or "").strip(), it.findtext("link") or ""
            try:
                day = parsedate_to_datetime(it.findtext("pubDate")).date()
            except Exception:
                continue
            if src and title.endswith(" - " + src):
                title = title[: -len(src) - 3].strip()
            key = (title.lower(), src.lower())
            if key in seen or not (since <= day <= until) or NEWS_JUNK.search(title) or NEWS_JUNK_SRC.search(src):
                continue
            if not any(w in title.lower() for w in words_of_name if len(w) > 2) and ticker.lower() not in title.lower():
                continue  # about something else that merely mentions the company
            seen.add(key)
            norm = title.lower()
            for pat, rep in NEWS_SYNONYMS:
                norm = re.sub(pat, rep, norm)
            toks = {w for w in re.findall(r"[a-z0-9][a-z0-9\-]+", norm) if w not in NEWS_STOP and w not in words_of_name}
            items.append({"day": day, "title": title, "source": src, "link": link, "toks": toks})
    # Group into stories: a headline joins a story when it is within 7 days of the story's first headline and shares
    # enough distinctive words with one of its headlines (no chaining: a story cannot drift across months).
    # Words are weighted by how rare they are across all the company's headlines, so "FortiBleed" or "Virtue" tie
    # stories together and "flaws" or "earnings" alone do not.
    import math
    df = {}
    for it in items:
        for w in it["toks"]:
            df[w] = df.get(w, 0) + 1
    idf = {w: math.log(max(2, len(items)) / c) for w, c in df.items()}

    def same(a, b):
        shared = a & b
        return sum(idf[w] for w in shared) >= 4.2 or (len(shared) >= 3 and len(shared) / max(1, min(len(a), len(b))) >= 0.34)
    stories = []
    for it in sorted(items, key=lambda x: x["day"]):
        best = next((s for s in stories if 0 <= (it["day"] - s["start"]).days <= 7 and any(same(it["toks"], j["toks"]) for j in s["items"])), None)
        if best:
            best["items"].append(it)
        else:
            stories.append({"items": [it], "start": it["day"]})
    # One story per earnings report: coverage of the same quarter within 2 days is merged however it is worded.
    merged = []
    for s in stories:
        earn = any(NEWS_EARN.search(i["title"]) for i in s["items"])
        host = next((m for m in merged if earn and m["earn"] and 0 <= (s["start"] - m["start"]).days <= 2), None)
        if host:
            host["items"] += s["items"]
        else:
            merged.append({**s, "earn": earn})
    stories = merged
    for s in stories:
        outlets = {i["source"].lower() for i in s["items"]}
        s["outlets"] = len(outlets)
        s["score"] = len(outlets) + (3 if any(NEWS_EVENT.search(i["title"]) for i in s["items"]) else 0)
        # The headline shown: the earliest from the most-covered phrasing, preferring well-known outlets.
        big = re.compile(r"reuters|bloomberg|wall street journal|wsj|financial times|cnbc|barron|associated press|ap news|business wire|globenewswire|pr newswire|techcrunch|the register|bleepingcomputer|yahoo finance|investor's business daily|forbes|nikkei", re.I)
        about = lambda i: any(w in i["title"].lower()[:35] for w in words_of_name if len(w) > 2) or ticker.lower() in i["title"].lower()[:35]
        s["lead"] = sorted(s["items"], key=lambda i: (not about(i), not big.search(i["source"]), i["day"]))[0]
        s["first"] = min(i["day"] for i in s["items"])
    top = sorted(stories, key=lambda s: (-s["score"], -s["first"].toordinal()))[:10]
    return sorted(top, key=lambda s: s["first"], reverse=True)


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
    # A long note in brackets is for the workbook ("Alphabet Inc. (Class A GOOGL / Class C GOOG counted once)"); a short tag stays ("(TSMC)").
    name = re.sub(r"\s*\([^)]*\s[^)]*\)\s*$", "", str(alloc.get("Company", ticker))).strip()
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
    glance = [("Weight in use (amount)", f"{alloc.get('Weight in use', '')}" + (f" · {alloc['Amount ($)']}" if alloc.get("Amount ($)") else "")), ("Role", alloc.get("Role (judgment)", "")), ("Overall score (1-5)", alloc.get("Composite score", "")), ("Red-flag level", alloc.get("Red-flag level", "")),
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
              Paragraph(f"Five years of weekly bars from {os.environ.get('PRICE_SOURCE', 'Nasdaq')}'s daily prices, adjusted for splits ({len(bars)} weeks to {last:%d %b %Y}). Green: the week closed higher; red: lower.", small)]

    # ---- Latest major news
    news = headlines(ticker, name)
    story += [PageBreak(), Paragraph("Latest major news", h2)]
    if news:
        rows = [[Paragraph("Date", cellb), Paragraph("Headline", cellb), Paragraph("Covered by", cellb)]]
        for s in news:
            ld = s["lead"]
            rows.append([Paragraph(f"{s['first']:%d %b %Y}", cell),
                         Paragraph(f'<link href="{esc(ld["link"])}" color="#1f2933">{esc(ld["title"])}</link><br/><font color="#616e7c" size="7.4">{esc(ld["source"])}</font>', cell),
                         Paragraph(f"{s['outlets']} outlet{'s' if s['outlets'] != 1 else ''}", cell)])
        story.append(table(rows, [0.85 * inch, 5.65 * inch, 0.9 * inch]))
        story.append(Paragraph(f"The ten biggest stories of the 12 months to {until_news:%d %b %Y} from Google News, ranked by how many outlets carried each story "
                               "(earnings, deals, management, legal and security events count extra), newest first. Click a headline to open it.", small))
    else:
        story.append(Paragraph("No news headlines could be fetched for this company.", body))

    # ---- 1. The business
    story.append(Paragraph("1. The business", h2))
    # The "Two sentences: '...'" ending is page 1's summary, so it is not repeated here.
    field("How it makes money", re.sub(r"\s*Two sentences:.*$", "", str(research.get("1. How it makes money (plain terms)") or ""), flags=re.S))
    field("Revenue mix", research.get("Revenue mix"))
    field("Who the customers are", research.get("Customer concentration"))

    # ---- 2. Why it wins
    story.append(Paragraph("2. Why it earns high returns", h2))
    if moat.get("Moat (what protects it)"):
        story.append(Paragraph(f"<b>In short:</b> {esc(moat['Moat (what protects it)'])}. <b>How lasting:</b> {esc(moat.get('How lasting', ''))}.", body))
    field("The moat in detail", research.get("2. Why it earns high returns (moat)"))
    field("Will it last 10 years?", research.get("Will it last 10 years?"))

    # ---- 3. Competitors (Competitors and Competitor figures sheets, v10 onwards)
    comp = get_("Competitors")
    rivals = competitor_rows(wb, ticker)
    if comp and rivals:
        story.append(Paragraph("3. Competitors", h2))
        if comp.get("Who's winning (short)"):
            story.append(Paragraph(f"<b>Who is winning:</b> {esc(comp["Who's winning (short)"])}.", lead))
        rows = [[Paragraph(x, cellb) for x in ("Company", "Where it competes", "Revenue growth", "Operating margin", "Return on equity", "Forward P/E")]]
        for i, rv in enumerate(rivals):
            who = f"<b>{esc(rv['name'])}</b>" + (f" ({esc(rv['ticker'])})" if rv["ticker"] else "") + f"<br/><font size='7.2' color='#616e7c'>{esc(rv['listing'])}</font>"
            where = "The company itself" if i == 0 else esc(rv["overlap"])
            rows.append([Paragraph(who, cell), Paragraph(where, cell)] + [Paragraph(esc(rv[k]), cell) for k in ("growth", "margin", "roe", "pe")])
        t = table(rows, [1.55 * inch, 2.75 * inch, 0.8 * inch, 0.8 * inch, 0.8 * inch, 0.7 * inch])
        t.setStyle(TableStyle([("BACKGROUND", (0, 1), (-1, 1), colors.HexColor("#f7f9fb"))]))
        story += [t, Paragraph("Whole-company figures: trailing year for US listings (Morningstar via QuantConnect, 17 Nov 2026); rivals without a US "
                               "listing on their own latest fiscal year. n/a: the rival publishes no figures, or they are for a different period.", small)]
        ev = re.split(r"\s*Growth and margin gap \(figures at right", str(comp.get("The evidence") or ""))[0]
        ev = re.sub(r"\s*Second source \(v11\),\s*([^:]*):", lambda m: "\nA second source " + m.group(1) + ":", ev)
        ev = re.sub(r"\s*Second source \(v11\):\s*none found\.", "\nNo second source was found.", ev)
        field("The evidence", ev)
        segs = str(comp.get("Overlapping segments of the rivals (latest fiscal year)") or "")
        if segs:
            story.append(Paragraph("Where only part of a rival competes", h3))
            names = {str(i): rv["name"] for i, rv in enumerate(rivals)}
            for line in segs.split("\n"):
                m = re.match(r"(\d)\.\s*(.*)", line)
                lead_in = f"<b>{esc(names.get(m.group(1), ''))}:</b> " if m else ""
                story.append(Paragraph(lead_in + esc(m.group(2) if m else line), bullet, bulletText="•"))
        field("Does its own annual report name them?", comp.get("Checked against its own annual report"))

    # ---- 4. What could go wrong
    story.append(Paragraph("4. What could go wrong", h2))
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
    story.append(Paragraph("5. Management", h2))
    field("What management does with the cash", research.get("4. What management does with the cash"))
    field("Is management straight with shareholders?", research.get("5. Is management straight with shareholders?"))
    field("What they said against what happened", research.get("Examples: what they said vs what happened"))
    field("About the CEO", alloc.get("CEO background and source"))

    # ---- 5. Ownership and pay
    story.append(Paragraph("6. Ownership and pay", h2))
    field("How much insiders own", research.get("6. Insider ownership"))
    field("Insider buying and selling", research.get("Insider buying/selling"))
    field("CEO pay", research.get("CEO pay"))
    field("What pay is tied to", research.get("What pay is tied to"))
    field("Shareholders' vote on pay", research.get("Say-on-pay vote"))

    # ---- 6. Valuation
    story.append(Paragraph("7. Valuation", h2))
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
    story.append(Paragraph("8. Scores (1 to 5, 5 is best)", h2))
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

    # ---- 9. The quality screen
    story.append(Paragraph("9. The quality screen", h2))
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

    # ---- 10. Verdict
    story.append(Paragraph("10. Verdict", h2))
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
        canvas.drawString(0.55 * inch, 0.4 * inch, f"{name} ({ticker})  ·  Strict 25 research, 28-30 Nov 2026 (workbook v12)  ·  Research, not personal financial advice.")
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
