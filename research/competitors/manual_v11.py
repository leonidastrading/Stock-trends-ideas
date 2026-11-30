"""Hand-merged share evidence for the nine companies whose v10 cell said 'no figure found' (v11 review fix 5)."""

VERDICT = {
    "IDXX": "IDEXX leads; estimates of its share run from over 30% to almost half",
    "MANH": "Rated a leader; no research-firm share figure",
    "CF": "Largest, with about 40% of North American ammonia capacity",
    "CTAS": "Large enough that FTC staff reportedly want to block the merger",
    "DECK": "HOKA tied first in US running shoes; growing slower than On in the latest quarter",
    "FAST": "First among fastener distributors; no share figure in a fragmented market",
    "MLI": "No reliable share figure; all three rivals are private",
    "MPWR": "No overall share figure; one analyst's estimate for one Nvidia product",
    "QLYS": "Third: Tenable 33.5%, Rapid7 21.5%, Qualys 19.4%",
}

EVIDENCE = {
    "IDXX": (
        "Share: IDEXX is first in every source found, but the sources do not agree on a number. Kalorama Information put it at "
        "'almost half' of global veterinary diagnostics in 2023 (Science and Medicine Group page, Feb 2024, the oldest source here). "
        "Global Market Insights, a market-report seller, says over 30% of the wider animal-diagnostics market in 2025, with IDEXX, "
        "Zoetis, Thermo Fisher, Mars and bioMerieux together at 70% (Sep 2026). MarketsandMarkets (Nov 2025) ranks IDEXX first in "
        "veterinary reference laboratories, Mars second and Zoetis third, with no percentage. Read together: IDEXX leads, with between "
        "about a third and about half depending on the market measured and the year; the newer figure is the lower one."),
    "MANH": (
        "Share: no figure from a research firm. Gartner's 2026 Magic Quadrant for warehouse management systems (29 Apr 2026) names "
        "Manhattan a Leader for the 18th time in a row, and its companion report gives Manhattan the highest score of 21 vendors for "
        "the three most complex levels of warehouse (Manhattan's release, 6 May 2026); SAP, Oracle and Blue Yonder each announced a "
        "Leader placement in the same report, so the placement alone does not separate the four. Manhattan's FY2025 10-K calls it 'a "
        "market leader' as defined by ARC Advisory Group and Gartner. The only number found is management's own: the CEO said at a "
        "2024 Baird conference that Manhattan has about 20% of the WMS market (reported second-hand by a Substack, 25 Feb 2025). No "
        "second research source was found; ARC's pages could not be read."),
    "CF": (
        "Share, by capacity (not sales): CF has 39% of US ammonia production capacity and Nutrien 16%, with the top four producers at "
        "about 70% (University of Illinois farmdoc daily, 26 May 2026, citing USGS data for 2023). CF's own FY2025 10-K gives about 40% "
        "of North American ammonia capacity, 41% of granular urea, 44% of UAN and 19% of ammonium nitrate. No figure for Koch was "
        "readable, and Yara has little US capacity. CF also calls itself the world's largest ammonia producer, with about 10.5 million "
        "tons of gross capacity a year (company website, read 30 Nov 2026)."),
    "CTAS": (
        "Share: no reliable figure. MarketBeat (11 Mar 2026, possibly a republished 2025 piece) gives Cintas 27% to 43% of uniform "
        "rental and UniFirst 12% to 14%, with no source or method, so it is not relied on. The clearest evidence is the regulator's: "
        "Semafor reported that FTC staff raised concerns about the combined share and intend to challenge the $5.5B deal, while the FTC "
        "said it had not voted; UniFirst fell 12% and Cintas 6% on the report (Competition Policy International at PYMNTS, 27 Oct 2026). "
        "From the filings: {ctas_unf}"),
    "DECK": (
        "Share: Circana data shown at The Running Event (SGB Media, 3 Dec 2025) put HOKA and Brooks level at about 23% each of US adult "
        "running footwear in the 12 months to September 2025 (all channels except brands' own direct sales), and Deckers cited Circana "
        "for a 2-point HOKA gain in US road running over the same period. No share for On, Nike or Birkenstock was found. Growth, from "
        "the companies' filings: HOKA sales rose 15.9% to $2.59B in Deckers' year to March 2026, then about 7% in July to September 2026 "
        "($677.2M against $634.1M). On's sales rose 13.5% as reported in April to June 2026 (21.6% in constant currency) and 17.2% in "
        "July to September 2026 (17.8% in constant currency). In the same quarter, July to September 2026, On grew 17.2% and HOKA about "
        "7%, so HOKA is now growing more slowly than On, and below the 10% market growth Circana gave for 2025 (cited by Brooks). "
        "Privately held Brooks grew 14% in the first half of 2026 and, by its own report, led US running-specialty stores six months "
        "running (Marathon Handbook, 12 Aug 2026)."),
    "FAST": (
        "Share: no percentage found. Fastenal's 10-K for 2025 puts the North American industrial-supplies market at over $140B and says "
        "'no company has a significant portion of this market'. Modern Distribution Management's 2026 Top Distributors lists (2025 "
        "revenue) rank Fastenal first in fasteners, second in safety, fourth in industrial supplies and fifth in industrial MRO; this is "
        "read from a blog quoting MDM (Anglera, 18 May 2026), because MDM's own pages could not be opened. Fastenal's sales grew 12.4% in "
        "the first quarter of 2026 to $2.2B, which the company put down mainly to share gains (MDM, April 2026); that is the company's "
        "own account."),
    "MLI": (
        "Share: no reliable figure. The only number found comes from Global Market Insights, a market-report seller: about 4% of global "
        "copper-tube revenue in 2025, against Zhejiang Hailiang 13% and Golden Dragon 7% (report page, Oct 2026). It is a global figure "
        "dominated by Asian air-conditioning tube makers, it names Cerro and Cambridge-Lee without shares, and nothing corroborates it, "
        "so it says little about Mueller's US position. All three competitors are private or unlisted, so there is no public evidence on "
        "who is gaining."),
    "MPWR": (
        "Share: no overall figure; the research firms' figures for power-management chips are behind paywalls. The only number found is "
        "one sell-side estimate for one product: KeyBanc (analyst John Vinh, note of 30 Sep 2025) put MPS at about 50% of the power "
        "supply for Nvidia's Blackwell Ultra B300 HGX platform, with Alpha and Omega Semiconductor held back by supply (reported by "
        "Insider Monkey on Finviz, 9 Oct 2025). That says nothing about MPS's share of power chips overall. The main evidence remains "
        "the gap in growth and margin shown in the figures."),
    "QLYS": (
        "Share: Frost & Sullivan's Vulnerability Management Market, Global, 2024-2029 (report page, 16 Oct 2025) puts Qualys third in "
        "2024 with 19.4% of revenue, behind Tenable at 33.5% and Rapid7 at 21.5%. IDC ranks Tenable first in device vulnerability and "
        "exposure management for the eighth year running, with 24.6% and nearly $260M more revenue than its nearest competitor, which "
        "the release does not name (Tenable release of 10 Sep 2026, citing IDC, Aug 2026). The two firms measure different markets, "
        "which is why Tenable's share differs (33.5% against 24.6%); both put Tenable first. The companies' FY2025 10-Ks agree on size: "
        "Tenable $999.4M of revenue against Qualys $669.1M."),
}

SOURCES_COL = {
    "IDXX": "Kalorama Information, via Science and Medicine Group (Feb 2024)\nGlobal Market Insights, animal diagnostics market (Sep 2026; report seller)\nMarketsandMarkets, veterinary reference laboratory market (Nov 2025)",
    "MANH": "Manhattan Associates release on the Gartner Magic Quadrant, via Business Wire (6 May 2026)\nSAP, Oracle and Blue Yonder releases on the same report (May 2026)\nManhattan Associates 10-K for 2025 (4 Feb 2026)\nTech Fund (Substack), quoting the CEO (25 Feb 2025)",
    "CF": "farmdoc daily, University of Illinois, citing USGS (26 May 2026)\nCF Industries 10-K for 2025 (25 Feb 2026)\nCF Industries website (read 30 Nov 2026)",
    "CTAS": "Competition Policy International at PYMNTS, citing Semafor (27 Oct 2026)\nMarketBeat via Yahoo Finance (11 Mar 2026; not relied on)\nCintas 10-K (29 Jul 2026) and 8-K (6 Oct 2026)",
    "DECK": "Circana, via SGB Media (3 Dec 2025)\nDeckers 10-K (22 May 2026) and 10-Q (29 Oct 2026)\nOn Holding Q2 and Q3 2026 releases on EDGAR (11 Aug and 10 Nov 2026)\nMarathon Handbook (12 Aug 2026)",
    "FAST": "Fastenal 10-K for 2025 (5 Feb 2026)\nMDM 2026 Top Distributors, via the Anglera blog (18 May 2026)\nModern Distribution Management on Fastenal Q1 2026 (Apr 2026)",
    "MLI": "Global Market Insights, copper tube market (Oct 2026; report seller, weak)",
    "MPWR": "KeyBanc note of 30 Sep 2025, via Insider Monkey on Finviz (9 Oct 2025; one analyst, one product)",
    "QLYS": "Frost & Sullivan, vulnerability management 2024-2029 (16 Oct 2025)\nTenable release citing IDC (10 Sep 2026)\nTenable and Qualys 10-Ks for 2025 (Feb 2026)",
}

# Source-quality labels for the Sources sheet (column C), by publisher text.
WEAK = [
    ("global market insights", "Weak: market-report seller"),
    ("gminsights", "Weak: market-report seller"),
    ("insider monkey", "Weak: one analyst's estimate, via an aggregator"),
    ("marketbeat", "Weak: unsourced estimate"),
    ("substack", "Weak: management's claim, reported second-hand"),
    ("anglera", "Secondary: blog quoting MDM"),
]
