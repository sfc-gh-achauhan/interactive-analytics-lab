"use client"

import type { Engine } from "@/lib/engines"
import { cn } from "@/lib/utils"

/** Segmented control for choosing where the portal's queries execute. */
export function EngineSwitch({
  engines,
  value,
  onChange,
}: {
  engines: Engine[]
  value: string
  onChange: (id: string) => void
}) {
  return (
    <div className="inline-flex flex-wrap rounded-lg border border-border bg-card p-1">
      {engines.map((e) => (
        <button
          key={e.id}
          onClick={() => onChange(e.id)}
          className={cn(
            "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors",
            value === e.id ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="h-2 w-2 rounded-full" style={{ background: e.color }} />
          {e.short}
        </button>
      ))}
    </div>
  )
}

/** Small latency pill, coloured by the sub-100ms / sub-second bands customers ask about. */
export function LatencyPill({ ms, className }: { ms?: number; className?: string }) {
  if (ms === undefined) return null
  const tone =
    ms < 150 ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : ms < 600 ? "bg-amber-50 text-amber-700 ring-amber-200" : "bg-rose-50 text-rose-700 ring-rose-200"
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ring-1", tone, className)}>
      {Math.round(ms)} ms
    </span>
  )
}
