/** App title — displayed in the nav header and browser tab */
export const APP_TITLE = "PayFlow · Interactive Analytics Demo"

/** Path to the logo in /public (used in the header and as favicon) */
export const LOGO_SRC = "/icon.svg"

/** Pages listed in the header nav and under "Go to" in the ⌘K palette. */
export const NAV_ITEMS: { label: string; href: string }[] = [
  { label: "Merchant portal", href: "/" },
  { label: "Concurrency race", href: "/race" },
  { label: "Under the hood", href: "/how" },
]

/** No example prompts in this app; the palette hides the group while empty. */
export const EXAMPLE_PROMPTS: string[] = []

/** Lab objects (created by the interactive-analytics-lab skill). Override per account via env. */
export const LAB_DB = process.env.IA_LAB_DB ?? "IA_LAB"
export const LAB_SCHEMA = process.env.IA_LAB_SCHEMA ?? "PAYFLOW"
export const STD_WH = process.env.IA_LAB_STD_WH ?? "IA_LAB_STD_WH"
export const IWH = process.env.IA_LAB_IWH ?? "IA_LAB_IWH"

/** Credits per hour, Snowflake Service Consumption Table (AWS, Nov 2026). */
export const CREDITS_PER_HOUR: Record<string, { std: number; gen2: number; interactive: number }> = {
  "X-Small": { std: 1, gen2: 1.35, interactive: 0.6 },
  Small: { std: 2, gen2: 2.7, interactive: 1.2 },
  Medium: { std: 4, gen2: 5.4, interactive: 2.4 },
  Large: { std: 8, gen2: 10.8, interactive: 4.8 },
}
