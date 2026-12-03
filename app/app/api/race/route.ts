/**
 * POST /api/race  { users, seconds, engines: EngineId[], mode: "sequential" | "parallel" }
 * Simulates `users` concurrent merchants hammering the portal (random merchant,
 * random 7/30/90-day window, random panel query) and streams one NDJSON line per
 * second with throughput and latency percentiles.
 *
 * sequential (default): engines run one after another, so each gets the app's
 *   whole client capacity. parallel: all engines at once, sharing it.
 * After the run it reads QUERY_HISTORY for the same window and reports what the
 * queries cost inside Snowflake, separate from the app's own overhead.
 */
import { querySnowflake } from "@/lib/snowflake"
import { ENGINES, PANELS, isEngineId, panelSql, percentile, type EngineId } from "@/lib/engines"
import { LAB_DB } from "@/lib/constants"

export const dynamic = "force-dynamic"
export const maxDuration = 600

const MAX_USERS = Number(process.env.RACE_MAX_USERS ?? 128)
const MAX_SECONDS = Number(process.env.RACE_MAX_SECONDS ?? 120)
const DAYS = [7, 30, 90]

interface Bucket { lat: number[]; errors: number }

function randomQuery(id: EngineId) {
  const e = ENGINES[id]
  const panel = PANELS[Math.floor(Math.random() * PANELS.length)]
  const merchant = 1 + Math.floor(Math.random() * 5000)
  const days = DAYS[Math.floor(Math.random() * DAYS.length)]
  return () => querySnowflake(panelSql(panel, e), { warehouse: e.warehouse, binds: [merchant, days] })
}

/** Server-side latency for one engine's window, from INFORMATION_SCHEMA (near real time). */
async function serverStats(id: EngineId, startMs: number, endMs: number) {
  const e = ENGINES[id]
  const it = e.txnTable.endsWith("_IT")
  // Warehouse name comes from constants and the window from Date.now(), so inlining is safe.
  const rows = await querySnowflake(
    `SELECT COUNT(*) AS N,
       APPROX_PERCENTILE(TOTAL_ELAPSED_TIME, 0.5) AS P50, APPROX_PERCENTILE(TOTAL_ELAPSED_TIME, 0.95) AS P95,
       APPROX_PERCENTILE(COMPILATION_TIME, 0.5) AS COMPILE_P50, APPROX_PERCENTILE(EXECUTION_TIME, 0.5) AS EXEC_P50,
       MAX(QUEUED_OVERLOAD_TIME) AS MAX_QUEUED
     FROM TABLE(${LAB_DB}.INFORMATION_SCHEMA.QUERY_HISTORY_BY_WAREHOUSE(
       WAREHOUSE_NAME => '${e.warehouse}',
       END_TIME_RANGE_START => TO_TIMESTAMP_LTZ(${Math.floor(startMs)}, 3),
       END_TIME_RANGE_END => TO_TIMESTAMP_LTZ(${Math.ceil(endMs) + 5000}, 3),
       RESULT_LIMIT => 10000))
     WHERE QUERY_TYPE = 'SELECT' AND EXECUTION_STATUS = 'SUCCESS'
       AND QUERY_TEXT ILIKE '%MERCHANT_ID = ?%' AND QUERY_TEXT ${it ? "" : "NOT "}ILIKE '%TRANSACTIONS_IT%'`,
  )
  const r = rows[0] ?? {}
  const n = (v: unknown) => Math.round(Number(v ?? 0))
  return { queries: n(r.N), p50: n(r.P50), p95: n(r.P95), compileP50: n(r.COMPILE_P50), execP50: n(r.EXEC_P50), maxQueued: n(r.MAX_QUEUED) }
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const users = Math.min(MAX_USERS, Math.max(1, Number(body.users) || 32))
  const seconds = Math.min(MAX_SECONDS, Math.max(5, Number(body.seconds) || 30))
  const engines: EngineId[] = (Array.isArray(body.engines) ? body.engines : ["std", "iwh"]).filter(isEngineId).slice(0, 3)
  const sequential = body.mode !== "parallel"
  if (!engines.length) return Response.json({ error: "no engines" }, { status: 400 })

  const enc = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(JSON.stringify(o) + "\n"))
      const all: Record<string, Bucket> = {}
      const window: Record<string, { start: number; end: number }> = {}
      for (const id of engines) all[id] = { lat: [], errors: 0 }
      let lastError: string | null = null

      const runPhase = async (ids: EngineId[]) => {
        // Open every connection before the clock starts so logins don't count as latency.
        send({ type: "warmup", engines: ids, users })
        await Promise.all(ids.flatMap((id) => Array.from({ length: users }, () => randomQuery(id)().catch(() => {}))))

        const startAt = Date.now()
        const deadline = startAt + seconds * 1000
        let tick: Record<string, Bucket> = {}
        for (const id of ids) { tick[id] = { lat: [], errors: 0 }; window[id] = { start: startAt, end: deadline } }
        send({ type: "phase", engines: ids, seconds })

        const worker = async (id: EngineId) => {
          while (Date.now() < deadline) {
            const q = randomQuery(id)
            const s = Date.now()
            try {
              await q()
              const ms = Date.now() - s
              all[id].lat.push(ms); tick[id].lat.push(ms)
            } catch (err) {
              all[id].errors++; tick[id].errors++
              lastError = err instanceof Error ? err.message : String(err)
            }
          }
        }

        const timer = setInterval(() => {
          const t = Math.round((Date.now() - startAt) / 1000)
          const snap: Record<string, unknown> = {}
          for (const id of ids) {
            snap[id] = { qps: tick[id].lat.length, p50: percentile(tick[id].lat, 50), p95: percentile(tick[id].lat, 95), errors: tick[id].errors }
            tick[id] = { lat: [], errors: 0 }
          }
          send({ type: "tick", t, engines: snap })
        }, 1000)

        await Promise.all(ids.flatMap((id) => Array.from({ length: users }, () => worker(id))))
        clearInterval(timer)
        for (const id of ids) window[id].end = Date.now()
      }

      send({ type: "start", users, seconds, engines, mode: sequential ? "sequential" : "parallel" })
      if (sequential) for (const id of engines) await runPhase([id])
      else await runPhase(engines)

      const summary: Record<string, unknown> = {}
      for (const id of engines) {
        const l = all[id].lat
        const elapsed = (window[id].end - window[id].start) / 1000
        summary[id] = {
          queries: l.length,
          qps: Math.round((l.length / elapsed) * 10) / 10,
          p50: percentile(l, 50),
          p95: percentile(l, 95),
          p99: percentile(l, 99),
          errors: all[id].errors,
        }
      }
      send({ type: "done", summary, lastError })

      // QUERY_HISTORY lands within a few seconds; give it a moment, then report.
      try {
        await new Promise((r) => setTimeout(r, 4000))
        const server: Record<string, unknown> = {}
        for (const id of engines) server[id] = await serverStats(id, window[id].start, window[id].end)
        send({ type: "server", engines: server })
      } catch (err) {
        send({ type: "server", error: err instanceof Error ? err.message : String(err) })
      }
      controller.close()
    },
  })
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } })
}
