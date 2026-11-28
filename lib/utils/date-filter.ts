/**
 * Calendar-day filters. Staff work in Manila time (UTC+8, no DST), so a picked
 * day "2026-11-14" means 2026-11-14 00:00 → 2026-11-15 00:00 Manila time.
 */

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Returns the day when it is a real calendar date in YYYY-MM-DD form, else null. */
export function parseDayParam(raw: string | string[] | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const match = DAY_PATTERN.exec(raw.trim());
  if (!match) return null;
  const [, y, m, d] = match.map(Number) as unknown as [number, number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return raw.trim();
}

/** UTC ISO bounds [start, end) of one Manila calendar day. */
export function manilaDayRange(day: string): { start: string; end: string } {
  const [y, m, d] = day.split("-").map(Number);
  const startMs = Date.UTC(y, m - 1, d) - MANILA_OFFSET_MS;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + 24 * 60 * 60 * 1000).toISOString(),
  };
}

/** Today's date (YYYY-MM-DD) in Manila. */
export function manilaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}
