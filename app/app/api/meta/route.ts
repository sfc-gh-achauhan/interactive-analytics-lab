/**
 * GET  /api/meta  — lab object status: warehouses, fallback, which engines exist.
 * POST /api/meta  — { action: "resume" } resumes the interactive warehouse.
 */
import { querySnowflake } from "@/lib/snowflake"
import { ENGINES, type EngineId } from "@/lib/engines"
import { IWH, LAB_DB, LAB_SCHEMA, STD_WH } from "@/lib/constants"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const [whs, its, fb, cnt] = await Promise.all([
      querySnowflake(`SHOW WAREHOUSES LIKE 'IA_LAB%'`),
      querySnowflake(`SHOW INTERACTIVE TABLES IN SCHEMA ${LAB_DB}.${LAB_SCHEMA}`).catch(() => []),
      querySnowflake(`SHOW PARAMETERS LIKE 'FALLBACK_WAREHOUSE' FOR WAREHOUSE ${IWH}`).catch(() => []),
      querySnowflake(
        `SELECT TABLE_NAME, ROW_COUNT, BYTES FROM ${LAB_DB}.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?`,
        { binds: [LAB_SCHEMA] },
      ).catch(() => []),
    ])
    const warehouses = whs
      .filter((w) => [STD_WH, IWH].includes(w.name))
      .map((w) => ({
        name: w.name,
        type: w.type,
        size: w.size,
        state: w.state,
        minClusters: Number(w.min_cluster_count ?? 1),
        maxClusters: Number(w.max_cluster_count ?? 1),
        autoSuspend: w.auto_suspend,
      }))
    const interactiveTables = its.map((t) => ({ name: t.name, rows: Number(t.rows), bytes: Number(t.bytes), clusterBy: t.cluster_by, targetLag: t.target_lag }))
    const engines: EngineId[] = ["std", "iwh"]
    if (interactiveTables.some((t) => t.name === "TRANSACTIONS_IT") && interactiveTables.some((t) => t.name === "MERCHANTS_IT")) {
      engines.push("iwh_it")
    }
    return Response.json({
      warehouses,
      fallbackWarehouse: fb[0]?.value || null,
      interactiveTables,
      tables: cnt.map((t) => ({ name: t.TABLE_NAME, rows: Number(t.ROW_COUNT), bytes: Number(t.BYTES) })),
      engines: engines.map((id) => ENGINES[id]),
    })
  } catch (e) {
    console.error("meta error", e)
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  if (body?.action !== "resume") return Response.json({ error: "unknown action" }, { status: 400 })
  try {
    await querySnowflake(`ALTER WAREHOUSE ${IWH} RESUME IF SUSPENDED`)
    return Response.json({ ok: true })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
