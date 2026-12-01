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
