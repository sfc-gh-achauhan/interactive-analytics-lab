/**
 * The race's load loop, shared by the worker threads (lib/race.worker.ts) and the
 * in-process fallback in /api/race. Pure Node: no next/headers, so it runs in a worker.
 *
 * Each simulated user picks a random merchant, a random 7/30/90-day window and a
 * random panel query, runs it, and repeats until the deadline. Latencies are
 * reported in small batches so the caller can build per-second ticks.
 */
import { querySnowflake } from "./sar-sdk"
import { ENGINES, PANELS, panelSql, type EngineId } from "./engines"

const DAYS = [7, 30, 90]
const FLUSH_MS = 250

export interface Job { id: EngineId; users: number }
export interface Batch { id: EngineId; lat: number[]; errors: number; lastError: string | null }

function randomQuery(id: EngineId) {
  const e = ENGINES[id]
  const panel = PANELS[Math.floor(Math.random() * PANELS.length)]
  const merchant = 1 + Math.floor(Math.random() * 5000)
  const days = DAYS[Math.floor(Math.random() * DAYS.length)]
  return querySnowflake(panelSql(panel, e), { warehouse: e.warehouse, binds: [merchant, days] })
}

/** Open every connection before the clock starts so logins don't count as latency. */
export async function warmup(jobs: Job[]) {
  await Promise.all(jobs.flatMap((j) => Array.from({ length: j.users }, () => randomQuery(j.id).catch(() => {}))))
}

/** Run every job's users until `deadline` (epoch ms), calling `onBatch` every 250 ms. */
export async function runLoad(jobs: Job[], deadline: number, onBatch: (b: Batch[]) => void) {
  const pending: Record<string, Batch> = {}
  const fresh = () => { for (const j of jobs) pending[j.id] = { id: j.id, lat: [], errors: 0, lastError: null } }
  fresh()
  const flush = () => {
    const out = Object.values(pending).filter((b) => b.lat.length || b.errors)
    fresh()
    if (out.length) onBatch(out)
  }
  const timer = setInterval(flush, FLUSH_MS)

  const user = async (id: EngineId) => {
    while (Date.now() < deadline) {
      const s = Date.now()
      try {
        await randomQuery(id)
        pending[id].lat.push(Date.now() - s)
      } catch (err) {
        pending[id].errors++
        pending[id].lastError = err instanceof Error ? err.message : String(err)
      }
    }
  }
  await Promise.all(jobs.flatMap((j) => Array.from({ length: j.users }, () => user(j.id))))
  clearInterval(timer)
  flush()
}
