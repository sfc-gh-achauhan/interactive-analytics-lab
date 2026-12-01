/**
 * GET /api/merchants — the merchant directory for the portal's picker (5,000 rows).
 * Cached in memory: it never changes during a demo.
 */
import { querySnowflake } from "@/lib/snowflake"
import { LAB_DB, LAB_SCHEMA, STD_WH } from "@/lib/constants"

export const dynamic = "force-dynamic"

let cache: Record<string, any>[] | null = null

export async function GET() {
  try {
    if (!cache) {
      cache = await querySnowflake(
        `SELECT MERCHANT_ID, MERCHANT_NAME, CATEGORY, REGION, TIER
         FROM ${LAB_DB}.${LAB_SCHEMA}.MERCHANTS ORDER BY MERCHANT_ID`,
        { warehouse: STD_WH },
      )
    }
    return Response.json({ merchants: cache })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 })
  }
}
