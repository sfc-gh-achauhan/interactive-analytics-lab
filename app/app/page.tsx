"use client"

import { useEffect, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Activity, CreditCard, DollarSign, Shuffle, Users, Zap } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { StatCard, StatCardSkeleton } from "@/components/stat-card"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { EngineSwitch, LatencyPill } from "@/components/engine-switch"
import { CHART_THEME } from "@/components/chart-utils"
import { formatCompact, formatCurrency, formatDateTime, formatPercent } from "@/lib/format"
import type { Engine } from "@/lib/engines"
import { cn } from "@/lib/utils"

type Panel = { rows: Record<string, any>[]; ms: number }
type PortalResponse = { engine: string; totalMs: number; panels: Record<string, Panel>; error?: string }
type Meta = { engines: Engine[]; warehouses: { name: string; type: string; state: string }[]; tables?: { name: string; rows: number }[]; error?: string }

const FEATURED = [1, 42, 250, 1999, 4321]

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error ?? r.statusText)
  return j
}

export default function PortalPage() {
  const [engine, setEngine] = useState("iwh")
  const [merchant, setMerchant] = useState(42)
  const [days, setDays] = useState(30)
  const [log, setLog] = useState<{ engine: string; ms: number }[]>([])

  const meta = useQuery({ queryKey: ["meta"], queryFn: () => getJson<Meta>("/api/meta") })
  const merchants = useQuery({
    queryKey: ["merchants"],
    queryFn: () => getJson<{ merchants: Record<string, any>[] }>("/api/merchants"),
    staleTime: Infinity,
  })
  const portal = useQuery({
    queryKey: ["portal", engine, merchant, days],
    queryFn: () => getJson<PortalResponse>(`/api/portal?engine=${engine}&merchant=${merchant}&days=${days}`),
    staleTime: 0,
    gcTime: 0,
  })

  useEffect(() => {
    if (portal.data && !portal.isFetching) {
      setLog((l) => [...l.slice(-59), { engine: portal.data.engine, ms: portal.data.totalMs }])
    }
  }, [portal.data, portal.isFetching])

  const engines = meta.data?.engines ?? []
  const engineById = useMemo(() => Object.fromEntries(engines.map((e) => [e.id, e])), [engines])
  const m = merchants.data?.merchants.find((x) => x.MERCHANT_ID === merchant)
  const iwh = meta.data?.warehouses.find((w) => w.type === "INTERACTIVE")
  const txnRows = meta.data?.tables?.find((t) => t.name === "TRANSACTIONS")?.rows
  const p = portal.data?.panels
  const k = p?.kpis.rows[0]

  const avgByEngine = engines.map((e) => {
    const xs = log.filter((x) => x.engine === e.id).map((x) => x.ms)
    return { id: e.id, name: e.short, color: e.color, avg: xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0, n: xs.length }
  })

  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow="PayFlow merchant portal · embedded, customer-facing analytics"
        title={m ? m.MERCHANT_NAME : `Merchant #${merchant}`}
        description={
          m ? `${m.CATEGORY} · ${m.REGION} · ${m.TIER} tier · merchant #${merchant}. Every number on this page is a live query against ${txnRows ? formatCompact(txnRows) : "the"} transactions.` : "Loading merchant…"
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {FEATURED.map((id) => (
              <Button key={id} size="sm" variant={id === merchant ? "default" : "outline"} onClick={() => setMerchant(id)}>
                #{id}
              </Button>
            ))}
            <Button size="sm" variant="outline" onClick={() => setMerchant(1 + Math.floor(Math.random() * 5000))}>
              <Shuffle className="mr-1 h-3.5 w-3.5" /> Random
            </Button>
          </div>
        }
      />

      <Card className="p-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Where do these queries run?</p>
            <EngineSwitch engines={engines} value={engine} onChange={setEngine} />
            {iwh && iwh.state !== "STARTED" && (
              <p className="text-xs text-amber-700">
                Interactive warehouse is {iwh.state.toLowerCase()} — it resumes on first query; latency is high until the cache warms (~1 min).
              </p>
            )}
          </div>
          <div className="flex items-center gap-6">
            <div className="inline-flex rounded-lg border border-border p-1">
              {[7, 30, 90].map((d) => (
                <button
                  key={d}
                  onClick={() => setDays(d)}
                  className={cn("rounded-md px-3 py-1 text-sm", d === days ? "bg-secondary font-medium" : "text-muted-foreground")}
                >
                  {d}d
                </button>
              ))}
            </div>
            <div className="text-right">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">Page served in</p>
              <p
                className={cn(
                  "text-3xl font-semibold tabular-nums",
                  portal.isFetching && "opacity-40",
                  (portal.data?.totalMs ?? 0) < 200 ? "text-emerald-600" : (portal.data?.totalMs ?? 0) < 800 ? "text-amber-600" : "text-rose-600",
                )}
              >
                {portal.data ? `${portal.data.totalMs} ms` : "…"}
              </p>
              <p className="text-xs text-muted-foreground">5 queries in parallel · {engineById[engine]?.warehouse}</p>
            </div>
          </div>
        </div>
      </Card>

      {portal.error && (
        <Card className="border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{String((portal.error as Error).message)}</Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {!k ? (
          Array.from({ length: 5 }).map((_, i) => <StatCardSkeleton key={i} />)
        ) : (
          <>
            <StatCard label="Gross volume" value={formatCurrency(k.GROSS_VOLUME)} hint={`Last ${days} days`} icon={DollarSign} />
            <StatCard label="Transactions" value={formatCompact(k.TXNS)} hint="Settled + declined" icon={Activity} />
            <StatCard label="Avg ticket" value={formatCurrency(k.AVG_TICKET)} icon={CreditCard} />
            <StatCard label="Approval rate" value={formatPercent(k.APPROVAL_RATE)} icon={Zap} />
            <StatCard label="Unique customers" value={formatCompact(k.UNIQUE_CUSTOMERS)} hint={<LatencyPill ms={p?.kpis.ms} />} icon={Users} />
          </>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <PanelTitle title="Daily volume" ms={p?.trend.ms} />
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={(p?.trend.rows ?? []).map((r) => ({ d: String(r.TXN_DATE).slice(0, 10), v: Number(r.VOLUME) }))}>
                <CartesianGrid stroke={CHART_THEME.grid} vertical={false} />
                <XAxis dataKey="d" tick={CHART_THEME.tick} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis tick={CHART_THEME.tick} axisLine={false} tickLine={false} width={64} tickFormatter={(v) => formatCompact(v)} />
                <Tooltip formatter={(v) => formatCurrency(v)} />
                <Area dataKey="v" stroke="#29b5e8" fill="#29b5e8" fillOpacity={0.15} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <PanelTitle title="Payment methods" ms={p?.mix.ms} />
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart layout="vertical" data={(p?.mix.rows ?? []).map((r) => ({ m: r.PAYMENT_METHOD, v: Number(r.VOLUME) }))}>
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="m" tick={CHART_THEME.tick} axisLine={false} tickLine={false} width={96} />
                <Tooltip formatter={(v) => formatCurrency(v)} />
                <Bar dataKey="v" fill="#0a2f5a" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <PanelTitle title="Top countries" ms={p?.countries.ms} />
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow><TableHead>Country</TableHead><TableHead className="text-right">Txns</TableHead><TableHead className="text-right">Volume</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {(p?.countries.rows ?? []).map((r) => (
                  <TableRow key={r.COUNTRY}>
                    <TableCell>{r.COUNTRY}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCompact(r.TXNS)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(r.VOLUME)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <PanelTitle title="Recent activity" ms={p?.recent.ms} />
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow><TableHead>Time</TableHead><TableHead>Method</TableHead><TableHead>Channel</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Amount</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {(p?.recent.rows ?? []).slice(0, 8).map((r) => (
                  <TableRow key={r.TXN_ID}>
                    <TableCell className="text-xs tabular-nums">{formatDateTime(r.TXN_TS)}</TableCell>
                    <TableCell>{r.PAYMENT_METHOD}</TableCell>
                    <TableCell>{r.CHANNEL}</TableCell>
                    <TableCell>
                      <span className={cn("text-xs font-medium", r.STATUS === "approved" ? "text-emerald-700" : r.STATUS === "declined" ? "text-rose-700" : "text-amber-700")}>{r.STATUS}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(r.AMOUNT_USD)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Your clicks so far — average page latency by engine</CardTitle>
          <p className="text-sm text-muted-foreground">Flip the switch above and click a few merchants. Same SQL, same data; only the warehouse changes.</p>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          {avgByEngine.map((e) => (
            <div key={e.id} className="rounded-lg border border-border p-4">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span className="h-2 w-2 rounded-full" style={{ background: e.color }} />
                {e.name}
              </div>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{e.n ? `${e.avg} ms` : "—"}</p>
              <p className="text-xs text-muted-foreground">{e.n} page loads</p>
            </div>
          ))}
        </CardContent>
      </Card>
    </main>
  )
}

function PanelTitle({ title, ms }: { title: string; ms?: number }) {
  return (
    <CardHeader className="flex flex-row items-center justify-between pb-2">
      <CardTitle className="text-base">{title}</CardTitle>
      <LatencyPill ms={ms} />
    </CardHeader>
  )
}
