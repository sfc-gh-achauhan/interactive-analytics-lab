#!/usr/bin/env python3
"""Generate the lab's distributable files from the single source BUILD.src.md.

  BUILD.src.md  --(expand @@DASHBOARD@@)-->  BUILD.md
                                         -->  skills/interactive-analytics-lab/SKILL.md  (identical copy)
                                         -->  sql/<block>.sql                             (one per SQL block)

Usage:  python3 tools/build.py            (run from anywhere)
        python3 tools/build.py --check    (exit 1 if generated files are stale)
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "BUILD.src.md"
MERCHANTS = (42, 1999, 3100)

DASHBOARD_ONE = """SET MID = {mid};
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, {tag}
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, {tag}
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, {tag}
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, {tag}
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, {tag}
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;"""



def dashboard(run: str) -> str:
    # The run name is a selected literal, not a QUERY_TAG: clients such as Cortex Code
    # set their own QUERY_TAG and comments are stripped from QUERY_TEXT, but a literal
    # in the SELECT list always survives, in any client and any session.
    tag = f"'IA_LAB:{run}' AS LAB_RUN"
    return "\n".join(f"-- ── merchant {m} ──\n" + DASHBOARD_ONE.format(mid=m, tag=tag) for m in MERCHANTS)


DASHBOARD_RE = re.compile(r"--@@DASHBOARD:(\w+)@@")

BLOCK_RE = re.compile(r"<!-- block: (\w+) -->\n```sql\n(.*?)```", re.S)


def render() -> dict[pathlib.Path, str]:
    text = DASHBOARD_RE.sub(lambda m: dashboard(m.group(1)), SRC.read_text())
    header = ("<!-- GENERATED from BUILD.src.md by tools/build.py: edit the source, then rerun. -->\n")
    # keep front matter first (skills require it), then the generated-file notice
    fm_end = text.index("\n---\n", 4) + 5
    built = text[:fm_end] + header + text[fm_end:]
    out = {ROOT / "BUILD.md": built,
           ROOT / "skills" / "interactive-analytics-lab" / "SKILL.md": built}
    for name, sql in BLOCK_RE.findall(text):
        out[ROOT / "sql" / f"{name}.sql"] = f"-- Generated from BUILD.md block '{name}'. Edit BUILD.src.md.\n{sql}"
    return out


def main():
    files = render()
    if "--check" in sys.argv:
        stale = [p for p, c in files.items() if not p.exists() or p.read_text() != c]
        for p in stale:
            print("stale:", p.relative_to(ROOT))
        sys.exit(1 if stale else 0)
    for p, c in files.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(c)
        print("wrote", p.relative_to(ROOT))


if __name__ == "__main__":
    main()
