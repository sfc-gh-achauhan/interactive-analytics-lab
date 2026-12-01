/**
 * POST /api/race  { users: number, seconds: number, engines: EngineId[] }
 * Simulates `users` concurrent merchants hammering the portal on each engine at
 * once (random merchant, random 7/30/90-day window, random panel query) and
 * streams one NDJSON line per second with throughput and latency percentiles.
 */
import { querySnowflake } from "@/lib/snowflake"
import { ENGINES, PANELS, isEngineId, panelSql, percentile, type EngineId } from "@/lib/engines"

export const dynamic = "force-dynamic"
export const maxDuration = 120

const MAX_USERS = Number(process.env.RACE_MAX_USERS ?? 32)
const DAYS = [7, 30, 90]

interface Bucket { lat: number[]; errors: number }

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const users = Math.min(MAX_USERS, Math.max(1, Number(body.users) || 16))
  const seconds = Math.min(60, Math.max(5, Number(body.seconds) || 20))
  const engines: EngineId[] = (Array.isArray(body.engines) ? body.engines : ["std", "iwh"]).filter(isEngineId).slice(0, 3)
  if (!engines.length) return Response.json({ error: "no engines" }, { status: 400 })

  const enc = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(JSON.stringify(o) + "\n"))
      const startAt = Date.now()
      const deadline = startAt + seconds * 1000
      const all: Record<string, Bucket> = {}
      let tick: Record<string, Bucket> = {}
      for (const id of engines) { all[id] = { lat: [], errors: 0 }; tick[id] = { lat: [], errors: 0 } }
      let lastError: string | null = null

      const worker = async (id: EngineId) => {
        const e = ENGINES[id]
        while (Date.now() < deadline) {
          const panel = PANELS[Math.floor(Math.random() * PANELS.length)]
          const merchant = 1 + Math.floor(Math.random() * 5000)
          const days = DAYS[Math.floor(Math.random() * DAYS.length)]
          const s = Date.now()
          try {
            await querySnowflake(panelSql(panel, e), { warehouse: e.warehouse, binds: [merchant, days] })
            const ms = Date.now() - s
            all[id].lat.push(ms); tick[id].lat.push(ms)
          } catch (err) {
            all[id].errors++; tick[id].errors++
            lastError = err instanceof Error ? err.message : String(err)
          }
        }
      }

      send({ type: "start", users, seconds, engines })
      const timer = setInterval(() => {
        const t = Math.round((Date.now() - startAt) / 1000)
        const snap: Record<string, unknown> = {}
        for (const id of engines) {
          snap[id] = {
            qps: tick[id].lat.length,
            p50: percentile(tick[id].lat, 50),
            p95: percentile(tick[id].lat, 95),
            errors: tick[id].errors,
            total: all[id].lat.length,
          }
          tick[id] = { lat: [], errors: 0 }
        }
        send({ type: "tick", t, engines: snap })
      }, 1000)

      await Promise.all(engines.flatMap((id) => Array.from({ length: users }, () => worker(id))))
      clearInterval(timer)

      const summary: Record<string, unknown> = {}
      const elapsed = (Date.now() - startAt) / 1000
      for (const id of engines) {
        const l = all[id].lat
        summary[id] = {
          queries: l.length,
          qps: Math.round((l.length / elapsed) * 10) / 10,
          p50: percentile(l, 50),
          p95: percentile(l, 95),
          p99: percentile(l, 99),
          errors: all[id].errors,
        }
      }
      send({ type: "done", elapsed, summary, lastError })
      controller.close()
    },
  })
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } })
}
