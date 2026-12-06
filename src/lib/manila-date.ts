/**
 * Philippine timezone (Asia/Manila) date helpers and room-occupancy rules.
 *
 * All booking and calendar dates are calendar-date strings ("YYYY-MM-DD").
 * Using pure UTC calendar arithmetic + explicit "Asia/Manila" formatting ensures
 * dates never shift by +/- 1 day regardless of the user's device timezone.
 */

export const MANILA_TIMEZONE = "Asia/Manila";

/**
 * Booking statuses that OCCUPY a room.
 * - pending: blocks the room so two guests can never be promised the same room
 * - accepted: confirmed reservation
 * - completed: checked-out / completed stay (still occupies its historical dates)
 */
export const OCCUPYING_BOOKING_STATUSES = [
  "pending",
  "accepted",
  "completed",
] as const;

/** Booking statuses that do NOT block a room. */
export const NON_OCCUPYING_BOOKING_STATUSES = [
  "cancelled",
  "declined",
] as const;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Returns today's date in Asia/Manila as a "YYYY-MM-DD" string.
 */
export function getTodayInManila(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Extracts a safe "YYYY-MM-DD" string from a date or ISO timestamp.
 * Returns "" if the input is empty or not a valid YYYY-MM-DD prefix.
 */
export function extractDateString(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim().slice(0, 10);
  return DATE_ONLY_REGEX.test(trimmed) ? trimmed : "";
}

/**
 * Parses a "YYYY-MM-DD" string into numeric year/month/day components.
 */
function parseDateParts(
  dateStr: string
): { year: number; month: number; day: number } | null {
  const clean = extractDateString(dateStr);
  if (!clean) return null;
  const match = DATE_ONLY_REGEX.exec(clean);
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/**
 * Adds (or subtracts) calendar days to a "YYYY-MM-DD" string without timezone drift.
 */
export function addDaysToDateString(dateStr: string, days: number): string {
  const parts = parseDateParts(dateStr);
  if (!parts) return "";
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Returns the number of nights between two "YYYY-MM-DD" dates (minimum 1).
 */
export function countNights(checkIn: string, checkOut: string): number {
  const a = parseDateParts(checkIn);
  const b = parseDateParts(checkOut);
  if (!a || !b) return 1;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  const diff = Math.round((msB - msA) / (1000 * 60 * 60 * 24));
  return Math.max(1, diff);
}

/**
 * Formats a "YYYY-MM-DD" string in Asia/Manila (e.g. "Nov 21, 2026").
 * Uses UTC noon internally so no timezone offset can push the date across midnight.
 */
export function formatManilaDate(
  dateStr: string | null | undefined,
  options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    year: "numeric",
  }
): string {
  const parts = parseDateParts(dateStr ?? "");
  if (!parts) return "—";
  const safeUtcNoon = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0)
  );
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIMEZONE,
    ...options,
  }).format(safeUtcNoon);
}

/**
 * Formats a check-in / check-out range cleanly (e.g. "Nov 21 – Nov 23, 2026").
 */
export function formatManilaDateRange(
  checkIn: string | null | undefined,
  checkOut: string | null | undefined
): string {
  const a = parseDateParts(checkIn ?? "");
  const b = parseDateParts(checkOut ?? "");
  if (!a || !b) {
    return `${formatManilaDate(checkIn)} – ${formatManilaDate(checkOut)}`;
  }

  if (a.year === b.year) {
    const start = formatManilaDate(checkIn, { month: "short", day: "numeric" });
    const end = formatManilaDate(checkOut, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    return `${start} – ${end}`;
  }

  return `${formatManilaDate(checkIn)} – ${formatManilaDate(checkOut)}`;
}

/**
 * Formats an ISO timestamp (e.g. `bookings.created_at` or `calendar_events.created_at`)
 * in Asia/Manila local time as "Dec 6, 2026 · 1:20 PM".
 * Returns "" if the input is missing or not a valid timestamp.
 */
export function formatManilaDateTime(
  isoTimestamp: string | null | undefined
): string {
  if (!isoTimestamp) return "";
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "";

  const datePart = new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);

  const timePart = new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);

  return `${datePart} · ${timePart}`;
}

/**
 * Returns true if the booking status occupies a room.
 * Cancelled and declined bookings do NOT block a room.
 */
export function doesBookingOccupyRoom(status: string | null | undefined): boolean {
  if (!status) return false;
  return (OCCUPYING_BOOKING_STATUSES as readonly string[]).includes(status);
}

/**
 * Strict half-open date-range overlap check:
 *   startA < endB AND endA > startB
 *
 * Strict < and > means a room is FREE again on the same day the previous guest checks out
 * (e.g. [May 1, May 3) and [May 3, May 5) do NOT overlap).
 */
export function doDateRangesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string
): boolean {
  const aStart = extractDateString(startA);
  const aEnd = extractDateString(endA);
  const bStart = extractDateString(startB);
  const bEnd = extractDateString(endB);

  if (!aStart || !aEnd || !bStart || !bEnd) return false;
  return aStart < bEnd && aEnd > bStart;
}

/**
 * Checks whether an accepted/confirmed booking is currently "Checked-in (Staying now)"
 * based on today's date in Asia/Manila: check_in <= today < check_out.
 */
export function isStayingNowInManila(
  status: string,
  checkIn: string,
  checkOut: string,
  todayManila: string = getTodayInManila()
): boolean {
  if (status !== "accepted") return false;
  const start = extractDateString(checkIn);
  const end = extractDateString(checkOut);
  if (!start || !end) return false;
  return start <= todayManila && end > todayManila;
}
