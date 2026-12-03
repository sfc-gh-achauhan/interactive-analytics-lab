/**
 * One race worker thread: its own event loop and its own Snowflake connection pool,
 * so the client-side CPU work (TLS, request building, result parsing) of a race is
 * spread over the container's cores instead of one JavaScript thread.
 *
 * Messages from /api/race (tagged with runId so concurrent races don't mix):
 *   { type: "warmup", runId, jobs }       -> { type: "ready", runId }
 *   { type: "go", runId, jobs, deadline } -> { type: "batch", runId, batches }* then { type: "end", runId }
 */
import { parentPort } from "node:worker_threads"
import { runLoad, warmup, type Job } from "./race-load"

type Msg =
  | { type: "warmup"; runId: string; jobs: Job[] }
  | { type: "go"; runId: string; jobs: Job[]; deadline: number }

parentPort!.on("message", async (m: Msg) => {
  try {
    if (m.type === "warmup") {
      await warmup(m.jobs)
      parentPort!.postMessage({ type: "ready", runId: m.runId })
    } else if (m.type === "go") {
      await runLoad(m.jobs, m.deadline, (batches) => parentPort!.postMessage({ type: "batch", runId: m.runId, batches }))
      parentPort!.postMessage({ type: "end", runId: m.runId })
    }
  } catch (err) {
    parentPort!.postMessage({ type: "fail", runId: m.runId, error: err instanceof Error ? err.message : String(err) })
  }
})
