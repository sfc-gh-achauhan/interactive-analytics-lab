# PayFlow · Interactive Analytics Demo (Snowflake App Runtime)

A customer-facing **merchant portal** for a fictional payments platform, served
from the same transactions table (50M rows at the lab default) on three engines so the only variable is the warehouse:

| Engine | Warehouse | Table |
|---|---|---|
| Standard | `IA_LAB_STD_WH` (standard XS, 1 cr/hr) | `TRANSACTIONS` |
| Interactive · zero-copy | `IA_LAB_IWH` (interactive XS, 0.6 cr/hr) | `TRANSACTIONS` (same table) |
| Interactive · table | `IA_LAB_IWH` | `TRANSACTIONS_IT` (interactive table) |

Pages
- **/** Merchant portal — 5 parallel dashboard queries, per-panel latency, engine switch.
- **/race** Concurrency race — N simulated users per engine, live p95 + QPS, credits per 1M queries.
- **/how** Under the hood — live warehouse config, the 4 setup statements, the 5 s fallback demo, QUERY_HISTORY latency split (compile vs exec).

## Prerequisites
Lab objects from `../BUILD.md` (Setup + Exercise 3 for `TRANSACTIONS_IT`).
The app hides the interactive-table engine if `TRANSACTIONS_IT` does not exist.

Step-by-step start/stop for both options (with prerequisites and cost notes) is in the
[root README](../README.md#run-the-payflow-demo-app-optional). Quick reference:

## Run locally (Node.js 20+)
```bash
npm install                                        # first time only
SNOWFLAKE_DEFAULT_CONNECTION_NAME=<your-connection> SNOWFLAKE_DISABLE_RESULT_CACHE=1 SNOWFLAKE_POOL_MAX=280 SNOWFLAKE_SDK_QUIET=1 npm run dev -- -p 3077
# open http://localhost:3077 ; stop with Ctrl+C (or: lsof -ti :3077 | xargs kill)
```

## Deploy (Snowflake App Runtime)
```bash
snow app deploy --connection <your-connection>     # ~3-5 min; prints the URL
snow app open   --connection <your-connection>
snow app events --connection <your-connection>     # live logs
snow app teardown --force --connection <your-connection>   # when done, before dropping IA_LAB
```
`app.yml` (manifest v2) deploys `IA_LAB.PAYFLOW.PAYFLOW_INTERACTIVE_DEMO` with `IA_LAB_STD_WH` as the
query warehouse; queries pick their warehouse per statement (`QUERY_WAREHOUSE_NAME`).

Env knobs (set in `app.yml` → top-level `environment_variables:`; App Runtime ignores a `run.env` block): `SNOWFLAKE_DISABLE_RESULT_CACHE=1` (measure the engine, not the
result cache), `SNOWFLAKE_POOL_MAX` (connections; must be ≥ race users × engines), `RACE_MAX_USERS` (default 128), `RACE_MAX_SECONDS` (default 120), `RACE_THREADS` (race worker threads, default 2; `GET /api/runtime?probe=1` shows the container's real cores), `SNOWFLAKE_SDK_QUIET`,
and `IA_LAB_DB / IA_LAB_SCHEMA / IA_LAB_STD_WH / IA_LAB_IWH` to point at differently named objects.

Template notes for builders live in `AGENTS.md`.
