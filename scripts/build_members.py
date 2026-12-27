"""Builds data-src/members.json: which companies are in which stock index.

Run it when index membership should be refreshed (a few times a year is plenty):

    pip install pandas lxml
    python scripts/build_members.py

Sources: Wikipedia's index articles for the focused indexes, the
`datasets/nasdaq-listings` mirror of Nasdaq's own symbol directory for the
Nasdaq Composite, and the `jacobyglobal/TickerUniverse` list for the
Russell 2000 (FTSE Russell and the funds that track the index do not offer a
list that a script can read). Tickers are converted to the form Yahoo
Finance uses. Company names and price history come later, from
scripts/fetch-prices.mjs, which also finds the Shanghai listings.

If a source cannot be read, or returns a list that has shrunk by more than a
quarter, the previous list for that index is kept.
"""
import csv
import io
import json
import re
import time
import urllib.parse
import urllib.request
import warnings
from pathlib import Path

import pandas as pd

warnings.filterwarnings("ignore")
UA = {"User-Agent": "portfolio-calculator-data/1.0"}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def wiki(title):
    time.sleep(2)  # be polite: Wikipedia turns away rapid requests
    return get("https://en.wikipedia.org/wiki/" + urllib.parse.quote(title, safe="/_-()"))


def table(html, ticker_col, min_rows):
    """First table that has the ticker column and enough rows."""
    for t in pd.read_html(io.StringIO(html)):
        cols = [str(c) for c in t.columns]
        if ticker_col in cols and len(t) >= min_rows:
            return t
    raise SystemExit(f"No table with a '{ticker_col}' column and {min_rows}+ rows")


def london(ticker):
    return ticker.strip().rstrip(".").replace(".", "-") + ".L"


out = Path(__file__).resolve().parent.parent / "data-src" / "members.json"
previous = json.loads(out.read_text()) if out.exists() else {}
members = dict(previous)  # lists this script does not build (Shanghai) are carried over


def sp500():
    t = table(wiki("List_of_S&P_500_companies"), "Symbol", 480)
    return [s.replace(".", "-") for s in t["Symbol"].astype(str)]


def dow():
    # The Dow's article lists its 30 members only by name, so they are kept here.
    # Checked against the article on 2026-12-27.
    return ("MMM GOOGL AMZN AXP AMGN AAPL BA CAT CVX CSCO KO DIS GS HD HON IBM JNJ JPM MCD MRK "
            "MSFT NKE NVDA PG CRM SHW TRV UNH V WMT").split()


def ndx():
    t = table(wiki("List_of_NASDAQ-100_companies"), "Ticker", 95)
    return [s.replace(".", "-") for s in t["Ticker"].astype(str)]


def ftse(title, rows):
    return lambda: [london(s) for s in table(wiki(title), "Ticker", rows)["Ticker"].astype(str)]


def suffixed(title, rows):
    return lambda: [s.strip() for s in table(wiki(title), "Ticker", rows)["Ticker"].astype(str)]


def n225():
    # The Nikkei article lists members as text with their Tokyo codes.
    codes = re.findall(r"topSearchStr=(\w{4})", wiki("Nikkei_225"))
    return [c + ".T" for c in dict.fromkeys(codes)]


def hsi():
    t = table(wiki("Hang_Seng_Index"), "Ticker", 70)
    return [re.sub(r"\D", "", s).zfill(4) + ".HK" for s in t["Ticker"].astype(str)]


def asx200():
    t = table(wiki("S&P/ASX_200"), "Code", 190)
    return [s.strip() + ".AX" for s in t["Code"].astype(str)]


def nasdaq():
    # Every common share listed on Nasdaq. Funds, warrants, units, rights,
    # preferred shares and notes are not part of the index.
    rows = csv.DictReader(io.StringIO(get(
        "https://raw.githubusercontent.com/datasets/nasdaq-listings/main/data/nasdaq-listed-symbols.csv")))
    skip = re.compile(r"warrant|\bunits?\b|\brights?\b|preferred|\bnotes?\b|debenture|%", re.I)
    return [r["Symbol"].replace(".", "-") for r in rows
            if r["ETF"] == "N" and r["Test Issue"] == "N" and not skip.search(r["Security Name"])]


def russell():
    rows = csv.DictReader(io.StringIO(get(
        "https://raw.githubusercontent.com/jacobyglobal/TickerUniverse/main/data/tickers/russell2000.csv")))
    return [r["symbol"].strip().replace(".", "-") for r in rows]


builders = {
    "sp500": sp500, "dow": dow, "ndx": ndx, "nasdaq": nasdaq, "russell": russell,
    "ftse100": ftse("FTSE_100_Index", 95), "ftse250": ftse("FTSE_250_Index", 240),
    "dax": suffixed("DAX", 40), "cac40": suffixed("CAC_40", 40), "sx5e": suffixed("EURO_STOXX_50", 50),
    "n225": n225, "hsi": hsi, "asx200": asx200,
}
for key, build in builders.items():
    old = previous.get(key, [])
    try:
        new = sorted(dict.fromkeys(x for x in build() if x and x.lower() != "nan"))
        if len(new) < 0.75 * len(old):
            raise ValueError(f"only {len(new)} members, was {len(old)}")
        members[key] = new
    except Exception as err:  # keep going: one broken source should not lose the rest
        print(f"{key}: kept the previous list ({err})")

for key, lst in members.items():
    print(f"{key:8} {len(lst)}")

out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps(members, indent=0))
print("wrote", out)
