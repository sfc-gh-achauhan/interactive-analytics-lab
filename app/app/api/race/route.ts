/**
 * POST /api/race  { users, seconds, engines: EngineId[], mode: "sequential" | "parallel", threads? }
 * Simulates `users` concurrent merchants hammering the portal (random merchant,
 * random 7/30/90-day window, random panel query) and streams one NDJSON line per
 * second with throughput and latency percentiles.
 *
 * sequential (default): engines run one after another, so each gets the app's
 *   whole client capacity. parallel: all engines at once, sharing it.
 * After the run it reads QUERY_HISTORY for the same window and reports what the
 * queries cost inside Snowflake, separate from the app's own overhead.
 *
 * The simulated users run on RACE_THREADS worker threads (lib/race.worker.ts), each
 * with its own event loop and connection pool, so the client isn't capped by one
 * JavaScript thread. Side by side, each engine gets its own thread(s). Set
 * RACE_THREADS=0 to run in-process.
 */
import { Worker } from "node:worker_threads"
import { querySnowflake } from "@/lib/snowflake"
import { ENGINES, isEngineId, percentile, type EngineId } from "@/lib/engines"
import { LAB_DB } from "@/lib/constants"
import { runLoad, warmup, type Batch, type Job } from "@/lib/race-load"

export const dynamic = "force-dynamic"
export const maxDuration = 600

const MAX_USERS = Number(process.env.RACE_MAX_USERS ?? 128)
const MAX_SECONDS = Number(process.env.RACE_MAX_SECONDS ?? 120)
const THREADS = Math.max(0, Math.min(8, Number(process.env.RACE_THREADS ?? 2)))

interface Bucket { lat: number[]; errors: number }

// ── worker pool (kept across requests so threads and their connection pools stay warm) ──
let pool: Worker[] | null = null

function workers(): Worker[] {
  if (pool) return pool
  pool = Array.from({ length: THREADS }, () => {
    const w = new Worker(new URL("../../../lib/race.worker.ts", import.meta.url))
    w.on("error", (err) => { console.error("race worker error", err); pool = null })
    w.on("exit", () => { pool = null })
    w.unref()
    return w
  })
  return pool
}

/** Send one message to a worker and resolve on its reply of type `until`, forwarding batches. */
function ask(w: Worker, msg: object & { runId: string }, until: string, onBatch?: (b: Batch[]) => void) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { w.off("message", on); w.off("error", fail); w.off("exit", gone) }
    const fail = (err: Error) => { done(); reject(err) }
    const gone = (code: number) => fail(new Error(`race worker exited (${code})`))
    const on = (m: { type: string; runId: string; batches?: Batch[]; error?: string }) => {
      if (m.runId !== msg.runId) return
      if (m.type === "batch") onBatch?.(m.batches ?? [])
      else if (m.type === until) { done(); resolve() }
      else if (m.type === "fail") fail(new Error(m.error))
    }
    w.on("message", on)
    w.once("error", fail)
    w.once("exit", gone)
    w.postMessage(msg)
  })
}

/** Split `n` users into `k` near-equal shares. */
function split(n: number, k: number): number[] {
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0))
}

/**
 * Which users each thread runs. With no more engines than threads, every engine gets
 * its own thread(s), so engines don't share an event loop. Otherwise each engine's
 * users are spread over all threads.
 */
function plan(ids: EngineId[], users: number, threads: number): Job[][] {
  const out: Job[][] = Array.from({ length: threads }, () => [])
  if (ids.length <= threads) {
    const per = Math.floor(threads / ids.length)
    ids.forEach((id, i) => split(users, per).forEach((u, k) => u && out[i * per + k].push({ id, users: u })))
  } else {
    for (const id of ids) split(users, threads).forEach((u, k) => u && out[k].push({ id, users: u }))
  }
  return out.filter((jobs) => jobs.length)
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

      let threads: Worker[] = []
      try {
        // body.threads (0..RACE_THREADS) lets you A/B the same deploy; 0 = in-process.
        const want = Number.isFinite(Number(body.threads)) ? Math.max(0, Math.min(THREADS, Number(body.threads))) : THREADS
        threads = want ? workers().slice(0, want) : []
      } catch (err) {
        console.error("race workers unavailable, running in-process", err)
      }

      const runPhase = async (ids: EngineId[]) => {
        const runId = Math.random().toString(36).slice(2)
        const jobs = threads.length ? plan(ids, users, threads.length) : [ids.map((id) => ({ id, users }))]

        // Open every connection before the clock starts so logins don't count as latency.
        send({ type: "warmup", engines: ids, users })
        if (threads.length) await Promise.all(jobs.map((j, k) => ask(threads[k], { type: "warmup", runId, jobs: j }, "ready")))
        else await warmup(jobs[0])

        const startAt = Date.now()
        const deadline = startAt + seconds * 1000
        let tick: Record<string, Bucket> = {}
        for (const id of ids) { tick[id] = { lat: [], errors: 0 }; window[id] = { start: startAt, end: deadline } }
        send({ type: "phase", engines: ids, seconds })

        const onBatch = (batches: Batch[]) => {
          for (const b of batches) {
            all[b.id].lat.push(...b.lat); tick[b.id].lat.push(...b.lat)
            all[b.id].errors += b.errors; tick[b.id].errors += b.errors
            if (b.lastError) lastError = b.lastError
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

        try {
          if (threads.length) await Promise.all(jobs.map((j, k) => ask(threads[k], { type: "go", runId, jobs: j, deadline }, "end", onBatch)))
          else await runLoad(jobs[0], deadline, onBatch)
        } finally {
          clearInterval(timer)
          for (const id of ids) window[id].end = Date.now()
        }
      }

      send({ type: "start", users, seconds, engines, mode: sequential ? "sequential" : "parallel", threads: threads.length || 1 })
      try {
        if (sequential) for (const id of engines) await runPhase([id])
        else await runPhase(engines)
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        for (const id of engines) window[id] ??= { start: Date.now(), end: Date.now() }
      }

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
