#!/usr/bin/env python3
"""
EDGAR helper for the one-off Strict 25 claim check. Reads only SEC hosts (data.sec.gov, www.sec.gov, efts.sec.gov),
at most about 6 requests a second (the SEC's limit is 10), with every response cached on disk.

The SEC requires a declared User-Agent ("Name email") for the filing archive. In the Stock-trends-ideas cloud
environment the network proxy adds it to every request to *.sec.gov (a network secret); elsewhere set the
SEC_USER_AGENT environment variable. Never put a contact address on a command line.

  sec.py cik TICKER                         CIK of a ticker
  sec.py filings TICKER [FORM] [SINCE]      filings (form, date, accession, primary document URL), newest first
  sec.py docs TICKER ACCESSION              every document in one filing (name, type, description, URL)
  sec.py text URL [START] [LEN]             a document as plain text (characters START..START+LEN)
  sec.py grep URL REGEX [CONTEXT]           matches in a document with CONTEXT characters around each (default 300)
  sec.py facts TICKER CONCEPT [TAXONOMY] [all]  XBRL values of one concept (annual forms; "all" adds 10-Q/6-K)
  sec.py search "QUERY" [FORMS] [CIK] [FROM] [TO]   EDGAR full-text search (FORMS like 8-K,DEF 14A)
"""
import hashlib, json, os, re, signal, sys, time, urllib.parse, urllib.request, gzip, io, warnings
warnings.filterwarnings("ignore")
signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # piping into head is fine

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")
os.makedirs(CACHE, exist_ok=True)
STAMP = os.path.join(CACHE, ".last")
UA = os.environ.get("SEC_USER_AGENT", "").strip() or "Trend scout research tool"


def _wait():
    # One request at a time across processes, about 6 a second.
    try:
        last = float(open(STAMP).read() or 0)
    except Exception:
        last = 0
    gap = time.time() - last
    if gap < 0.17:
        time.sleep(0.17 - gap)
    open(STAMP, "w").write(str(time.time()))


def fetch(url, binary=False):
    key = hashlib.sha1(url.encode()).hexdigest()
    path = os.path.join(CACHE, key)
    if os.path.exists(path):
        data = open(path, "rb").read()
    else:
        for attempt in range(4):
            _wait()
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip, deflate"})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        data = gzip.decompress(data)
                break
            except urllib.error.HTTPError as e:
                body = e.read()[:400].decode("utf8", "ignore")
                if e.code == 403 and "Undeclared Automated Tool" in body:
                    sys.exit(f"403 from the SEC (undeclared automated tool): the declared User-Agent did not reach the SEC. URL: {url}")
                if e.code in (429, 503) and attempt < 3:
                    time.sleep(2 + attempt * 3)
                    continue
                sys.exit(f"HTTP {e.code} for {url}: {body[:200]}")
            except Exception as e:
                if attempt < 3:
                    time.sleep(2)
                    continue
                sys.exit(f"failed {url}: {e}")
        open(path, "wb").write(data)
    return data if binary else data.decode("utf8", "ignore")


def cik(ticker):
    known = json.load(open(os.path.join(HERE, "ciks.json"))) if os.path.exists(os.path.join(HERE, "ciks.json")) else {}
    if ticker.upper() in known:
        return known[ticker.upper()]
    t = json.loads(fetch("https://www.sec.gov/files/company_tickers.json"))
    want = ticker.upper().replace(".", "-")
    for v in t.values():
        if v["ticker"].upper() == want:
            return str(v["cik_str"]).zfill(10)
    sys.exit(f"no CIK for {ticker}")


def filings(ticker, form=None, since=None):
    c = cik(ticker)
    sub = json.loads(fetch(f"https://data.sec.gov/submissions/CIK{c}.json"))
    blocks = [sub["filings"]["recent"]]
    for f in sub["filings"].get("files", []):
        blocks.append(json.loads(fetch("https://data.sec.gov/submissions/" + f["name"])))
    out = []
    for b in blocks:
        for i in range(len(b["accessionNumber"])):
            fm, d = b["form"][i], b["filingDate"][i]
            if form and not re.fullmatch(form, fm, re.I):
                continue
            if since and d < since:
                continue
            acc = b["accessionNumber"][i]
            doc = b["primaryDocument"][i]
            url = f"https://www.sec.gov/Archives/edgar/data/{int(c)}/{acc.replace('-', '')}/{doc}"
            out.append((d, fm, acc, b.get("reportDate", [""] * len(b["form"]))[i], b.get("items", [""] * len(b["form"]))[i], url))
    return sorted(out, reverse=True)


def docs(ticker, acc):
    c = int(cik(ticker))
    j = json.loads(fetch(f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/index.json"))
    return [(x["name"], x.get("type", ""), x.get("size", ""), f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{x['name']}") for x in j["directory"]["item"]]


def text(url):
    key = os.path.join(CACHE, hashlib.sha1(("text:" + url).encode()).hexdigest())
    if os.path.exists(key):
        return open(key, encoding="utf8").read()
    raw = fetch(url)
    if re.search(r"<(html|body|div|table|p)\b", raw[:5000], re.I):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(raw, "lxml")
        for s in soup(["script", "style"]):
            s.decompose()
        # Table cells separated by " | " and rows by newlines, so pay and ownership tables stay readable.
        for tr in soup.find_all("tr"):
            cells = [re.sub(r"\s+", " ", td.get_text(" ", strip=True)) for td in tr.find_all(["td", "th"])]
            cells = [x.replace("\u200b", "").strip() for x in cells]
            cells = [x for x in cells if x and x not in ("$", ")", "%")]
            tr.replace_with(soup.new_string("\n" + " | ".join(cells) + "\n"))
        t = soup.get_text("\n").replace("\u200b", "")
    else:
        t = raw
    t = re.sub(r"[ \t\xa0]+", " ", t)
    t = re.sub(r"\n\s*\n+", "\n", t)
    open(key, "w", encoding="utf8").write(t)
    return t


def facts(ticker, concept, taxonomy="us-gaap", all_forms=False):
    c = cik(ticker)
    j = json.loads(fetch(f"https://data.sec.gov/api/xbrl/companyconcept/CIK{c}/{taxonomy}/{concept}.json"))
    rows = []
    for unit, vals in j.get("units", {}).items():
        for v in vals:
            if not all_forms and not re.match(r"(10-K|20-F|40-F)", v["form"]):
                continue
            rows.append((v["end"], v.get("start", ""), unit, v["val"], v["form"], v.get("fy"), v.get("fp"), v["filed"], v["accn"]))
    return sorted(set(rows), reverse=True)


def search(q, forms=None, ciks=None, start=None, end=None):
    # A form list holding a form and its amendment ("6-K,6-K/A") returns nothing at EDGAR: search each form on its own and merge.
    fl = [f.strip() for f in str(forms).split(",") if f.strip()] if forms else []
    if len(fl) > 1 and any(f.endswith("/A") and f[:-2] in fl for f in fl):
        seen, out = set(), []
        for f in fl:
            for r in search(q, f, ciks, start, end):
                if r[3] not in seen:
                    seen.add(r[3]); out.append(r)
        return sorted(out, reverse=True)
    p = {"q": q}
    if forms:
        p["forms"] = forms
    if ciks:
        # EDGAR full-text search matches only the 10-digit, zero-padded CIK (a short one silently returns nothing).
        p["ciks"] = ",".join(c.strip().zfill(10) for c in str(ciks).split(",") if c.strip())
    if start:
        p["dateRange"] = "custom"; p["startdt"] = start; p["enddt"] = end or time.strftime("%Y-%m-%d")
    j = json.loads(fetch("https://efts.sec.gov/LATEST/search-index?" + urllib.parse.urlencode(p)))
    out = []
    for h in j.get("hits", {}).get("hits", [])[:40]:
        s = h["_source"]
        acc, doc = h["_id"].split(":")
        c = s["ciks"][0].lstrip("0")
        out.append((s.get("file_date"), s.get("form"), s.get("display_names", [""])[0], acc, f"https://www.sec.gov/Archives/edgar/data/{c}/{acc.replace('-', '')}/{doc}"))
    return out


def main(a):
    if not a:
        print(__doc__); return
    cmd = a[0]
    if cmd == "cik":
        print(cik(a[1]))
    elif cmd == "filings":
        # All matching filings (the list was cut at 60, which hid older Form 4s and 6-Ks).
        for r in filings(a[1], a[2] if len(a) > 2 and a[2] != "-" else None, a[3] if len(a) > 3 else None):
            print(" | ".join(str(x) for x in r))
    elif cmd == "docs":
        for r in docs(a[1], a[2]):
            print(" | ".join(str(x) for x in r))
    elif cmd == "text":
        t = text(a[1]); s = int(a[2]) if len(a) > 2 else 0; n = int(a[3]) if len(a) > 3 else 6000
        print(f"[{len(t)} characters]\n" + t[s:s + n])
    elif cmd == "grep":
        t = text(a[1]); ctx = int(a[3]) if len(a) > 3 else 300
        hits = list(re.finditer(a[2], t, re.I))
        print(f"[{len(hits)} matches in {len(t)} characters]")
        for m in hits[:15]:
            print(f"--- at {m.start()}\n" + t[max(0, m.start() - ctx):m.end() + ctx])
    elif cmd == "facts":
        for r in facts(a[1], a[2], a[3] if len(a) > 3 and a[3] != "-" else "us-gaap", len(a) > 4 and a[4] == "all")[:40]:
            print(" | ".join(str(x) for x in r))
    elif cmd == "search":
        for r in search(a[1], a[2] if len(a) > 2 and a[2] != "-" else None, a[3] if len(a) > 3 and a[3] != "-" else None, a[4] if len(a) > 4 else None, a[5] if len(a) > 5 else None):
            print(" | ".join(str(x) for x in r))
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
