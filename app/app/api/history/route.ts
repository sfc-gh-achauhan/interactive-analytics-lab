/**
 * GET  /api/history  — this app's recent queries on the two lab warehouses,
 *                      grouped by warehouse and WAREHOUSE_TYPE (server-side latency).
 * POST /api/history  — fallback demo: runs a deliberately heavy analyst query on
 *                      the interactive warehouse; after 5 s Snowflake transparently
 *                      retries it on the fallback warehouse. Returns what happened.
 */
import { querySnowflake, querySnowflakeLongRunning } from "@/lib/snowflake"
import { IWH, LAB_DB, LAB_SCHEMA, STD_WH } from "@/lib/constants"

export const dynamic = "force-dynamic"
export const maxDuration = 180

export async function GET() {
  try {
    const rows = await querySnowflake(
      `SELECT WAREHOUSE_NAME, WAREHOUSE_TYPE, COUNT(*) AS QUERIES,
              MEDIAN(TOTAL_ELAPSED_TIME) AS P50_MS,
              APPROX_PERCENTILE(TOTAL_ELAPSED_TIME, 0.95) AS P95_MS,
              MEDIAN(COMPILATION_TIME) AS COMPILE_P50_MS,
              MEDIAN(EXECUTION_TIME) AS EXEC_P50_MS,
              SUM(QUEUED_OVERLOAD_TIME) AS QUEUED_MS
       FROM TABLE(${LAB_DB}.INFORMATION_SCHEMA.QUERY_HISTORY(
              END_TIME_RANGE_START => DATEADD(minute, -30, CURRENT_TIMESTAMP()), RESULT_LIMIT => 10000))
       WHERE WAREHOUSE_NAME IN (?, ?) AND QUERY_TYPE = 'SELECT' AND EXECUTION_STATUS = 'SUCCESS'
       GROUP BY 1, 2 ORDER BY 1, 2`,
      { binds: [STD_WH, IWH] },
    )
    return Response.json({ rows })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}

export async function POST() {
  // The marker is a selected literal (QUERY_HISTORY strips leading comments) so
  // the run can be found again in query history.
  const marker = `fallback-demo-${Date.now()}`
  const sql = `SELECT COUNT(*) AS CUSTOMER_PAIRS, '${marker}' AS RUN_ID
FROM ${LAB_DB}.${LAB_SCHEMA}.TRANSACTIONS a
JOIN ${LAB_DB}.${LAB_SCHEMA}.TRANSACTIONS b ON a.CUSTOMER_ID = b.CUSTOMER_ID AND a.TXN_ID < b.TXN_ID`
  const t0 = Date.now()
  try {
    const result = await querySnowflakeLongRunning(sql, { warehouse: IWH, pollIntervalMs: 1000 })
    const wallMs = Date.now() - t0
    const hist = await querySnowflake(
      `SELECT QUERY_ID, WAREHOUSE_NAME, WAREHOUSE_TYPE, TOTAL_ELAPSED_TIME, EXECUTION_TIME
       FROM TABLE(${LAB_DB}.INFORMATION_SCHEMA.QUERY_HISTORY(
              END_TIME_RANGE_START => DATEADD(minute, -10, CURRENT_TIMESTAMP()), RESULT_LIMIT => 2000))
       WHERE QUERY_TEXT ILIKE ? ORDER BY START_TIME DESC LIMIT 1`,
      { binds: [`%${marker}%`] },
    )
    return Response.json({ sql, wallMs, result: result[0] ?? null, history: hist[0] ?? null })
  } catch (e) {
    return Response.json({ sql, error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
