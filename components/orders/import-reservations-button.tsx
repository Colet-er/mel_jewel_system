"use client";

import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Download, FileUp, Info, RotateCcw, Upload, X, XCircle } from "lucide-react";
import {
  findPreviouslyImported,
  importReservationBatch,
  type ImportBatchEntry,
  type ImportOutcome,
  type PreviouslyImported,
} from "@/app/(dashboard)/orders/reserved/actions";
import {
  DEFAULT_IMPORT_PAYMENT_METHOD,
  RESERVATION_IMPORT_HEADERS,
  RESERVATION_IMPORT_OPTIONAL_HEADERS,
  buildReservationsFromRows,
  readImportFile,
  type ImportSheet,
  type ImportedReservation,
  type ReservationImportResult,
} from "@/lib/utils/reservation-import";
import { buildCsv } from "@/lib/utils/csv";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Reservations per server request (the server accepts at most 25). */
const BATCH_SIZE = 20;

export function ImportReservationsButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <FileUp className="h-4 w-4" aria-hidden />
        Import Excel / CSV
      </Button>
      {open ? createPortal(<ImportDialog onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function downloadFile(name: string, csv: string) {
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadTemplate() {
  downloadFile("reservation-import-template.csv", buildCsv([...RESERVATION_IMPORT_HEADERS], []));
}

type RowStatus =
  | { kind: "invalid" }
  | { kind: "ready" }
  | { kind: "previous"; previous: PreviouslyImported }
  | { kind: "created"; orderNumber: string }
  | { kind: "duplicate"; orderNumber: string; deleted: boolean }
  | { kind: "failed"; message: string };

function statusOf(
  row: ImportedReservation,
  outcomes: Record<string, ImportOutcome>,
  previous: Record<string, PreviouslyImported>
): RowStatus {
  if (row.errors.length > 0) return { kind: "invalid" };
  const outcome = outcomes[row.clientKey];
  if (outcome?.status === "created") return { kind: "created", orderNumber: outcome.orderNumber };
  if (outcome?.status === "duplicate") {
    return { kind: "duplicate", orderNumber: outcome.orderNumber, deleted: outcome.deleted };
  }
  if (outcome?.status === "failed") return { kind: "failed", message: outcome.message };
  if (previous[row.clientKey]) return { kind: "previous", previous: previous[row.clientKey] };
  return { kind: "ready" };
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileDetail, setFileDetail] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<ImportSheet[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [previous, setPrevious] = useState<Record<string, PreviouslyImported>>({});
  const [previousNotice, setPreviousNotice] = useState<string | null>(null);
  const [allowAgain, setAllowAgain] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Record<string, ImportOutcome>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [finished, setFinished] = useState(false);
  const busy = progress !== null;

  const parsed: ReservationImportResult | null = useMemo(
    () => (sheets[sheetIndex] ? buildReservationsFromRows(sheets[sheetIndex].rows) : null),
    [sheets, sheetIndex]
  );
  const rows = useMemo(() => parsed?.reservations ?? [], [parsed]);
  const statuses = rows.map((row) => statusOf(row, outcomes, previous));

  const count = (kind: RowStatus["kind"]) => statuses.filter((status) => status.kind === kind).length;
  const toImport = rows.filter((row, i) => {
    const status = statuses[i];
    return status.kind === "ready" || status.kind === "failed" || (status.kind === "previous" && allowAgain.has(row.clientKey));
  });

  async function checkPrevious(result: ReservationImportResult) {
    setPrevious({});
    setPreviousNotice(null);
    const valid = result.reservations.filter((row) => row.errors.length === 0);
    if (valid.length === 0) return;
    try {
      const response = await findPreviouslyImported(
        valid.map((row) => ({ clientKey: row.clientKey, input: row.input, occurrence: row.occurrence }))
      );
      if (response.ok) setPrevious(response.found);
      else setPreviousNotice(response.message);
    } catch {
      setPreviousNotice("Could not check for previously imported reservations. Duplicates are still blocked when importing.");
    }
  }

  function resetResults() {
    setOutcomes({});
    setAllowAgain(new Set());
    setFinished(false);
  }

  async function handleFile(file: File | undefined) {
    resetResults();
    setSheets([]);
    setSheetIndex(0);
    setReadError(null);
    setFileDetail(null);
    setPrevious({});
    if (!file) return;
    setFileName(file.name);

    if (file.size > MAX_FILE_BYTES) {
      setReadError("This file is larger than 5 MB. Split it into smaller files.");
      return;
    }
    try {
      const result = await readImportFile(file.name, new Uint8Array(await file.arrayBuffer()));
      setSheets(result.sheets);
      setFileDetail(result.detail);
      const first = buildReservationsFromRows(result.sheets[0]?.rows ?? []);
      void checkPrevious(first);
    } catch (error) {
      setReadError(error instanceof Error ? error.message : "Could not read this file.");
    }
  }

  function handleSheetChange(index: number) {
    resetResults();
    setSheetIndex(index);
    const next = sheets[index];
    if (next) void checkPrevious(buildReservationsFromRows(next.rows));
  }

  async function handleImport() {
    if (busy || toImport.length === 0) return;
    const entries: ImportBatchEntry[] = toImport.map((row) => ({
      clientKey: row.clientKey,
      input: row.input,
      occurrence: row.occurrence,
      allowDuplicate: Boolean(previous[row.clientKey] && allowAgain.has(row.clientKey)),
    }));
    setProgress({ done: 0, total: entries.length });

    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      const batch = entries.slice(i, i + BATCH_SIZE);
      let results: ImportOutcome[];
      try {
        results = await importReservationBatch(batch);
      } catch {
        // The request failed (network/timeout). Nothing is assumed saved; a
        // retry is safe because each reservation carries its import key.
        results = batch.map((entry) => ({
          clientKey: entry.clientKey,
          status: "failed" as const,
          message: "Connection problem while importing. Use “Retry failed” — reservations already saved will not be duplicated.",
        }));
      }
      const returned = new Set(results.map((result) => result.clientKey));
      for (const entry of batch) {
        if (!returned.has(entry.clientKey)) {
          results.push({ clientKey: entry.clientKey, status: "failed", message: "No result was returned for this reservation. Retry it." });
        }
      }
      setOutcomes((current) => {
        const next = { ...current };
        for (const result of results) next[result.clientKey] = result;
        return next;
      });
      setProgress({ done: Math.min(i + batch.length, entries.length), total: entries.length });
    }

    setProgress(null);
    setFinished(true);
    router.refresh();
  }

  function downloadReport() {
    const lines = rows.map((row, i) => {
      const status = statuses[i];
      const label =
        status.kind === "created"
          ? "Imported"
          : status.kind === "duplicate"
            ? status.deleted
              ? "Skipped – deleted earlier (not added back)"
              : "Skipped – already imported"
            : status.kind === "previous"
              ? status.previous.deleted
                ? "Not imported – deleted earlier"
                : "Not imported – already imported earlier"
              : status.kind === "failed"
                ? "Failed"
                : status.kind === "invalid"
                  ? "Not imported – errors in file"
                  : "Not imported";
      const detail =
        status.kind === "created" || status.kind === "duplicate"
          ? `Order ${status.orderNumber}`
          : status.kind === "previous"
            ? `Order ${status.previous.orderNumber}`
            : status.kind === "failed"
              ? status.message
              : row.errors.join(" | ");
      return [
        row.lines.join(" "),
        row.fbName,
        (row.input.items ?? []).map((item) => `${item.itemName}${item.quantity > 1 ? ` x${item.quantity}` : ""}`).join("; "),
        row.total,
        label,
        detail,
        row.notes.join(" | "),
      ];
    });
    for (const skip of parsed?.skipped ?? []) lines.push([String(skip.line), "", "", "", "Skipped row", skip.reason, ""]);
    downloadFile(
      `import-report-${(fileName ?? "file").replace(/\.[^.]+$/, "")}.csv`,
      buildCsv(["Rows", "FB Name", "Items", "Total", "Result", "Details", "Notes"], lines)
    );
  }

  const created = count("created");
  const duplicates = count("duplicate");
  const failed = count("failed");
  const invalid = count("invalid");
  const previouslyImported = count("previous");
  const skippedRows = parsed?.skipped.length ?? 0;
  const problems = failed + invalid + skippedRows;
  const fileError = readError ?? parsed?.fileError ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 py-6 backdrop-blur-sm sm:p-4 sm:py-8"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-reservations-title"
    >
      <div className="w-full max-w-4xl rounded-2xl border border-white/10 bg-card shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2 id="import-reservations-title" className="text-lg font-semibold text-foreground">
              Import Reservations (Live Selling)
            </h2>
            <p className="mt-1 text-sm text-muted">
              Excel (.xlsx) or CSV. Each item row becomes its own entry. Entries with the same FB Name are combined only on the invoice.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close import"
            className="rounded-lg p-2 text-muted transition-colors hover:bg-elevated hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>

        <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5">
          <div className="flex flex-wrap items-center gap-3">
            <label
              className={cn(
                "inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-white transition-colors hover:bg-primary-hover",
                busy && "pointer-events-none opacity-60"
              )}
            >
              <Upload className="h-4 w-4" aria-hidden />
              Choose file
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xlsm,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                disabled={busy}
                onChange={(event) => void handleFile(event.target.files?.[0])}
              />
            </label>
            <Button variant="secondary" size="md" onClick={downloadTemplate} disabled={busy}>
              <Download className="h-4 w-4" aria-hidden />
              Download template
            </Button>
            {fileName ? (
              <span className="min-w-0 break-all text-sm text-muted">
                {fileName}
                {fileDetail ? <span className="text-muted/70"> · {fileDetail}</span> : null}
              </span>
            ) : null}
          </div>

          {sheets.length > 1 ? (
            <label className="flex flex-wrap items-center gap-2 text-sm text-muted">
              Sheet:
              <select
                value={sheetIndex}
                disabled={busy}
                onChange={(event) => handleSheetChange(Number(event.target.value))}
                className="h-9 rounded-lg border border-white/10 bg-[#262631] px-3 text-sm text-foreground"
              >
                {sheets.map((sheet, index) => (
                  <option key={`${sheet.name}-${index}`} value={index}>
                    {sheet.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <p className="text-xs text-muted">
            Required columns: FB Name, Item Description, Unit Price. Also read: Code, Qty,{" "}
            {["Downpayment", "Order Type", "Order Source", ...RESERVATION_IMPORT_OPTIONAL_HEADERS].join(", ")}. A blank FB Name under a filled one
            (merged cells) belongs to the customer above. Identical rows are kept as separate entries. Downpayments without a Payment Method are recorded as
            &ldquo;{DEFAULT_IMPORT_PAYMENT_METHOD}&rdquo;.
          </p>

          {fileError ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {fileError}
            </p>
          ) : null}

          {parsed && !parsed.fileError && parsed.mapping.length > 0 ? (
            <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-xs">
              <p className="text-muted">
                <span className="font-semibold text-secondary">Columns read</span> (header on row {parsed.headerRow}):{" "}
                {parsed.mapping.map((m) => (m.header.toLowerCase() === m.label.toLowerCase() ? m.label : `${m.label} ← “${m.header}”`)).join(", ")}
              </p>
              {parsed.ignoredColumns.length > 0 ? (
                <p className="flex items-start gap-1.5 text-amber-300">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  Not imported (unknown column{parsed.ignoredColumns.length === 1 ? "" : "s"}): {parsed.ignoredColumns.map((c) => `“${c}”`).join(", ")}. Rename the header if it holds data you need.
                </p>
              ) : null}
              {previousNotice ? <p className="text-amber-300">{previousNotice}</p> : null}
            </div>
          ) : null}

          {rows.length > 0 ? (
            <>
              <SummaryBar
                finished={finished}
                totals={{
                  dataRows: parsed?.dataRowCount ?? 0,
                  reservations: rows.length,
                  created,
                  duplicates,
                  failed,
                  invalid,
                  previouslyImported,
                  skippedRows,
                  ready: toImport.length,
                }}
              />

              {progress ? (
                <div className="space-y-1" role="status">
                  <p className="text-xs text-muted">
                    Importing {progress.done} of {progress.total}… Keep this window open.
                  </p>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-primary transition-[width] duration-300"
                      style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              ) : null}

              <div className="fit-wrap rounded-xl border border-white/10">
                <table className="fit-table stack-640 text-left text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[11px] uppercase tracking-wider text-muted">
                      <th scope="col" className="w-16 px-3 py-2">Rows</th>
                      <th scope="col" className="px-3 py-2">FB Name</th>
                      <th scope="col" className="px-3 py-2">Item</th>
                      <th scope="col" className="px-3 py-2 text-right">Total</th>
                      <th scope="col" className="w-[34%] px-3 py-2">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {rows.map((row, index) => (
                      <tr key={row.clientKey} className="align-top">
                        <td data-label="Rows" className="px-3 py-2 tabular-nums text-muted">{compactLines(row.lines)}</td>
                        <td data-label="FB Name" className="break-words px-3 py-2 font-medium text-sky-300">{row.fbName}</td>
                        <td data-label="Item" className="break-words px-3 py-2 text-secondary">
                          {(row.input.items ?? [])
                            .map((item) => `${item.itemCode ? `[${item.itemCode}] ` : ""}${item.itemName}${item.quantity > 1 ? ` ×${item.quantity}` : ""}`)
                            .join(", ") || "—"}
                          {row.notes.length > 0 ? (
                            <ul className="mt-1 space-y-0.5 text-[11px] text-amber-300/90">
                              {row.notes.map((note) => (
                                <li key={note}>• {note}</li>
                              ))}
                            </ul>
                          ) : null}
                        </td>
                        <td data-label="Total" className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatCurrency(row.total)}</td>
                        <td data-label="Result" className="px-3 py-2">
                          <StatusCell
                            row={row}
                            status={statuses[index]}
                            allowAgain={allowAgain.has(row.clientKey)}
                            disabled={busy}
                            onToggleAllow={(value) =>
                              setAllowAgain((current) => {
                                const next = new Set(current);
                                if (value) next.add(row.clientKey);
                                else next.delete(row.clientKey);
                                return next;
                              })
                            }
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {skippedRows > 0 ? (
                <ul className="space-y-0.5 rounded-lg border border-white/[0.07] px-3 py-2 text-xs text-muted">
                  {parsed?.skipped.map((skip) => (
                    <li key={skip.line}>• {skip.reason}</li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
            <div className="flex flex-wrap gap-2">
              {rows.length > 0 ? (
                <Button variant="secondary" size="sm" onClick={downloadReport} disabled={busy}>
                  <Download className="h-4 w-4" aria-hidden />
                  Download report
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                {finished ? "Done" : "Cancel"}
              </Button>
              <Button onClick={handleImport} disabled={busy || toImport.length === 0 || Boolean(fileError)}>
                {busy ? (
                  "Importing…"
                ) : finished && failed > 0 ? (
                  <>
                    <RotateCcw className="h-4 w-4" aria-hidden />
                    Retry {failed} failed
                  </>
                ) : (
                  `Import ${toImport.length} ${toImport.length === 1 ? "Entry" : "Entries"}`
                )}
              </Button>
            </div>
          </div>
          {finished && problems === 0 && failed === 0 ? null : finished ? (
            <p className="text-xs text-muted">
              Rows with errors were not imported. Fix them in your file and import it again — entries that were already
              imported are recognised and will not be duplicated.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** "2 3 4 7" → "2–4, 7". */
function compactLines(lines: number[]): string {
  const parts: string[] = [];
  let start = lines[0];
  let prev = lines[0];
  for (let i = 1; i <= lines.length; i++) {
    const current = lines[i];
    if (current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}–${prev}`);
    start = current;
    prev = current;
  }
  return parts.join(", ");
}

function StatusCell({
  row,
  status,
  allowAgain,
  disabled,
  onToggleAllow,
}: {
  row: ImportedReservation;
  status: RowStatus;
  allowAgain: boolean;
  disabled: boolean;
  onToggleAllow: (value: boolean) => void;
}) {
  switch (status.kind) {
    case "invalid":
      return (
        <ul className="space-y-0.5 text-danger">
          {row.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      );
    case "ready":
      return <span className="text-secondary">Ready</span>;
    case "previous":
      return (
        <div className="space-y-1 text-amber-300">
          <p>
            {status.previous.deleted
              ? `Imported earlier as order ${status.previous.orderNumber} (${formatDate(status.previous.createdAt)}) and then deleted. It will not be added back.`
              : `Already imported as order ${status.previous.orderNumber} on ${formatDate(status.previous.createdAt)}.`}
          </p>
          <label className="flex items-center gap-1.5 text-xs text-secondary">
            <input
              type="checkbox"
              checked={allowAgain}
              disabled={disabled}
              onChange={(event) => onToggleAllow(event.target.checked)}
            />
            {status.previous.deleted ? "Add it back as a new order" : "Import again as a new order"}
          </label>
        </div>
      );
    case "created":
      return (
        <span className="inline-flex items-center gap-1 text-emerald-400">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
          Imported · {status.orderNumber}
        </span>
      );
    case "duplicate":
      return (
        <span className="text-amber-300">
          {status.deleted
            ? `Skipped — order ${status.orderNumber} was deleted; not added back.`
            : `Skipped — already exists as order ${status.orderNumber}`}
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-start gap-1 text-danger">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {status.message}
        </span>
      );
  }
}

function SummaryBar({
  finished,
  totals,
}: {
  finished: boolean;
  totals: {
    dataRows: number;
    reservations: number;
    created: number;
    duplicates: number;
    failed: number;
    invalid: number;
    previouslyImported: number;
    skippedRows: number;
    ready: number;
  };
}) {
  const notImported = totals.failed + totals.invalid;
  const tone = !finished
    ? "neutral"
    : notImported === 0 && totals.skippedRows === 0
      ? "success"
      : totals.created > 0
        ? "warning"
        : "danger";

  const headline = !finished
    ? `${totals.reservations} entr${totals.reservations === 1 ? "y" : "ies"} found in ${totals.dataRows} row${totals.dataRows === 1 ? "" : "s"} · ${totals.ready} ready to import`
    : tone === "success"
      ? `All done: ${totals.created} imported${totals.duplicates ? `, ${totals.duplicates} already existed` : ""}.`
      : `Import finished with problems: ${totals.created} imported, ${notImported} not imported.`;

  const stats: { label: string; value: number; className: string }[] = [
    { label: "Rows read", value: totals.dataRows, className: "text-foreground" },
    { label: "Entries", value: totals.reservations, className: "text-foreground" },
    { label: "Imported", value: totals.created, className: "text-emerald-400" },
    { label: "Already imported / deleted", value: totals.duplicates + totals.previouslyImported, className: "text-amber-300" },
    { label: "Errors in file", value: totals.invalid, className: "text-danger" },
    { label: "Failed to save", value: totals.failed, className: "text-danger" },
    { label: "Skipped rows", value: totals.skippedRows, className: "text-muted" },
  ];

  return (
    <div
      role="status"
      className={cn(
        "space-y-2 rounded-lg border px-3 py-2.5",
        tone === "success" && "border-emerald-500/30 bg-emerald-500/10",
        tone === "warning" && "border-amber-400/30 bg-amber-400/10",
        tone === "danger" && "border-danger/30 bg-danger/10",
        tone === "neutral" && "border-white/10 bg-white/[0.02]"
      )}
    >
      <p
        className={cn(
          "flex items-center gap-2 text-sm font-semibold",
          tone === "success" ? "text-emerald-400" : tone === "warning" ? "text-amber-300" : tone === "danger" ? "text-danger" : "text-foreground"
        )}
      >
        {tone === "success" ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : tone === "neutral" ? null : <AlertTriangle className="h-4 w-4" aria-hidden />}
        {headline}
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4 lg:grid-cols-7">
        {stats.map((stat) => (
          <div key={stat.label}>
            <dt className="text-muted">{stat.label}</dt>
            <dd className={cn("font-semibold tabular-nums", stat.className)}>{stat.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
