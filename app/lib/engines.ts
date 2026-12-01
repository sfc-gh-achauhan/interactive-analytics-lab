import { IWH, LAB_DB, LAB_SCHEMA, STD_WH } from "@/lib/constants"

/**
 * An "engine" is a (warehouse, table) pair. The same SQL runs on each so the
 * only variable is where it executes:
 *   std     standard XS warehouse  over the standard table      (baseline)
 *   iwh     interactive XS warehouse over the SAME standard table (zero-copy)
 *   iwh_it  interactive XS warehouse over the interactive table
 */
export type EngineId = "std" | "iwh" | "iwh_it"

export interface Engine {
  id: EngineId
  label: string
  short: string
  warehouse: string
  txnTable: string
  merchantTable: string
  color: string
}

const fq = (t: string) => `${LAB_DB}.${LAB_SCHEMA}.${t}`

export const ENGINES: Record<EngineId, Engine> = {
  std: {
    id: "std",
    label: "Standard warehouse (XS)",
    short: "Standard",
    warehouse: STD_WH,
    txnTable: fq("TRANSACTIONS"),
    merchantTable: fq("MERCHANTS"),
    color: "#94a3b8",
  },
  iwh: {
    id: "iwh",
    label: "Interactive warehouse (XS) · zero-copy on the same table",
    short: "Interactive · zero-copy",
    warehouse: IWH,
    txnTable: fq("TRANSACTIONS"),
    merchantTable: fq("MERCHANTS"),
    color: "#29b5e8",
  },
  iwh_it: {
    id: "iwh_it",
    label: "Interactive warehouse (XS) · interactive table",
    short: "Interactive · table",
    warehouse: IWH,
    txnTable: fq("TRANSACTIONS_IT"),
    merchantTable: fq("MERCHANTS_IT"),
    color: "#0a2f5a",
  },
}

export function isEngineId(v: unknown): v is EngineId {
  return v === "std" || v === "iwh" || v === "iwh_it"
}

/**
 * The five merchant-portal queries. Every user value is a bind (`?`) — that is
 * both injection-safe and what lets the interactive warehouse reuse one warm
 * compiled plan per query shape.
 */
export type PanelId = "kpis" | "trend" | "mix" | "countries" | "recent"

export function panelSql(panel: PanelId, e: Engine): string {
  const T = e.txnTable
  const where = `MERCHANT_ID = ? AND TXN_DATE BETWEEN DATEADD(day, -?, CURRENT_DATE()) AND CURRENT_DATE()`
  switch (panel) {
    case "kpis":
      return `SELECT COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS GROSS_VOLUME, AVG(AMOUNT_USD) AS AVG_TICKET,
  AVG(IFF(STATUS = 'approved', 1, 0)) AS APPROVAL_RATE, COUNT(DISTINCT CUSTOMER_ID) AS UNIQUE_CUSTOMERS
FROM ${T} WHERE ${where}`
    case "trend":
      return `SELECT TXN_DATE, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME
FROM ${T} WHERE ${where} GROUP BY TXN_DATE ORDER BY TXN_DATE`
    case "mix":
      return `SELECT PAYMENT_METHOD, COUNT(*) AS TXNS, SUM(AMOUNT_USD) AS VOLUME,
  AVG(IFF(STATUS = 'declined', 1, 0)) AS DECLINE_RATE
FROM ${T} WHERE ${where} GROUP BY PAYMENT_METHOD ORDER BY VOLUME DESC`
    case "countries":
      return `SELECT t.COUNTRY, COUNT(*) AS TXNS, SUM(t.AMOUNT_USD) AS VOLUME
FROM ${T} t JOIN ${e.merchantTable} m ON m.MERCHANT_ID = t.MERCHANT_ID
WHERE t.MERCHANT_ID = ? AND t.TXN_DATE BETWEEN DATEADD(day, -?, CURRENT_DATE()) AND CURRENT_DATE()
GROUP BY t.COUNTRY ORDER BY VOLUME DESC LIMIT 8`
    case "recent":
      return `SELECT TXN_ID, TXN_TS, AMOUNT_USD, PAYMENT_METHOD, CHANNEL, STATUS, COUNTRY
FROM ${T} WHERE MERCHANT_ID = ? AND TXN_DATE >= DATEADD(day, -LEAST(?, 3), CURRENT_DATE())
ORDER BY TXN_TS DESC LIMIT 15`
  }
}

export const PANELS: PanelId[] = ["kpis", "trend", "mix", "countries", "recent"]

/** Percentile over an unsorted sample (nearest-rank). */
export function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))
  return s[idx]
}
