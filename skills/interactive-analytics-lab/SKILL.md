---
name: interactive-analytics-lab
description: "Sets up and guides the Snowflake Interactive Analytics hands-on lab (PayFlow merchant portal) in the user's own demo account: preflight, synthetic data build, standard vs interactive warehouse comparison, zero-copy, interactive tables, governance, interactive materialized views, freshness, fallback, optional App Runtime demo deploy, and teardown. Use when: interactive analytics lab, interactive warehouse lab, Lab Friday, set up the interactive lab, PayFlow lab, IA_LAB, next exercise, tear down the interactive lab. Triggers: interactive analytics lab, interactive lab setup, IA_LAB, PayFlow, lab friday."
---
<!-- GENERATED from BUILD.src.md by tools/build.py: edit the source, then rerun. -->

# Interactive Analytics Lab — BUILD.md

One file that builds and runs the whole hands-on lab in **your own Snowflake demo account**.
Open Cortex Code connected to your demo account and say:

> **"Build the lab in @BUILD.md in my account"**   (or, with the skill installed: **"set up the interactive analytics lab"**)

Everything is synthetic. Every object is prefixed `IA_LAB`, and teardown is one block.
Expected cost: **about 1–3 credits** (a Medium warehouse builds the data for about 3 minutes, and an XS interactive warehouse costs 0.6 credits/hr with a 1-hour minimum).

| What you'll prove | How |
|---|---|
| Same SQL, same table, ~5–7x lower latency | Exercises 1–2: standard XS vs interactive XS on the **same** table (zero-copy) |
| Max-consistency serving | Exercise 3: interactive table |
| One governance model | Exercise 4: row access + masking policies on the interactive warehouse |
| Rollups | Exercise 5: interactive materialized view |
| Fresh data + safety net | Exercise 6: dynamic interactive table (TARGET_LAG) + 5 s fallback |
| The customer demo | Bonus: deploy the PayFlow App Runtime app |

---

## Instructions for Cortex Code (the agent running this file)

Follow these rules exactly:

1. **Connection.** Use the user's active Snowflake connection. Before creating anything, show the account locator, region and role from the preflight, and confirm with the user that this is their **demo account**. Never run this lab in a customer or production account.
2. **Role.** The lab needs CREATE DATABASE, CREATE WAREHOUSE and CREATE ROLE. Use `ACCOUNTADMIN` on demo accounts. If the role in the session is different, ask the user before switching.
3. **Blocks.** Each fenced SQL block below is self-contained: it sets its own role, schema, warehouse and variables. Run each block as **one** multi-statement SQL execution, in order. If your SQL tool can't run multiple statements, save the block to a temp file and run `snow sql -f <file> --connection <conn>`.
4. **Pacing.** Run Preflight and Setup straight through. Then do the exercises **one at a time**: run the block, show the key numbers in a short table, give the one-line "what this proves", and wait for the user to say "next". If the user asks for "all exercises", run them back to back.
5. **Size knob.** Setup defaults to `TXN_MILLIONS = 50` (about 3 min). Use 20 if the user is short on time, or 100 for a presenter account.
6. **Existing lab.** If preflight finds `IA_LAB` already exists, ask the user: **reuse** it (skip Setup), or **rebuild** it (run Teardown first).
7. **Don't improvise DDL.** The gotchas listed at the end are why the SQL looks the way it does. If a statement fails, check that list first, then report the exact error.
8. **Teardown.** When the user is done, or says "tear down", run the Teardown block. Remind them once at the end of the exercises: interactive warehouses bill a 1-hour minimum and stay up until AUTO_SUSPEND (at least 1 hour).

---

## Step 0 — Preflight (read-only)

<!-- block: 00_preflight -->
```sql
SELECT
  CURRENT_ACCOUNT()  AS ACCOUNT_LOCATOR,
  CURRENT_REGION()   AS REGION,
  CURRENT_ROLE()     AS ROLE,
  CURRENT_USER()     AS USER_NAME,
  IFF(CURRENT_REGION() ILIKE '%AZURE%'
      OR SPLIT_PART(CURRENT_REGION(), '.', -1) IN (
        'AWS_US_EAST_1','AWS_US_WEST_2','AWS_US_EAST_2','AWS_CA_CENTRAL_1','AWS_SA_EAST_1',
        'AWS_AF_SOUTH_1','AWS_AP_NORTHEAST_1','AWS_AP_NORTHEAST_2','AWS_AP_NORTHEAST_3',
        'AWS_AP_SOUTH_1','AWS_AP_SOUTHEAST_1','AWS_AP_SOUTHEAST_2','AWS_EU_CENTRAL_1',
        'AWS_EU_NORTH_1','AWS_EU_WEST_1','AWS_EU_WEST_2','AWS_EU_WEST_3',
        'GCP_US_CENTRAL1','GCP_US_EAST4','GCP_EUROPE_WEST2','GCP_EUROPE_WEST3',
        'GCP_EUROPE_WEST4','GCP_AUSTRALIA_SOUTHEAST2'),
      'OK', 'NOT SUPPORTED - use a demo account in a supported region') AS INTERACTIVE_REGION_CHECK,
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.DATABASES WHERE DATABASE_NAME = 'IA_LAB') AS IA_LAB_EXISTS;
```

Stop if `INTERACTIVE_REGION_CHECK` is not `OK`. The region list comes from *Cloud availability for Snowflake interactive analytics* (docs, Nov 2026).

---

## Step 1 — Setup: the PayFlow dataset (≈3 min at 50M rows)

PayFlow is a payments platform. Every merchant sees an embedded analytics portal: the classic interactive workload of thousands of users running small, selective queries with a sub-second SLA. Merchant volume is skewed (a few whales, a long tail). The table is physically sorted by the dashboard's filter columns, so it is well clustered from day one.

<!-- block: 01_setup -->
```sql
SET TXN_MILLIONS = 50;     -- 20 = quick, 50 = lab default, 100 = presenter
SET MERCHANTS    = 5000;
USE ROLE ACCOUNTADMIN;

CREATE DATABASE IF NOT EXISTS IA_LAB COMMENT = 'Interactive Analytics Lab (PayFlow)';
CREATE SCHEMA   IF NOT EXISTS IA_LAB.PAYFLOW;
USE SCHEMA IA_LAB.PAYFLOW;

CREATE WAREHOUSE IF NOT EXISTS IA_LAB_LOAD_WH
  WAREHOUSE_SIZE = 'MEDIUM' AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  COMMENT = 'IA lab: data build only';
CREATE WAREHOUSE IF NOT EXISTS IA_LAB_STD_WH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  COMMENT = 'IA lab: standard baseline + interactive fallback';
-- Interactive XS = 0.6 credits/hr (standard Gen1 XS = 1.0). 1-hour minimum billing.
CREATE INTERACTIVE WAREHOUSE IF NOT EXISTS IA_LAB_IWH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 3600 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  COMMENT = 'IA lab: interactive warehouse';

USE WAREHOUSE IA_LAB_LOAD_WH;

CREATE OR REPLACE TABLE MERCHANTS AS
SELECT
  SEQ4() + 1 AS MERCHANT_ID,
  INITCAP(ARRAY_CONSTRUCT('blue','north','urban','lucky','golden','prime','swift','green','bright','rapid')[UNIFORM(0,9,RANDOM())]::STRING
    || ' ' || ARRAY_CONSTRUCT('harbor','pine','fox','peak','river','stone','maple','cedar','orbit','lane')[UNIFORM(0,9,RANDOM())]::STRING)
    || ' ' || ARRAY_CONSTRUCT('Coffee','Outfitters','Market','Fitness','Books','Electronics','Kitchen','Pets','Travel','Studio')[UNIFORM(0,9,RANDOM())]::STRING AS MERCHANT_NAME,
  ARRAY_CONSTRUCT('Food & Beverage','Retail','Grocery','Health','Media','Electronics','Home','Pets','Travel','Services')[UNIFORM(0,9,RANDOM())]::STRING AS CATEGORY,
  ARRAY_CONSTRUCT('NA','NA','NA','EMEA','EMEA','APAC','LATAM')[UNIFORM(0,6,RANDOM())]::STRING AS REGION,
  ARRAY_CONSTRUCT('Enterprise','Growth','Growth','Starter','Starter','Starter')[UNIFORM(0,5,RANDOM())]::STRING AS TIER,
  DATEADD(day, -UNIFORM(30, 2000, RANDOM()), CURRENT_DATE()) AS SIGNUP_DATE
FROM TABLE(GENERATOR(ROWCOUNT => 5000));

CREATE OR REPLACE TRANSIENT TABLE _MILLIONS AS SELECT SEQ4() + 1 AS N FROM TABLE(GENERATOR(ROWCOUNT => 1000));

CREATE OR REPLACE TABLE TRANSACTIONS CLUSTER BY (MERCHANT_ID, TXN_DATE) AS
WITH base AS (
  SELECT
    FLOOR(POW(UNIFORM(0::FLOAT, 1::FLOAT, RANDOM()), 2.2) * $MERCHANTS)::INT + 1 AS MERCHANT_ID,
    DATEADD(second, -UNIFORM(0, 365*86400, RANDOM()), CURRENT_TIMESTAMP()::TIMESTAMP_NTZ) AS TXN_TS,
    UNIFORM(1, 100, RANDOM()) AS r_status, UNIFORM(1, 100, RANDOM()) AS r_method,
    UNIFORM(1, 100, RANDOM()) AS r_channel, UNIFORM(1, 100, RANDOM()) AS r_country,
    UNIFORM(1, 4000000, RANDOM()) AS CUSTOMER_ID,
    ROUND(EXP(NORMAL(3.6, 0.9, RANDOM())), 2) AS AMOUNT_USD
  FROM TABLE(GENERATOR(ROWCOUNT => 1000000)) g
  CROSS JOIN _MILLIONS m WHERE m.N <= $TXN_MILLIONS
)
SELECT
  UUID_STRING() AS TXN_ID, TXN_TS, TXN_TS::DATE AS TXN_DATE, MERCHANT_ID, CUSTOMER_ID, AMOUNT_USD,
  CASE WHEN r_method <= 48 THEN 'card' WHEN r_method <= 70 THEN 'wallet'
       WHEN r_method <= 85 THEN 'bank_transfer' WHEN r_method <= 95 THEN 'bnpl' ELSE 'crypto' END AS PAYMENT_METHOD,
  CASE WHEN r_channel <= 55 THEN 'online' WHEN r_channel <= 85 THEN 'mobile' ELSE 'in_store' END AS CHANNEL,
  CASE WHEN r_status <= 91 THEN 'approved' WHEN r_status <= 97 THEN 'declined' ELSE 'refunded' END AS STATUS,
  CASE WHEN r_country <= 45 THEN 'US' WHEN r_country <= 55 THEN 'CA' WHEN r_country <= 65 THEN 'GB'
       WHEN r_country <= 73 THEN 'DE' WHEN r_country <= 80 THEN 'FR' WHEN r_country <= 86 THEN 'BR'
       WHEN r_country <= 91 THEN 'IN' WHEN r_country <= 95 THEN 'JP' ELSE 'AU' END AS COUNTRY,
  ROUND(UNIFORM(0::FLOAT, 1::FLOAT, RANDOM()) * 100, 1) AS RISK_SCORE
FROM base
ORDER BY MERCHANT_ID, TXN_DATE;

DROP TABLE IF EXISTS _MILLIONS;

-- Queries > 5 s on the interactive warehouse transparently retry here.
ALTER WAREHOUSE IA_LAB_IWH SET FALLBACK_WAREHOUSE = IA_LAB_STD_WH;
-- Zero-copy: attach the EXISTING standard tables so their cache warms while we talk.
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (TRANSACTIONS, MERCHANTS);
ALTER WAREHOUSE IA_LAB_IWH RESUME IF SUSPENDED;
ALTER WAREHOUSE IA_LAB_LOAD_WH SUSPEND;

SELECT (SELECT COUNT(*) FROM TRANSACTIONS) AS TRANSACTIONS,
       (SELECT COUNT(*) FROM MERCHANTS)    AS MERCHANTS,
       (SELECT ROUND(BYTES / 1e9, 2) FROM IA_LAB.INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = 'PAYFLOW' AND TABLE_NAME = 'TRANSACTIONS') AS TRANSACTIONS_GB;
```

Expect 50,000,000 transactions and 5,000 merchants, about 1.7 GB. The XS interactive cache holds about 350 GB, so the whole working set fits.

---

## The five dashboard queries (used by Exercises 1–3)

Every panel of the merchant portal is `WHERE MERCHANT_ID = ? AND TXN_DATE BETWEEN ? AND ?`. Exercises 1–3 run the **same five queries** for three merchants (42, 1999, 3100) and change only the warehouse and table. Each exercise block below contains the full query set, so it can run on its own.

---

## Exercise 1 — Baseline on a standard XS warehouse

<!-- block: ex1_baseline -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW;
ALTER SESSION SET USE_CACHED_RESULT = FALSE;      -- measure the engine, not the result cache
USE WAREHOUSE IA_LAB_STD_WH;
SET (TXN_TABLE, MERCHANT_TABLE) = ('TRANSACTIONS', 'MERCHANTS');
-- ── merchant 42 ──
SET MID = 42;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 1999 ──
SET MID = 1999;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 3100 ──
SET MID = 3100;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:1_standard_wh' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
```

## Exercise 2 — Same SQL, same table, interactive warehouse (zero-copy)

No copy and no new table: just a different warehouse.

<!-- block: ex2_zero_copy -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW;
ALTER SESSION SET USE_CACHED_RESULT = FALSE;
USE WAREHOUSE IA_LAB_IWH;
SET (TXN_TABLE, MERCHANT_TABLE) = ('TRANSACTIONS', 'MERCHANTS');
-- ── merchant 42 ──
SET MID = 42;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 1999 ──
SET MID = 1999;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 3100 ──
SET MID = 3100;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:2_interactive_wh_zero_copy' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
```

Then compare (run this after any exercise):

<!-- block: compare -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW;
SELECT REGEXP_SUBSTR(QUERY_TEXT, 'IA_LAB:(\\w+)', 1, 1, 'e') AS RUN, WAREHOUSE_TYPE, COUNT(*) AS QUERIES,
       MEDIAN(TOTAL_ELAPSED_TIME) AS P50_MS,
       ROUND(APPROX_PERCENTILE(TOTAL_ELAPSED_TIME, 0.95)) AS P95_MS,
       MEDIAN(COMPILATION_TIME) AS COMPILE_P50_MS,
       MEDIAN(EXECUTION_TIME) AS EXEC_P50_MS
FROM TABLE(IA_LAB.INFORMATION_SCHEMA.QUERY_HISTORY(
       END_TIME_RANGE_START => DATEADD(hour, -4, CURRENT_TIMESTAMP()), RESULT_LIMIT => 10000))
WHERE QUERY_TEXT LIKE '%''IA_LAB:%' AND QUERY_TEXT NOT ILIKE '%QUERY_HISTORY%'   -- skip this query itself
  AND QUERY_TYPE = 'SELECT' AND EXECUTION_STATUS = 'SUCCESS'
GROUP BY 1, 2 ORDER BY 1;
```

**What this proves:** reference run in our demo account (100M rows, XS vs XS): standard p50 **322 ms** vs interactive zero-copy p50 **48 ms**, on a warehouse that costs 40% less per hour. Most of the win is in `COMPILE_P50_MS`: plans for repeated query shapes stay hot. (The first interactive runs can show a higher p95 while the cache finishes warming.)

---

## Exercise 3 — Interactive table (max-consistency serving copy)

Interactive tables are optional now (zero-copy covers most cases). They give the most consistent latency. They are created on a **standard** warehouse, need `CLUSTER BY`, and reject UPDATE/DELETE.

<!-- block: ex3_interactive_table -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW;
USE WAREHOUSE IA_LAB_LOAD_WH;
CREATE OR REPLACE INTERACTIVE TABLE TRANSACTIONS_IT CLUSTER BY (MERCHANT_ID, TXN_DATE) AS SELECT * FROM TRANSACTIONS;
CREATE OR REPLACE INTERACTIVE TABLE MERCHANTS_IT    CLUSTER BY (MERCHANT_ID)           AS SELECT * FROM MERCHANTS;
ALTER WAREHOUSE IA_LAB_LOAD_WH SUSPEND;
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (TRANSACTIONS_IT, MERCHANTS_IT);
USE WAREHOUSE IA_LAB_STD_WH;
SELECT SYSTEM$WAIT(45);                           -- let the new tables warm
ALTER SESSION SET USE_CACHED_RESULT = FALSE;
USE WAREHOUSE IA_LAB_IWH;
SET (TXN_TABLE, MERCHANT_TABLE) = ('TRANSACTIONS_IT', 'MERCHANTS_IT');
-- ── merchant 42 ──
SET MID = 42;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 1999 ──
SET MID = 1999;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
-- ── merchant 3100 ──
SET MID = 3100;
-- Q1 KPI tiles
SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
       AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE());
-- Q2 daily trend
SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY TXN_DATE ORDER BY TXN_DATE;
-- Q3 payment-method mix
SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC;
-- Q4 top countries (join to the merchant dimension)
SELECT m.MERCHANT_NAME, t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) t JOIN IDENTIFIER($MERCHANT_TABLE) m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = $MID AND t.TXN_DATE >= DATEADD(day, -30, CURRENT_DATE())
GROUP BY 1, 2 ORDER BY VOLUME DESC LIMIT 10;
-- Q5 recent activity feed
SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY, 'IA_LAB:3_interactive_wh_interactive_table' AS LAB_RUN
FROM IDENTIFIER($TXN_TABLE) WHERE MERCHANT_ID = $MID AND TXN_DATE >= DATEADD(day, -2, CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 25;
SHOW INTERACTIVE TABLES IN SCHEMA IA_LAB.PAYFLOW;
```

Run **compare** again. Reference: interactive table p50 **43 ms**, p95 **204 ms**.

---

## Exercise 4 — One governance model

A merchant-portal role that only sees its own merchant and never sees raw customer IDs, enforced on the interactive warehouse by the same policies you'd use anywhere in Snowflake.

<!-- block: ex4_governance -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW; USE WAREHOUSE IA_LAB_STD_WH;
CREATE ROLE IF NOT EXISTS IA_LAB_MERCHANT_VIEWER;
SET ME = CURRENT_USER();
GRANT ROLE IA_LAB_MERCHANT_VIEWER TO USER IDENTIFIER($ME);
GRANT USAGE ON DATABASE IA_LAB TO ROLE IA_LAB_MERCHANT_VIEWER;
GRANT USAGE ON SCHEMA IA_LAB.PAYFLOW TO ROLE IA_LAB_MERCHANT_VIEWER;
GRANT USAGE ON WAREHOUSE IA_LAB_IWH    TO ROLE IA_LAB_MERCHANT_VIEWER;
GRANT USAGE ON WAREHOUSE IA_LAB_STD_WH TO ROLE IA_LAB_MERCHANT_VIEWER;   -- fallback needs USAGE too

CREATE OR REPLACE TABLE MERCHANT_ENTITLEMENTS (ROLE_NAME STRING, MERCHANT_ID INT);
INSERT INTO MERCHANT_ENTITLEMENTS VALUES ('IA_LAB_MERCHANT_VIEWER', 42);

CREATE OR REPLACE ROW ACCESS POLICY MERCHANT_RAP AS (MID INT) RETURNS BOOLEAN ->
  IS_ROLE_IN_SESSION('ACCOUNTADMIN') OR IS_ROLE_IN_SESSION('SYSADMIN')
  OR EXISTS (SELECT 1 FROM IA_LAB.PAYFLOW.MERCHANT_ENTITLEMENTS e
             WHERE e.ROLE_NAME = CURRENT_ROLE() AND e.MERCHANT_ID = MID);
CREATE OR REPLACE MASKING POLICY CUSTOMER_MASK AS (V INT) RETURNS INT ->
  CASE WHEN IS_ROLE_IN_SESSION('ACCOUNTADMIN') OR IS_ROLE_IN_SESSION('SYSADMIN') THEN V ELSE NULL END;

-- The portal's governed serving table: last 90 days, interactive, policies attached.
CREATE OR REPLACE INTERACTIVE TABLE PORTAL_TXN_IT CLUSTER BY (MERCHANT_ID, TXN_DATE)
  AS SELECT * FROM TRANSACTIONS WHERE TXN_DATE >= DATEADD(day, -90, CURRENT_DATE());
ALTER TABLE PORTAL_TXN_IT ADD ROW ACCESS POLICY MERCHANT_RAP ON (MERCHANT_ID);
ALTER TABLE PORTAL_TXN_IT MODIFY COLUMN CUSTOMER_ID SET MASKING POLICY CUSTOMER_MASK;
GRANT SELECT ON TABLE PORTAL_TXN_IT TO ROLE IA_LAB_MERCHANT_VIEWER;    -- explicit: ALL TABLES skips interactive tables
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (PORTAL_TXN_IT);

-- As the merchant (secondary roles would leak ACCOUNTADMIN into the session):
USE ROLE IA_LAB_MERCHANT_VIEWER;
USE SECONDARY ROLES NONE;
USE WAREHOUSE IA_LAB_IWH;
SELECT 'merchant view' AS AS_ROLE, COUNT(DISTINCT MERCHANT_ID) AS MERCHANTS_VISIBLE, COUNT(*) AS TXNS,
       COUNT(CUSTOMER_ID) AS CUSTOMER_IDS_VISIBLE
FROM IA_LAB.PAYFLOW.PORTAL_TXN_IT;
USE ROLE ACCOUNTADMIN;
USE SECONDARY ROLES ALL;
USE WAREHOUSE IA_LAB_IWH;
SELECT 'admin view' AS AS_ROLE, COUNT(DISTINCT MERCHANT_ID) AS MERCHANTS_VISIBLE, COUNT(*) AS TXNS,
       COUNT(CUSTOMER_ID) AS CUSTOMER_IDS_VISIBLE
FROM IA_LAB.PAYFLOW.PORTAL_TXN_IT;
```

**What this proves:** the merchant role sees **1** merchant and **0** customer IDs, and the admin sees all of them. Same table, same interactive warehouse, no second security model. This is the point to make against ClickHouse, Druid, or a Redis cache.

---

## Exercise 5 — Pre-aggregate with an interactive materialized view

<!-- block: ex5_materialized_view -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW; USE WAREHOUSE IA_LAB_STD_WH;
CREATE OR REPLACE INTERACTIVE MATERIALIZED VIEW MERCHANT_DAILY_MV AS
  SELECT MERCHANT_ID, TXN_DATE, PAYMENT_METHOD,
         COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, SUM(IFF(STATUS = 'declined', 1, 0)) AS DECLINES
  FROM TRANSACTIONS_IT                                -- the base table must be interactive and policy-free
  GROUP BY MERCHANT_ID, TXN_DATE, PAYMENT_METHOD;
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (MERCHANT_DAILY_MV);   -- base table is already attached (Ex 3)
SELECT SYSTEM$WAIT(20);
ALTER SESSION SET USE_CACHED_RESULT = FALSE;
USE WAREHOUSE IA_LAB_IWH;
SELECT PAYMENT_METHOD, SUM(TXNS) AS TXNS, SUM(VOLUME) AS VOLUME, 'IA_LAB:5_interactive_mv' AS LAB_RUN
FROM MERCHANT_DAILY_MV WHERE MERCHANT_ID = 42 AND TXN_DATE >= DATEADD(day, -90, CURRENT_DATE())
GROUP BY 1 ORDER BY VOLUME DESC;
```

---

## Exercise 6 — Freshness, then the 5-second safety net

**6a. Freshness.** Interactive tables reject UPDATE/DELETE. The pattern is to write to a **standard** source table and let a dynamic interactive table (`TARGET_LAG`) keep the serving layer fresh.

<!-- block: ex6a_freshness -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW; USE WAREHOUSE IA_LAB_STD_WH;
CREATE OR REPLACE INTERACTIVE TABLE MERCHANT_HOURLY_IT
  CLUSTER BY (MERCHANT_ID, TXN_HOUR)
  TARGET_LAG = '1 minute'
  WAREHOUSE  = IA_LAB_STD_WH
AS SELECT MERCHANT_ID, DATE_TRUNC('hour', TXN_TS) AS TXN_HOUR,
          COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME, MAX(TXN_TS) AS LATEST_TXN_TS
   FROM TRANSACTIONS GROUP BY 1, 2;
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (MERCHANT_HOURLY_IT);

-- 500 brand-new payments for merchant 42 land in the STANDARD source table
INSERT INTO TRANSACTIONS
SELECT UUID_STRING(), CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, CURRENT_DATE(), 42,
       UNIFORM(1, 4000000, RANDOM()), ROUND(UNIFORM(5::FLOAT, 300::FLOAT, RANDOM()), 2),
       'card', 'online', 'approved', 'US', 10.0
FROM TABLE(GENERATOR(ROWCOUNT => 500));
SET INSERTED_AT = CURRENT_TIMESTAMP()::TIMESTAMP_NTZ;

SELECT SYSTEM$WAIT(90);                            -- one TARGET_LAG cycle (+ margin)
USE WAREHOUSE IA_LAB_IWH;
ALTER SESSION SET USE_CACHED_RESULT = FALSE;
SELECT TXN_HOUR, TXNS, LATEST_TXN_TS,
       DATEDIFF(second, LATEST_TXN_TS, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ) AS DATA_AGE_S
FROM MERCHANT_HOURLY_IT WHERE MERCHANT_ID = 42 ORDER BY TXN_HOUR DESC LIMIT 2;

-- Stop the 1-minute refresh loop so it doesn't keep the standard warehouse awake
USE WAREHOUSE IA_LAB_STD_WH;
ALTER INTERACTIVE TABLE MERCHANT_HOURLY_IT SUSPEND;
```

Expect the latest hour for merchant 42 to show 500+ transactions, with `DATA_AGE_S` around 90.

**6b. The 5-second guardrail.** A deliberately heavy analyst query (a customer self-join) sent to the interactive warehouse. Past 5 s it is retried transparently on the fallback warehouse, so the client never sees an error.

<!-- block: ex6b_fallback -->
```sql
USE ROLE ACCOUNTADMIN; USE SCHEMA IA_LAB.PAYFLOW;
ALTER SESSION SET USE_CACHED_RESULT = FALSE;
USE WAREHOUSE IA_LAB_IWH;
SELECT COUNT(*) AS CUSTOMER_PAIRS, 'IA_LAB:6_fallback' AS LAB_RUN
FROM TRANSACTIONS a JOIN TRANSACTIONS b ON a.CUSTOMER_ID = b.CUSTOMER_ID AND a.TXN_ID < b.TXN_ID;
SELECT WAREHOUSE_NAME, WAREHOUSE_TYPE, TOTAL_ELAPSED_TIME AS ELAPSED_MS, EXECUTION_STATUS
FROM TABLE(IA_LAB.INFORMATION_SCHEMA.QUERY_HISTORY(
       END_TIME_RANGE_START => DATEADD(minute, -15, CURRENT_TIMESTAMP()), RESULT_LIMIT => 1000))
WHERE QUERY_TEXT LIKE '%''IA_LAB:6_fallback''%' AND QUERY_TEXT NOT ILIKE '%QUERY_HISTORY%'
  AND QUERY_TYPE = 'SELECT'
ORDER BY START_TIME DESC;
```

**What this proves:** `WAREHOUSE_NAME = IA_LAB_IWH` but `WAREHOUSE_TYPE = STANDARD`. That's the transparent retry on the fallback warehouse. It takes about 15–35 s depending on data size. Long queries don't belong in the serving tier, and the guardrail keeps them out of it.

---

## Bonus A — Let Cortex Code do the consulting

Built-in skills you can try on any query. These are prompts for the user, not blocks:

- *"Is this query a good fit for an interactive warehouse? Database IA_LAB, schema PAYFLOW: `SELECT COUNTRY, SUM(AMOUNT_USD) FROM TRANSACTIONS WHERE MERCHANT_ID = 7 AND TXN_DATE >= '2026-09-01' GROUP BY 1`"* → uses the `snowflake-interactive` skill (it measures on a standard warehouse first).
- *"Suggest a clustering key for IA_LAB.PAYFLOW.TRANSACTIONS. Queries filter on MERCHANT_ID and TXN_DATE and sort by TXN_TS desc with LIMIT."*
- *(Optional, uses SPCS credits, takes ~10+ min)* *"Benchmark the payment-mix query on IA_LAB_IWH: p95 under 300 ms at 50 concurrent users; don't scale beyond Small."* → uses the `interactive-benchmark` skill.

## Bonus B — Deploy the PayFlow demo app (Snowflake App Runtime, ~5 min)

The customer demo: a merchant portal with a live engine switch, a concurrency race (standard vs interactive, live p95 + QPS + credits per 1M queries), and an "under the hood" page with the fallback demo. It needs Exercise 3 done (for `TRANSACTIONS_IT`) and App Runtime available in the account.

```bash
git clone https://github.com/sfc-gh-achauhan/interactive-analytics-lab.git
cd interactive-analytics-lab/app
snow app deploy --connection <your-demo-connection>   # prints the app URL (~3-5 min)
# when done:
snow app teardown --force --connection <your-demo-connection>
```

The app deploys to `IA_LAB.PAYFLOW.PAYFLOW_INTERACTIVE_DEMO` using `IA_LAB_STD_WH` as its query warehouse. Each query picks its own warehouse.

No App Runtime in your account, or want to iterate locally? Run it on your laptop instead (Node.js 20+), from `app/`: `npm install`, then `SNOWFLAKE_DEFAULT_CONNECTION_NAME=<your-demo-connection> SNOWFLAKE_DISABLE_RESULT_CACHE=1 SNOWFLAKE_POOL_MAX=280 SNOWFLAKE_SDK_QUIET=1 npm run dev -- -p 3077` and open http://localhost:3077 (Ctrl+C to stop). Full start/stop steps are in the repo `README.md`.

---

## Teardown (always)

<!-- block: 99_teardown -->
```sql
USE ROLE ACCOUNTADMIN;
ALTER WAREHOUSE IF EXISTS IA_LAB_IWH SUSPEND;
DROP WAREHOUSE IF EXISTS IA_LAB_IWH;
DROP WAREHOUSE IF EXISTS IA_LAB_STD_WH;
DROP WAREHOUSE IF EXISTS IA_LAB_LOAD_WH;
DROP DATABASE  IF EXISTS IA_LAB;
DROP ROLE      IF EXISTS IA_LAB_MERCHANT_VIEWER;
SELECT 'IA_LAB removed' AS STATUS;
```

If you deployed the app, run `snow app teardown --force` from `app/` **before** dropping the database.

---

## Gotchas (why the SQL looks the way it does)

| Symptom | Cause | What the lab does |
|---|---|---|
| Role can't see an interactive table after `GRANT SELECT ON ALL TABLES` | `ALL TABLES` doesn't cover interactive tables | Explicit `GRANT SELECT ON TABLE <interactive table>` |
| `Unsupported feature 'Create Materialized view on entity protected by row access policy'` | MVs can't be built on RAP-protected tables | Governance lives on a separate serving table (`PORTAL_TXN_IT`); the MV is built on the policy-free `TRANSACTIONS_IT` |
| Syntax error on `CREATE INTERACTIVE TABLE … WITH ROW ACCESS POLICY … AS SELECT` | Inline policy clause isn't accepted in the CTAS form | `ALTER TABLE … ADD ROW ACCESS POLICY` after creation |
| `UPDATE`/`DELETE` fails on an interactive table | Interactive tables reject DML (only INSERT OVERWRITE) | Write to the standard source; a dynamic interactive table with `TARGET_LAG` refreshes |
| Fallback never triggers; the query is cancelled instead | Lowering `STATEMENT_TIMEOUT_IN_SECONDS` below 5 cancels the query rather than falling back | Use a genuinely heavy query |
| Merchant role still sees everything | Secondary roles (e.g. ACCOUNTADMIN) are active in the session | `USE SECONDARY ROLES NONE` before testing |
| `CALL` fails on the interactive warehouse | Stored procedures aren't supported there | Run procedures, DDL and DML on a standard warehouse |
| First interactive queries slow, high p95 | Cache warming (XS warms ~300–400 MB/s) | Tables are attached at setup; Ex 3 waits 45 s |
| Resize fails with error 090094 | Interactive warehouses resize only while suspended | `SUSPEND` → `SET WAREHOUSE_SIZE` → `RESUME` |
| Benchmark numbers look too good | Result cache | `USE_CACHED_RESULT = FALSE` in every block |
| Unexpected credits after the lab | Interactive WH min AUTO_SUSPEND is 3600 s; a 1-min TARGET_LAG keeps the standard WH awake | Ex 6a suspends the dynamic table; Teardown drops everything |

Sources: docs.snowflake.com/en/user-guide/interactive · /interactive-performance · /interactive-cloud-availability · /interactive-skills · Snowflake Service Consumption Table (interactive warehouse credits/hr). Reference numbers were measured in an SE demo account (AWS us-west-2, Nov 2026) on synthetic data. They're illustrative, not a customer benchmark.
