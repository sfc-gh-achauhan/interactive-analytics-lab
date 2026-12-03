# Interactive Analytics Lab (SE + AE Lab Friday)

Hands-on lab and customer demo for Snowflake Interactive Analytics (interactive warehouses and tables), built around **PayFlow**, a synthetic payments platform with an embedded merchant portal.

## Run the lab (attendees)

1. Open Cortex Code connected to **your own demo account**. The region must support interactive warehouses; preflight checks this.
2. Attach **[BUILD.md](BUILD.md)** and say: *"Build the lab in @BUILD.md in my account."*
3. Say "next" to move through the six exercises. Say "tear down the lab" when you're done.

Or install the skill once, then just say *"set up the interactive analytics lab"*:

```bash
cp -r skills/interactive-analytics-lab ~/.snowflake/cortex/skills/
```

Takes about 8 minutes of machine time end to end at the default 50M rows and costs about 1–3 credits.

## Run the PayFlow demo app (optional)

A customer-style merchant portal on top of the lab data. Pages: `/` (portal with an engine switch), `/race` (concurrency race: standard vs interactive), `/how` (live config + the 5 s fallback demo).

**Before you start**
- Finish lab **Setup and Exercise 3**. The app reads `IA_LAB.PAYFLOW.TRANSACTIONS`, `MERCHANTS` and the interactive tables `TRANSACTIONS_IT` / `MERCHANTS_IT`.
- A Snowflake CLI connection to your demo account (`snow connection list`) whose role owns `IA_LAB` (ACCOUNTADMIN in this lab). Below, replace `<your-connection>` with its name.
- Get the code: `git clone https://github.com/sfc-gh-achauhan/interactive-analytics-lab.git && cd interactive-analytics-lab/app`

### Option A: run locally (about 1 minute after install)

Runs on your laptop and queries your demo account. Needs **Node.js 20+** (`node --version`).

Start:
```bash
cd interactive-analytics-lab/app
npm install                      # first time only
SNOWFLAKE_DEFAULT_CONNECTION_NAME=<your-connection> \
SNOWFLAKE_DISABLE_RESULT_CACHE=1 SNOWFLAKE_POOL_MAX=280 SNOWFLAKE_SDK_QUIET=1 \
npm run dev -- -p 3077
```
Open **http://localhost:3077**. (Without `-- -p 3077` it uses http://localhost:3000.)

| Setting | Why |
|---|---|
| `SNOWFLAKE_DEFAULT_CONNECTION_NAME` | Which connection from `~/.snowflake/connections.toml` / `config.toml` the app uses |
| `SNOWFLAKE_DISABLE_RESULT_CACHE=1` | Every query really runs, so the timings measure the engine, not the result cache |
| `SNOWFLAKE_POOL_MAX=280` | Enough connections for the race page (up to 64 users × 2 engines side by side, with headroom) |
| `SNOWFLAKE_SDK_QUIET=1` | Turns off per-query SDK logging, which costs real CPU at hundreds of q/s |
| `RACE_THREADS` (optional, default 2) | Worker threads the race spreads its simulated users over, each with its own connection pool. Match the CPU count (App Runtime containers have 2; check `/api/runtime?probe=1`). `0` runs in-process |

Stop: press **Ctrl+C** in that terminal. If it's running in the background or a closed terminal:
```bash
lsof -ti :3077 | xargs kill
```

### Option B: deploy to Snowflake App Runtime (about 3–5 minutes)

Runs inside your demo account and gives you a `*.snowflakecomputing.app` URL you can open in a browser while logged in to your demo account. No Node.js needed: the build runs in Snowflake. Needs a recent Snowflake CLI with `snow app` (tested with 3.34; check with `snow --version`) and App Runtime available in your account.

Deploy:
```bash
cd interactive-analytics-lab/app
snow app deploy --connection <your-connection>    # creates IA_LAB.PAYFLOW.PAYFLOW_INTERACTIVE_DEMO, prints the URL
```

Open, check, troubleshoot:
```bash
snow app open   --connection <your-connection>    # opens the URL (add --print-only to just print it)
snow sql -q "DESCRIBE APPLICATION SERVICE IA_LAB.PAYFLOW.PAYFLOW_INTERACTIVE_DEMO" --connection <your-connection>   # status should be RUNNING
snow app events --connection <your-connection>    # live logs
```
After changing the code, run `snow app deploy` again to ship a new version (same URL).

Stop / remove (do this **before** the lab teardown drops `IA_LAB`):
```bash
snow app teardown --force --connection <your-connection>
```

### What keeps running after you stop the app

Stopping the local server or tearing down the app does **not** stop the lab warehouses. `IA_LAB_IWH` bills a 1-hour minimum and stays up until its 1-hour auto-suspend. To stop it now:
```sql
ALTER WAREHOUSE IA_LAB_IWH SUSPEND;
```
When you're done with everything, say *"tear down the lab"* (or run `sql/99_teardown.sql`).

## What's here

| Path | What |
|---|---|
| `BUILD.md` | **The lab.** Self-contained: agent instructions, every SQL block verbatim, gotchas. Generated from `BUILD.src.md`. |
| `skills/interactive-analytics-lab/SKILL.md` | Identical copy, installable as a Cortex Code skill. |
| `sql/` | Each BUILD.md block as a plain `.sql` file (Snowsight worksheets, `snow sql -f`). |
| `app/` | PayFlow demo on Snowflake App Runtime (Next.js): merchant portal with engine switch, concurrency race, under-the-hood page with the fallback demo. See `app/README.md`. |
| `BUILD.src.md` | Source of truth. Edit this, never the generated files. |
| `tools/build.py` | Regenerates `BUILD.md`, `SKILL.md`, `sql/` (`--check` fails if they're stale). |
| `tools/test_build.sh` | End-to-end test: runs every block against a connection under a renamed prefix, then tears down. |

## Maintainers

```bash
python3 tools/build.py                                  # after editing BUILD.src.md
tools/test_build.sh <snow-connection> IA_LAB_T          # full run (~8.5 min), leaves IA_LAB untouched
```

Last full test: 2026-11-30, AWS us-west-2, 50M rows. Results: all blocks passed; standard XS p50 339 ms vs interactive zero-copy p50 62 ms vs interactive table p50 48 ms; the fallback ran as STANDARD (13.6 s); the governance merchant role saw 1 merchant and 0 customer IDs; freshness was visible within 92 s.

Internal enablement content. The synthetic data contains no customer information.
