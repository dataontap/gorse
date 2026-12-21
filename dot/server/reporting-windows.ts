import type { ReportPeriod } from "@shared/report-registry";

export interface CalendarReportWindow {
  period: ReportPeriod;
  selection: string;
  timezone: string;
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
}

type CalendarParts = { year: number; month: number; day: number; hour?: number; minute?: number; second?: number };

export function assertIanaTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date(0));
    return timezone;
  } catch {
    throw new Error(`Invalid IANA timezone: ${timezone}`);
  }
}

function zonedParts(date: Date, timezone: string): Required<CalendarParts> {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute"), second: value("second") };
}

function localScalar(date: Date, timezone: string): number {
  const observed = zonedParts(date, timezone);
  return Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour, observed.minute, observed.second);
}

// Intl has no direct local→instant operation. Candidate offsets handle ordinary
// and repeated local times. The bounded fallback picks the first real instant
// after a nonexistent wall-clock boundary (for example Santiago's midnight
// spring-forward) instead of oscillating into the preceding calendar day.
export function localCalendarInstant(parts: CalendarParts, timezone: string): Date {
  assertIanaTimezone(timezone);
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  const exactCandidates = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 6) {
    const sample = target + hours * 60 * 60 * 1000;
    const offset = localScalar(new Date(sample), timezone) - sample;
    const candidate = target - offset;
    if (localScalar(new Date(candidate), timezone) === target) exactCandidates.add(candidate);
  }
  if (exactCandidates.size) return new Date(Math.min(...exactCandidates));

  const searchStart = target - 48 * 60 * 60 * 1000;
  const searchEnd = target + 48 * 60 * 60 * 1000;
  const step = 5 * 60 * 1000;
  let previous = searchStart;
  for (let candidate = searchStart; candidate <= searchEnd; candidate += step) {
    if (localScalar(new Date(candidate), timezone) >= target) {
      for (let instant = previous; instant <= candidate; instant += 1000) {
        if (localScalar(new Date(instant), timezone) >= target) return new Date(instant);
      }
    }
    previous = candidate;
  }
  throw new Error(`Calendar boundary does not exist in timezone ${timezone}`);
}

function parseSelection(period: ReportPeriod, selection: string): CalendarParts {
  const pattern = period === "day" ? /^(\d{4})-(\d{2})-(\d{2})$/ : period === "month" ? /^(\d{4})-(\d{2})$/ : /^(\d{4})$/;
  const match = pattern.exec(selection);
  if (!match) throw new Error(`selection must be ${period === "day" ? "YYYY-MM-DD" : period === "month" ? "YYYY-MM" : "YYYY"}`);
  const year = Number(match[1]);
  const month = Number(match[2] ?? 1);
  const day = Number(match[3] ?? 1);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (year < 1970 || year > 9999 || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error("selection is not a valid calendar date");
  }
  return { year, month, day };
}

function shift(parts: CalendarParts, period: ReportPeriod, amount: number): CalendarParts {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (period === "day") date.setUTCDate(date.getUTCDate() + amount);
  else if (period === "month") date.setUTCMonth(date.getUTCMonth() + amount);
  else date.setUTCFullYear(date.getUTCFullYear() + amount);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function buildCalendarReportWindow(period: ReportPeriod, selection: string, timezone: string): CalendarReportWindow {
  const startParts = parseSelection(period, selection);
  assertIanaTimezone(timezone);
  const endParts = shift(startParts, period, 1);
  const previousParts = shift(startParts, period, -1);
  return {
    period, selection, timezone,
    start: localCalendarInstant(startParts, timezone),
    end: localCalendarInstant(endParts, timezone),
    previousStart: localCalendarInstant(previousParts, timezone),
    previousEnd: localCalendarInstant(startParts, timezone),
  };
}

export function calendarBucket(date: Date, period: ReportPeriod, timezone: string): string {
  const p = zonedParts(date, timezone);
  const y = String(p.year).padStart(4, "0");
  const m = String(p.month).padStart(2, "0");
  const d = String(p.day).padStart(2, "0");
  if (period === "year") return `${y}-${m}`;
  if (period === "month") return `${y}-${m}-${d}`;
  return `${y}-${m}-${d}T${String(p.hour).padStart(2, "0")}:00`;
}
