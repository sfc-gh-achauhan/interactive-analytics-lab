/**
 * GET /api/runtime  — how much CPU this container really has (no Snowflake calls).
 *
 * os.cpus() inside a container usually reports the HOST's cores, so this also reads
 * the cgroup CPU quota and, with ?probe=1, times the same busy loop on 1, 2 and 4
 * worker threads. If 2 threads take ~2x as long as 1, there is effectively one core.
 */
import os from "node:os"
import { readFile } from "node:fs/promises"
import { Worker } from "node:worker_threads"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function read(path: string): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).trim()
  } catch {
    return null
  }
}

async function cgroupCpu() {
  // cgroup v2: "max 100000" (unlimited) or "<quota> <period>"
  const v2 = await read("/sys/fs/cgroup/cpu.max")
  if (v2) {
    const [quota, period] = v2.split(/\s+/)
    return { source: "cgroup v2 cpu.max", raw: v2, cores: quota === "max" ? null : Number(quota) / Number(period) }
  }
  const quota = await read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us")
  const period = await read("/sys/fs/cgroup/cpu/cpu.cfs_period_us")
  if (quota && period) {
    return { source: "cgroup v1 cfs", raw: `${quota} ${period}`, cores: Number(quota) < 0 ? null : Number(quota) / Number(period) }
  }
  return { source: "unavailable", raw: null, cores: null }
}

async function cgroupMemoryBytes(): Promise<number | null> {
  const v = (await read("/sys/fs/cgroup/memory.max")) ?? (await read("/sys/fs/cgroup/memory/memory.limit_in_bytes"))
  return v && /^\d+$/.test(v) ? Number(v) : null
}

const SPIN = `
const { parentPort, workerData } = require("node:worker_threads")
let x = 0
for (let i = 0; i < workerData; i++) x = (x * 31 + i) % 1000003
parentPort.postMessage(x)
`

function spin(iterations: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const w = new Worker(SPIN, { eval: true, workerData: iterations })
    w.once("message", () => resolve())
    w.once("error", reject)
  })
}

/** Wall time to run `threads` identical CPU-bound workers at once. */
async function probe(threads: number, iterations: number): Promise<number> {
  const t0 = performance.now()
  await Promise.all(Array.from({ length: threads }, () => spin(iterations)))
  return Math.round(performance.now() - t0)
}

export async function GET(req: Request) {
  const [cpu, mem] = await Promise.all([cgroupCpu(), cgroupMemoryBytes()])
  const body: Record<string, unknown> = {
    node: process.version,
    osCpus: os.cpus().length,
    availableParallelism: os.availableParallelism(),
    cgroupCpu: cpu,
    cgroupMemoryMB: mem === null ? null : Math.round(mem / 2 ** 20),
    loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
    uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE ?? "4 (default)",
    // Confirms app.yml environment_variables reached the container.
    env: Object.fromEntries(
      ["SNOWFLAKE_POOL_MAX", "SNOWFLAKE_SDK_QUIET", "SNOWFLAKE_DISABLE_RESULT_CACHE", "RACE_THREADS", "RACE_MAX_USERS", "RACE_MAX_SECONDS"]
        .map((k) => [k, process.env[k] ?? null]),
    ),
  }

  if (new URL(req.url).searchParams.get("probe") === "1") {
    const iterations = 150_000_000
    await probe(1, 5_000_000) // warm up worker startup + JIT
    const ms: Record<string, number> = {}
    for (const n of [1, 2, 4]) ms[`${n}_threads_ms`] = await probe(n, iterations)
    body.probe = {
      ...ms,
      // ~1.0 = threads ran in parallel; ~N = they took turns on one core
      slowdown_2_threads: Math.round((ms["2_threads_ms"] / ms["1_threads_ms"]) * 100) / 100,
      slowdown_4_threads: Math.round((ms["4_threads_ms"] / ms["1_threads_ms"]) * 100) / 100,
      effective_cores_estimate: Math.round(((4 * ms["1_threads_ms"]) / ms["4_threads_ms"]) * 10) / 10,
    }
  }
  return Response.json(body)
}
