"use client"

import { useMutation, useQuery } from "@tanstack/react-query"
import { ArrowRight, Loader2, RefreshCw, ShieldCheck } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CREDITS_PER_HOUR } from "@/lib/constants"
import { formatBytes, formatCompact, formatDuration, formatNumber } from "@/lib/format"

type Meta = {
  warehouses: { name: string; type: string; size: string; state: string; minClusters: number; maxClusters: number; autoSuspend: string }[]
  fallbackWarehouse: string | null
  interactiveTables: { name: string; rows: number; bytes: number; clusterBy: string; targetLag: string | null }[]
  tables: { name: string; rows: number; bytes: number }[]
}

const SETUP_SQL = `-- 1. An interactive warehouse (0.6 credits/hr at XS)
CREATE INTERACTIVE WAREHOUSE IA_LAB_IWH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 3600 AUTO_RESUME = TRUE;

-- 2. Point it at the tables you already have (zero-copy, GA Sep 2026)
ALTER WAREHOUSE IA_LAB_IWH ADD TABLES (TRANSACTIONS, MERCHANTS);

-- 3. Anything > 5 s transparently re-runs on a standard warehouse
ALTER WAREHOUSE IA_LAB_IWH SET FALLBACK_WAREHOUSE = IA_LAB_STD_WH;

-- 4. (Optional) max-consistency serving copy, auto-refreshed
CREATE INTERACTIVE TABLE TRANSACTIONS_IT
  CLUSTER BY (MERCHANT_ID, TXN_DATE)
AS SELECT * FROM TRANSACTIONS;

-- The app changes nothing but the warehouse name.`

export default function HowPage() {
  const meta = useQuery({ queryKey: ["meta"], queryFn: async () => (await fetch("/api/meta")).json() as Promise<Meta> })
  const hist = useQuery({ queryKey: ["history"], queryFn: async () => (await fetch("/api/history")).json(), refetchInterval: 15000 })
  const fallback = useMutation({
    mutationFn: async () => {
      const r = await fetch("/api/history", { method: "POST" })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error)
      return j
    },
  })

  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader eyebrow="Under the hood" title="Four statements. No new system." description="What's running behind the portal, live from this account." />

      <div className="grid gap-4 lg:grid-cols-2">
        {(meta.data?.warehouses ?? []).map((w) => {
          const rate = CREDITS_PER_HOUR[w.size] ?? CREDITS_PER_HOUR["X-Small"]
          const cph = w.type === "INTERACTIVE" ? rate.interactive : rate.std
          return (
            <Card key={w.name} className="p-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-sm font-semibold">{w.name}</p>
                <span className={w.type === "INTERACTIVE" ? "rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" : "rounded-full bg-secondary px-2 py-0.5 text-xs font-medium"}>
                  {w.type}
                </span>
              </div>
              <div className="mt-4 grid grid-cols-4 gap-3 text-sm">
                <Kv k="Size" v={w.size} />
                <Kv k="State" v={w.state} />
                <Kv k="Clusters" v={`${w.minClusters}–${w.maxClusters}`} />
                <Kv k="Credits/hr" v={String(cph)} />
              </div>
              {w.type === "INTERACTIVE" && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                  Fallback <ArrowRight className="h-3 w-3" /> <span className="font-mono">{meta.data?.fallbackWarehouse ?? "not set"}</span> · auto-suspend {w.autoSuspend}s (min 3600)
                </p>
              )}
            </Card>
          )
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader className="pb-2"><CardTitle className="text-base">The whole setup</CardTitle></CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{SETUP_SQL}</pre>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2"><CardTitle className="text-base">Tables served</CardTitle></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Table</TableHead><TableHead className="text-right">Rows</TableHead><TableHead className="text-right">Size</TableHead></TableRow></TableHeader>
              <TableBody>
                {(meta.data?.tables ?? []).map((t) => {
                  const it = meta.data?.interactiveTables.find((x) => x.name === t.name)
                  return (
                    <TableRow key={t.name}>
                      <TableCell className="font-mono text-xs">
                        {t.name}
                        {it && <span className="ml-1.5 rounded bg-primary/10 px-1 text-[10px] text-primary">interactive{it.targetLag ? ` · lag ${it.targetLag}` : ""}</span>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatCompact(t.rows)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatBytes(t.bytes)}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <div>
            <CardTitle className="text-base">The 5-second guardrail</CardTitle>
            <p className="text-sm text-muted-foreground">Interactive warehouses cap queries at 5 s so one heavy query can't starve the serving tier. With a fallback set, the client never sees an error.</p>
          </div>
          <Button onClick={() => fallback.mutate()} disabled={fallback.isPending}>
            {fallback.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-1.5 h-4 w-4" />}
            Run a heavy analyst query on the interactive warehouse
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {fallback.isPending && <p className="text-sm text-muted-foreground">Running a full self-join on 100M rows… (~30 s)</p>}
          {fallback.error && <p className="text-sm text-rose-700">{String((fallback.error as Error).message)}</p>}
          {fallback.data && (
            <div className="grid gap-3 sm:grid-cols-4">
              <Kv k="Sent to" v={fallback.data.history?.WAREHOUSE_NAME ?? "IA_LAB_IWH"} />
              <Kv k="Actually executed on" v={`${fallback.data.history?.WAREHOUSE_TYPE ?? "?"} warehouse`} />
              <Kv k="Total time" v={formatDuration(fallback.data.wallMs)} />
              <Kv k="Result" v={formatNumber(fallback.data.result?.CUSTOMER_PAIRS)} />
              <p className="text-xs text-muted-foreground sm:col-span-4">
                QUERY_HISTORY shows WAREHOUSE_NAME = the interactive warehouse but WAREHOUSE_TYPE = STANDARD — that is the transparent retry on the fallback warehouse.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <div>
            <CardTitle className="text-base">Server-side latency from QUERY_HISTORY (this app, last 30 min)</CardTitle>
            <p className="text-sm text-muted-foreground">Compile time is where most of the interactive win comes from: plans for repeated query shapes stay hot.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => hist.refetch()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Refresh</Button>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Warehouse</TableHead><TableHead>Executed as</TableHead><TableHead className="text-right">Queries</TableHead>
                <TableHead className="text-right">p50</TableHead><TableHead className="text-right">p95</TableHead><TableHead className="text-right">Compile p50</TableHead>
                <TableHead className="text-right">Exec p50</TableHead><TableHead className="text-right">Queued (total)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(hist.data?.rows ?? []).map((r: any) => (
                <TableRow key={r.WAREHOUSE_NAME + r.WAREHOUSE_TYPE}>
                  <TableCell className="font-mono text-xs">{r.WAREHOUSE_NAME}</TableCell>
                  <TableCell>{r.WAREHOUSE_TYPE}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(r.QUERIES)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(r.P50_MS)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(r.P95_MS)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(r.COMPILE_P50_MS)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(r.EXEC_P50_MS)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(r.QUEUED_MS)}</TableCell>
                </TableRow>
              ))}
              {hist.data?.error && <TableRow><TableCell colSpan={8} className="text-sm text-rose-700">{hist.data.error}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </main>
  )
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{k}</p>
      <p className="font-medium">{v}</p>
    </div>
  )
}
