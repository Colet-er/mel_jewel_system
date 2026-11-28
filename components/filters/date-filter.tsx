"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, X } from "lucide-react";
import { cn } from "@/lib/utils/cn";

interface DateFilterProps {
  /** Selected day (YYYY-MM-DD) or null for all dates. */
  value: string | null;
  /** Query parameter name (default "date"). */
  param?: string;
  label?: string;
  className?: string;
}

/**
 * Calendar date picker bound to a URL query parameter, so server components
 * refilter the data. Works together with the `q` search parameter. Clearing
 * it removes the parameter and shows all dates.
 */
export function DateFilter({ value, param = "date", label = "Reservation date", className }: DateFilterProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function apply(next: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    if (next) params.set(param, next);
    else params.delete(param);
    // Legacy month/year filters no longer apply on pages using the date picker.
    params.delete("month");
    params.delete("year");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <label htmlFor={`${param}-filter`} className="sr-only">
        {label}
      </label>
      <div className="relative">
        <CalendarDays
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
          aria-hidden
        />
        <input
          id={`${param}-filter`}
          type="date"
          value={value ?? ""}
          title={label}
          onChange={(event) => apply(event.target.value || null)}
          className="h-10 w-[11.5rem] rounded-lg border border-white/10 bg-background/55 pl-9 pr-3 text-sm text-foreground [color-scheme:dark] transition-colors hover:border-white/20 focus:border-primary focus:ring-4 focus:ring-primary/10"
        />
      </div>
      {value ? (
        <button
          type="button"
          onClick={() => apply(null)}
          className="inline-flex h-10 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-xs font-medium text-muted transition-colors hover:border-white/20 hover:text-foreground"
          aria-label="Clear date filter and show all dates"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          All dates
        </button>
      ) : null}
    </div>
  );
}
