/**
 * GET /api/portal?engine=std|iwh|iwh_it&merchant=42&days=30
 * Loads the five merchant-portal panels in parallel on the chosen engine and
 * returns each panel's rows plus its round-trip latency (app → Snowflake → app).
 */
import { querySnowflake } from "@/lib/snowflake"
import { ENGINES, PANELS, isEngineId, panelSql, type PanelId } from "@/lib/engines"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const url = new URL(req.url)
  const engineId = url.searchParams.get("engine")
  const merchant = Number(url.searchParams.get("merchant"))
  const days = Number(url.searchParams.get("days") ?? 30)
  if (!isEngineId(engineId)) return Response.json({ error: "bad engine" }, { status: 400 })
  if (!Number.isInteger(merchant) || merchant < 1) return Response.json({ error: "bad merchant" }, { status: 400 })
  if (![7, 30, 90].includes(days)) return Response.json({ error: "bad days" }, { status: 400 })

  const engine = ENGINES[engineId]
  const t0 = Date.now()
  try {
    const results = await Promise.all(
      PANELS.map(async (panel: PanelId) => {
        const s = Date.now()
        const rows = await querySnowflake(panelSql(panel, engine), {
          warehouse: engine.warehouse,
          binds: [merchant, days],
        })
        return [panel, { rows, ms: Date.now() - s }] as const
      }),
    )
    return Response.json({
      engine: engine.id,
      totalMs: Date.now() - t0,
      panels: Object.fromEntries(results),
    })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
