import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export type Breakpoint = "sm" | "md" | "lg" | "xl";

/** Full class names so Tailwind can see them. */
const HIDE_BELOW: Record<Breakpoint, string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
};

export interface Column<Row> {
  key: string;
  header: string;
  /** Optional custom header content (e.g. a sort link); `header` stays the accessible text. */
  headerContent?: ReactNode;
  className?: string;
  render: (row: Row) => ReactNode;
  /** Low-priority column: hidden on screens narrower than this breakpoint. */
  hideBelow?: Breakpoint;
}

interface DataTableProps<Row> {
  columns: Column<Row>[];
  rows: Row[];
  /** Rendered inside the card when there are no rows. */
  empty: ReactNode;
  rowKey: (row: Row) => string;
}

/**
 * Container width below which rows become stacked cards, by column count
 * (classes .stack-N in app/globals.css). More columns need more room.
 */
export function stackClassForColumns(count: number): string {
  if (count <= 4) return "stack-480";
  if (count <= 6) return "stack-640";
  if (count <= 8) return "stack-800";
  if (count <= 9) return "stack-960";
  return "stack-1120";
}

/** A flat table: every row renders every column; cells are never merged across rows. */
export function DataTable<Row>({ columns, rows, empty, rowKey }: DataTableProps<Row>) {
  if (rows.length === 0) {
    return <>{empty}</>;
  }

  return (
    // Never scrolls sideways: cells wrap to fit, and on phones each row becomes
    // a stacked card labelled by column (see .fit-table in app/globals.css).
    <div className="fit-wrap">
      <table className={cn("fit-table text-left text-xs sm:text-sm", stackClassForColumns(columns.length))}>
        <thead>
          <tr className="border-b border-border bg-white/[0.02]">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn(
                  "px-2.5 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted sm:px-3 xl:px-4",
                  column.hideBelow && HIDE_BELOW[column.hideBelow],
                  column.className
                )}
              >
                {column.headerContent ?? column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => {
            return (
              <tr key={rowKey(row)} className="transition-colors hover:bg-white/[0.02]">
                {columns.map((column) => {
                  return (
                    <td
                      key={column.key}
                      data-label={column.key === "select" ? undefined : column.header}
                      className={cn(
                        "break-words px-2.5 py-3 align-middle text-foreground sm:px-3 xl:px-4",
                        column.hideBelow && HIDE_BELOW[column.hideBelow],
                        column.className
                      )}
                    >
                      {column.render(row)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
