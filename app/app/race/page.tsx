"use client"

import { useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Play, Square } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { CHART_THEME } from "@/components/chart-utils"
import { CREDITS_PER_HOUR } from "@/lib/constants"
import type { Engine } from "@/lib/engines"
import { formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

type Meta = { engines: Engine[]; warehouses: { name: string; type: string; size: string }[] }
type Stat = { queries: number; qps: number; p50: number; p95: number; p99: number; errors: number }
type ServerStat = { queries: number; p50: number; p95: number; compileP50: number; execP50: number; maxQueued: number }

export default function RacePage() {
  const meta = useQuery({ queryKey: ["meta"], queryFn: async () => (await fetch("/api/meta")).json() as Promise<Meta> })
  const engines = meta.data?.engines ?? []
  const [users, setUsers] = useState(4)
  const [seconds, setSeconds] = useState(30)
  const [mode, setMode] = useState<"sequential" | "parallel">("parallel")
  const [picked, setPicked] = useState<string[]>(["std", "iwh"])
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [series, setSeries] = useState<Record<string, any>[]>([])
  const [summary, setSummary] = useState<Record<string, Stat> | null>(null)
  const [server, setServer] = useState<Record<string, ServerStat> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  const sizeOf = (e: Engine) => meta.data?.warehouses.find((w) => w.name === e.warehouse)?.size ?? "X-Small"
  const creditsPerHour = (e: Engine) => {
    const rate = CREDITS_PER_HOUR[sizeOf(e)] ?? CREDITS_PER_HOUR["X-Small"]
    return e.id === "std" ? rate.std : rate.interactive
  }

  async function run() {
    setRunning(true); setSeries([]); setSummary(null); setServer(null); setError(null); setStatus(null)
    const label = (id: string) => engines.find((e) => e.id === id)?.short ?? id
    abort.current = new AbortController()
    try {
      const res = await fetch("/api/race", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ users, seconds, engines: picked, mode }),
        signal: abort.current.signal,
      })
      const reader = res.body!.getReader()
      const dec = new TextDecoder()
      let buf = ""
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
          if (!line.trim()) continue
          const msg = JSON.parse(line)
          if (msg.type === "warmup") {
            setStatus(`Opening ${msg.users * msg.engines.length} connections for ${msg.engines.map(label).join(" + ")}…`)
          } else if (msg.type === "phase") {
            setStatus(`Racing ${msg.engines.map(label).join(" + ")} for ${msg.seconds}s`)
          } else if (msg.type === "tick") {
            // Sequential phases restart at t=1, so merge by t to overlay the engines.
            const patch: Record<string, any> = {}
            for (const [id, s] of Object.entries<any>(msg.engines)) { patch[`${id}_p95`] = s.p95 || null; patch[`${id}_qps`] = s.qps }
            setSeries((xs) => {
              const i = xs.findIndex((r) => r.t === msg.t)
              if (i < 0) return [...xs, { t: msg.t, ...patch }]
              const next = [...xs]; next[i] = { ...next[i], ...patch }; return next
            })
          } else if (msg.type === "done") {
            setSummary(msg.summary)
            setStatus("Reading QUERY_HISTORY for the Snowflake-side numbers…")
            if (msg.lastError) setError(msg.lastError)
          } else if (msg.type === "server") {
            if (msg.engines) setServer(msg.engines)
            setStatus(null)
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message)
    } finally {
      setRunning(false)
      setStatus((s) => (s?.startsWith("Reading") ? null : s))
    }
  }

  const active = engines.filter((e) => picked.includes(e.id))

  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow="Concurrency race"
        title="1,000 merchants log in at 9am. What happens?"
        description="Each simulated user fires the portal's queries back-to-back — random merchant, random date window, random panel. Same SQL on every engine; both warehouses are X-Small."
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-6">
          <Picker label="Concurrent users per engine" options={[4, 8, 16, 32, 64]} value={users} onChange={setUsers} />
          <Picker label="Duration per engine (s)" options={[15, 30, 60, 120]} value={seconds} onChange={setSeconds} />
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Mode</p>
            <div className="inline-flex rounded-lg border border-border p-1">
              {([["sequential", "One at a time"], ["parallel", "Side by side"]] as const).map(([m, l]) => (
                <button key={m} onClick={() => setMode(m)} className={cn("rounded-md px-3 py-1 text-sm", m === mode ? "bg-secondary font-medium" : "text-muted-foreground")}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Engines</p>
            <div className="flex flex-wrap gap-2">
              {engines.map((e) => (
                <button
                  key={e.id}
                  onClick={() => setPicked((p) => (p.includes(e.id) ? p.filter((x) => x !== e.id) : [...p, e.id]))}
                  className={cn("flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm", picked.includes(e.id) ? "border-primary bg-primary/10" : "border-border text-muted-foreground")}
                >
                  <span className="h-2 w-2 rounded-full" style={{ background: e.color }} />
                  {e.short}
                </button>
              ))}
            </div>
          </div>
          <div className="ml-auto">
            {running ? (
              <Button variant="outline" onClick={() => abort.current?.abort()}><Square className="mr-1.5 h-4 w-4" /> Stop</Button>
            ) : (
              <Button onClick={run} disabled={!picked.length}><Play className="mr-1.5 h-4 w-4" /> Start race</Button>
            )}
          </div>
        </div>
      </Card>

      {status && <Card className="border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">{status}</Card>}
      {error && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Last error: {error}</Card>}
      {users >= 32 && (
        <Card className="border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          Throughput mode: at {users} users the app itself becomes a bottleneck, so its latency includes client wait. Compare queries/sec here, and use “Inside Snowflake” for latency.
        </Card>
      )}
      {mode === "parallel" && picked.includes("iwh") && picked.includes("iwh_it") && (
        <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Both interactive engines run on the same warehouse ({active[1]?.warehouse}), so racing them together splits its capacity. Race each against Standard separately for a fair number.
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">p95 latency per second (ms) — lower is better</CardTitle></CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid stroke={CHART_THEME.grid} vertical={false} />
                <XAxis dataKey="t" tick={CHART_THEME.tick} axisLine={false} tickLine={false} unit="s" />
                <YAxis tick={CHART_THEME.tick} axisLine={false} tickLine={false} width={56} />
                <Tooltip />
                <Legend />
                {active.map((e) => (
                  <Line key={e.id} type="monotone" dataKey={`${e.id}_p95`} name={e.short} stroke={e.color} strokeWidth={2.5} dot={false} isAnimationActive={false} connectNulls />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Queries completed per second — higher is better</CardTitle></CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid stroke={CHART_THEME.grid} vertical={false} />
                <XAxis dataKey="t" tick={CHART_THEME.tick} axisLine={false} tickLine={false} unit="s" />
                <YAxis tick={CHART_THEME.tick} axisLine={false} tickLine={false} width={56} />
                <Tooltip />
                <Legend />
                {active.map((e) => (
                  <Line key={e.id} type="monotone" dataKey={`${e.id}_qps`} name={e.short} stroke={e.color} strokeWidth={2.5} dot={false} isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {active.map((e) => {
          const s = summary?.[e.id]
          const cph = creditsPerHour(e)
          const perMillion = s && s.qps > 0 ? (cph / (s.qps * 3600)) * 1_000_000 : null
          return (
            <Card key={e.id} className="p-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: e.color }} />
                {e.label}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-y-3 text-sm">
                <Metric label="Throughput" value={s ? `${formatNumber(s.qps, 1)} q/s` : "—"} big />
                <Metric label="p95" value={s ? `${s.p95} ms` : "—"} big />
                <Metric label="p50" value={s ? `${s.p50} ms` : "—"} />
                <Metric label="p99" value={s ? `${s.p99} ms` : "—"} />
                <Metric label="Credits / hour" value={`${cph}`} />
                <Metric label="Credits per 1M queries" value={perMillion ? formatNumber(perMillion, 2) : "—"} />
              </div>
              {s && s.errors > 0 && <p className="mt-2 text-xs text-rose-700">{s.errors} errors</p>}
              {server?.[e.id] && (
                <div className="mt-4 border-t pt-3">
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Inside Snowflake (QUERY_HISTORY)</p>
                  <div className="mt-2 grid grid-cols-2 gap-y-2 text-sm">
                    <Metric label="p50 / p95" value={`${server[e.id].p50} / ${server[e.id].p95} ms`} />
                    <Metric label="Compile / exec p50" value={`${server[e.id].compileP50} / ${server[e.id].execP50} ms`} />
                    <Metric label="Max queued" value={`${server[e.id].maxQueued} ms`} />
                    <Metric label="Queries seen" value={formatNumber(server[e.id].queries, 0)} />
                  </div>
                </div>
              )}
            </Card>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Latency is measured in the app (app → Snowflake → app), the way an API consumer experiences it; &quot;Inside Snowflake&quot; is the same queries&apos; time in QUERY_HISTORY,
        without the app&apos;s network and client overhead. &quot;One at a time&quot; gives each engine the app&apos;s full client capacity; &quot;Side by side&quot; makes them share it. Result cache is disabled. Credit rates: Snowflake Service
        Consumption Table (standard Gen1 vs interactive, AWS). A standard warehouse would need more clusters (multi-cluster) to keep up — each one billed at the full rate.
      </p>
    </main>
  )
}

function Picker({ label, options, value, onChange }: { label: string; options: number[]; value: number; onChange: (v: number) => void }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="inline-flex rounded-lg border border-border p-1">
        {options.map((o) => (
          <button key={o} onClick={() => onChange(o)} className={cn("rounded-md px-3 py-1 text-sm tabular-nums", o === value ? "bg-secondary font-medium" : "text-muted-foreground")}>
            {o}
          </button>
        ))}
      </div>
    </div>
  )
}

function Metric({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("font-semibold tabular-nums", big ? "text-2xl" : "text-base")}>{value}</p>
    </div>
  )
}
