import type { OwnerBookingItem } from "@/components/owner/owner-booking-card";
import {
  addDaysToDateString,
  doDateRangesOverlap,
  extractDateString,
  getTodayInManila,
  isStayingNowInManila,
} from "@/lib/manila-date";

export type BookingSource = "Online" | "Walk-in" | "Facebook" | "Other";

export type HostBookingStatusFilter =
  | "all"
  | "pending"
  | "accepted"
  | "checked_in"
  | "completed"
  | "cancelled"
  | "declined";

export interface OfflineBookingRecord {
  id: string;
  room_id: string;
  room_name: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string;
  event_type: string;
  created_at: string;
  guest_name: string;
  guest_phone: string;
  amount_paid: string;
  notes: string;
  source: Exclude<BookingSource, "Online">;
}

export interface UnifiedHostBooking {
  id: string;
  kind: "online" | "offline";
  source: BookingSource;
  guestName: string;
  guestPhone: string;
  roomId: string;
  roomName: string;
  checkInDate: string;
  checkOutDate: string;
  guestCount: number | null;
  referenceCode: string;
  shortId: string;
  status: "pending" | "accepted" | "declined" | "cancelled" | "completed";
  isStayingNow: boolean;
  createdAt: string;
  onlineBooking?: OwnerBookingItem;
  offlineBooking?: OfflineBookingRecord;
}

export interface RawCalendarEventRow {
  id: string;
  room_id: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string;
  event_type: string;
  created_at: string;
  rooms?: { name: string } | { name: string }[] | null;
}

/**
 * Formats the display booking reference for an online booking (matches QR boarding pass).
 */
export function formatOnlineBookingRef(bookingId: string): string {
  return `PANAW-${(bookingId || "").slice(0, 4).toUpperCase()}`;
}

/**
 * Normalizes an online booking into the unified host list shape.
 */
export function toUnifiedOnlineBooking(
  booking: OwnerBookingItem,
  todayManila: string = getTodayInManila()
): UnifiedHostBooking {
  const checkInDate = extractDateString(booking.check_in_date);
  const checkOutDate = extractDateString(booking.check_out_date);

  return {
    id: booking.id,
    kind: "online",
    source: "Online",
    guestName: booking.tourist_name || "Tourist Guest",
    guestPhone: booking.tourist_phone || "",
    roomId: booking.room_id,
    roomName: booking.room_name || "Room",
    checkInDate,
    checkOutDate,
    guestCount: booking.guest_count,
    referenceCode: formatOnlineBookingRef(booking.id),
    shortId: `#${booking.id.slice(0, 8)}`,
    status: booking.status,
    isStayingNow: isStayingNowInManila(
      booking.status,
      checkInDate,
      checkOutDate,
      todayManila
    ),
    createdAt: booking.created_at || "",
    onlineBooking: booking,
  };
}

/**
 * Parses a legacy `calendar_events` row with `event_type = 'offline_booking'`
 * into a structured read-only walk-in / Facebook booking record.
 */
export function parseOfflineCalendarEvent(
  row: RawCalendarEventRow,
  todayManila: string = getTodayInManila()
): UnifiedHostBooking {
  const rawTitle = (row.title || "").trim();
  const rawDesc = (row.description || "").trim();

  // Detect booking source from title/description hints
  let source: Exclude<BookingSource, "Online"> = "Walk-in";
  if (/^(fb|facebook)\s*:/i.test(rawTitle) || /\bsource\s*:\s*facebook\b/i.test(rawDesc)) {
    source = "Facebook";
  } else if (/^other\s*:/i.test(rawTitle) || /\bsource\s*:\s*other\b/i.test(rawDesc)) {
    source = "Other";
  }

  // Extract clean guest name (strip "Walk-in: " / "Facebook: " / "FB: " / "Other: " prefix)
  const guestName =
    rawTitle.replace(/^(walk-?in|facebook|fb|other)\s*:\s*/i, "").trim() ||
    "Walk-in Guest";

  // Extract structured segments from "Contact: ... | Cash Collected: PHP ... | Notes: ..."
  let guestPhone = "";
  let amountPaid = "";
  const extraNotes: string[] = [];

  if (rawDesc && rawDesc.toLowerCase() !== "walk-in guest") {
    const segments = rawDesc.split("|").map((s) => s.trim()).filter(Boolean);
    for (const seg of segments) {
      if (/^contact\s*:/i.test(seg)) {
        guestPhone = seg.replace(/^contact\s*:/i, "").trim();
      } else if (/^cash collected\s*:/i.test(seg)) {
        amountPaid = seg.replace(/^cash collected\s*:\s*(php\s*)?/i, "").trim();
      } else if (/^notes\s*:/i.test(seg)) {
        const noteText = seg.replace(/^notes\s*:/i, "").trim();
        if (noteText) extraNotes.push(noteText);
      } else {
        extraNotes.push(seg);
      }
    }
  }

  const roomObj = Array.isArray(row.rooms) ? row.rooms[0] : row.rooms;
  const roomName = roomObj?.name || "Room";
  const checkInDate = extractDateString(row.start_date);
  const checkOutDate = extractDateString(row.end_date);

  // Past offline bookings show as Checked-out ("completed"); current/upcoming show as Confirmed ("accepted")
  const status: "accepted" | "completed" =
    checkOutDate && checkOutDate <= todayManila ? "completed" : "accepted";

  const offlineRecord: OfflineBookingRecord = {
    id: row.id,
    room_id: row.room_id,
    room_name: roomName,
    title: rawTitle,
    description: row.description,
    start_date: checkInDate,
    end_date: checkOutDate,
    event_type: row.event_type,
    created_at: row.created_at,
    guest_name: guestName,
    guest_phone: guestPhone,
    amount_paid: amountPaid,
    notes: extraNotes.join(" • "),
    source,
  };

  return {
    id: `offline-${row.id}`,
    kind: "offline",
    source,
    guestName,
    guestPhone,
    roomId: row.room_id,
    roomName,
    checkInDate,
    checkOutDate,
    guestCount: null,
    referenceCode: `WALKIN-${row.id.slice(0, 4).toUpperCase()}`,
    shortId: `#${row.id.slice(0, 8)}`,
    status,
    isStayingNow: isStayingNowInManila(
      status,
      checkInDate,
      checkOutDate,
      todayManila
    ),
    createdAt: row.created_at || "",
    offlineBooking: offlineRecord,
  };
}

/**
 * Safe client-side search across guest name, booking reference, phone number,
 * and room name/number. Never throws on empty input or special characters (% ' " _ \).
 */
export function matchesBookingSearch(
  booking: UnifiedHostBooking,
  rawQuery: string
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;

  const queryDigits = query.replace(/\D/g, "");
  const phoneDigits = (booking.guestPhone || "").replace(/\D/g, "");

  const haystacks = [
    booking.guestName,
    booking.roomName,
    booking.referenceCode,
    booking.shortId,
    booking.kind === "online" ? booking.id : booking.offlineBooking?.id || "",
    booking.guestPhone,
  ];

  for (const field of haystacks) {
    if (field && field.toLowerCase().includes(query)) {
      return true;
    }
  }

  // Allow matching phone numbers regardless of spaces/dashes (e.g. "09171234567" vs "0917 123 4567")
  if (queryDigits.length >= 4 && phoneDigits.includes(queryDigits)) {
    return true;
  }

  return false;
}

/**
 * Checks whether a booking matches the selected status filter.
 */
export function matchesBookingStatus(
  booking: UnifiedHostBooking,
  filter: HostBookingStatusFilter
): boolean {
  if (filter === "all") return true;
  if (filter === "checked_in") return booking.isStayingNow;
  return booking.status === filter;
}

/**
 * Checks whether a booking overlaps the chosen date range using strict < and >:
 *   booking.check_in < rangeEnd AND booking.check_out > rangeStart
 *
 * The "To" date is INCLUSIVE so a booking starting on the "To" day is included:
 * - From=A, To=B (A <= B): treated as [A, B + 1 day).
 * - Single date (only From, only To, or From === To): treated as [day, day + 1 day),
 *   so a guest checking out on that day is NOT included as occupying that day.
 * - Reversed range (From > To): swaps gracefully so it never breaks.
 */
export function matchesBookingDateRange(
  booking: UnifiedHostBooking,
  fromDate: string,
  toDate: string
): boolean {
  const start = extractDateString(fromDate);
  const end = extractDateString(toDate);

  if (!start && !end) return true;

  let rangeStart: string;
  let inclusiveEnd: string;

  if (start && end) {
    if (start <= end) {
      rangeStart = start;
      inclusiveEnd = end;
    } else {
      rangeStart = end;
      inclusiveEnd = start;
    }
  } else {
    const singleDay = start || end;
    rangeStart = singleDay;
    inclusiveEnd = singleDay;
  }

  const rangeEnd = addDaysToDateString(inclusiveEnd, 1);

  return doDateRangesOverlap(
    booking.checkInDate,
    booking.checkOutDate,
    rangeStart,
    rangeEnd
  );
}
