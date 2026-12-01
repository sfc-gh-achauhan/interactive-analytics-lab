"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"

export function NavLinks({ items }: { items: { label: string; href: string }[] }) {
  const path = usePathname()
  return (
    <nav className="ml-4 hidden items-center gap-1 md:flex">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          className={cn(
            "rounded-md px-3 py-1.5 text-sm transition-colors",
            path === i.href ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  )
}
