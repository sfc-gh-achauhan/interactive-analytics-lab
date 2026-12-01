import type { Metadata } from "next"
import type React from "react"
import { AppHeader } from "@/components/app-header"
import { QueryProvider } from "@/components/query-provider"
import { APP_TITLE, LOGO_SRC } from "@/lib/constants"
import "./globals.css"

export const metadata: Metadata = {
  title: APP_TITLE,
  description: "Snowflake Interactive Analytics demo — a customer-facing merchant portal on interactive warehouses",
  icons: { icon: LOGO_SRC },
}

// Fixed light theme: this app is projected in demos and labs.
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" style={{ colorScheme: "light" }}>
      <body className="min-h-screen antialiased">
        <QueryProvider>
          <AppHeader />
          {children}
        </QueryProvider>
      </body>
    </html>
  )
}
