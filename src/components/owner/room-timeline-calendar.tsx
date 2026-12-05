"use client";

import * as React from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
} from "lucide-react";
import type { OwnerBookingItem } from "@/components/owner/owner-booking-card";
import {
  addDaysToDateString,
  doDateRangesOverlap,
  doesBookingOccupyRoom,
  extractDateString,
  formatManilaDate,
  formatManilaDateRange,
} from "@/lib/manila-date";
import {
  parseOfflineCalendarEvent,
  type OfflineBookingRecord,
  type RawCalendarEventRow,
} from "@/lib/host-bookings";

const VISIBLE_DAYS = 14;
const DAY_COL_WIDTH_PX = 68;

export interface TimelineRoom {
  id: string;
  name: string;
  max_capacity: number;
  is_active: boolean;
}

export interface TimelineBlockDetail {
  eventId: string;
  roomName: string;
  title: string;
  eventType: string;
  startDate: string;
  endDate: string;
  description: string | null;
}

export interface RoomTimelineCalendarProps {
  rooms: TimelineRoom[];
  onlineBookings: OwnerBookingItem[];
  activeEvents: RawCalendarEventRow[];
  todayManila: string;
  onSelectOnlineBooking: (booking: OwnerBookingItem) => void;
  onSelectOfflineBooking: (booking: OfflineBookingRecord) => void;
  onSelectBlock: (block: TimelineBlockDetail) => void;
  onSelectEmptyCell: (
    roomId: string,
    startDate: string,
    endDate: string
  ) => void;
}

type TimelineBar = {
  id: string;
  roomId: string;
  label: string;
  sublabel: string;
  startCol: number;
  spanCols: number;
  continuesLeft: boolean;
  continuesRight: boolean;
  colorClass: string;
  fullTitle: string;
  onClick: () => void;
};

/** Exact calendar-day difference between two YYYY-MM-DD strings (b - a). */
function diffCalendarDays(startDate: string, endDate: string): number {
  const [y1, m1, d1] = startDate.split("-").map(Number);
  const [y2, m2, d2] = endDate.split("-").map(Number);
  const ms1 = Date.UTC(y1, m1 - 1, d1);
  const ms2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((ms2 - ms1) / (1000 * 60 * 60 * 24));
}

export function RoomTimelineCalendar({
  rooms,
  onlineBookings,
  activeEvents,
  todayManila,
  onSelectOnlineBooking,
  onSelectOfflineBooking,
  onSelectBlock,
  onSelectEmptyCell,
}: RoomTimelineCalendarProps) {
  const [windowStart, setWindowStart] = React.useState(todayManila);

  // Build the 14 visible calendar dates and exclusive windowEnd
  const windowDates = React.useMemo(() => {
    const arr: string[] = [];
    for (let i = 0; i < VISIBLE_DAYS; i++) {
      arr.push(addDaysToDateString(windowStart, i));
    }
    return arr;
  }, [windowStart]);

  const windowEnd = React.useMemo(
    () => addDaysToDateString(windowStart, VISIBLE_DAYS),
    [windowStart]
  );

  // Pre-compute room name lookup for O(1) access
  const roomNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rooms) {
      map.set(r.id, r.name);
    }
    return map;
  }, [rooms]);

  // Pre-index visible bars per room in O(rooms + bookings + events)
  const barsByRoom = React.useMemo(() => {
    const map = new Map<string, TimelineBar[]>();
    for (const r of rooms) {
      map.set(r.id, []);
    }

    const pushBar = (
      roomId: string,
      startDate: string,
      endDate: string,
      barInfo: Omit<
        TimelineBar,
        "roomId" | "startCol" | "spanCols" | "continuesLeft" | "continuesRight"
      >
    ) => {
      const list = map.get(roomId);
      if (!list) return;
      if (!doDateRangesOverlap(startDate, endDate, windowStart, windowEnd)) {
        return;
      }

      const continuesLeft = startDate < windowStart;
      const continuesRight = endDate > windowEnd;
      const clampedStart = continuesLeft ? windowStart : startDate;
      const clampedEnd = continuesRight ? windowEnd : endDate;

      const startCol = Math.max(0, diffCalendarDays(windowStart, clampedStart));
      const endCol = Math.min(
        VISIBLE_DAYS,
        diffCalendarDays(windowStart, clampedEnd)
      );
      const spanCols = endCol - startCol;
      if (spanCols <= 0) return;

      list.push({
        ...barInfo,
        roomId,
        startCol,
        spanCols,
        continuesLeft,
        continuesRight,
      });
    };

    // 1. Online bookings (pending, accepted, completed occupy; cancelled/declined ignored)
    for (const b of onlineBookings) {
      if (!doesBookingOccupyRoom(b.status)) continue;
      const start = extractDateString(b.check_in_date);
      const end = extractDateString(b.check_out_date);
      if (!start || !end) continue;

      const guestName = b.tourist_name || "Online Guest";
      const isPending = b.status === "pending";
      const isCompleted = b.status === "completed";
      const colorClass = isPending
        ? "bg-amber-100 text-amber-950 border border-amber-300 hover:bg-amber-200/90"
        : isCompleted
          ? "bg-neutral-200 text-neutral-700 border border-neutral-300 hover:bg-neutral-300/80"
          : "bg-neutral-900 text-white border border-neutral-900 hover:bg-neutral-800";
      const statusText = isPending
        ? "Pending"
        : isCompleted
          ? "Checked-out"
          : "Confirmed";

      pushBar(b.room_id, start, end, {
        id: `online-${b.id}`,
        label: guestName,
        sublabel: isPending ? "Pending" : isCompleted ? "Checked-out" : "Online",
        colorClass,
        fullTitle: `${guestName} (Online • ${statusText}) • ${formatManilaDateRange(
          start,
          end
        )}`,
        onClick: () => onSelectOnlineBooking(b),
      });
    }

    // 2. Active calendar_events (walk-ins/Facebook/Other + maintenance/personal blocks)
    for (const e of activeEvents) {
      if (e.status === "cancelled") continue;
      const start = extractDateString(e.start_date);
      const end = extractDateString(e.end_date);
      if (!start || !end) continue;

      const roomName = roomNameById.get(e.room_id) || "Room";

      if (e.event_type === "offline_booking") {
        const parsed = parseOfflineCalendarEvent(e, todayManila);
        const offline = parsed.offlineBooking!;
        pushBar(e.room_id, start, end, {
          id: `offline-${e.id}`,
          label: offline.guest_name,
          sublabel: offline.source,
          colorClass:
            "bg-emerald-100 text-emerald-950 border border-emerald-300 hover:bg-emerald-200/90",
          fullTitle: `${offline.guest_name} (${offline.source}) • ${formatManilaDateRange(
            start,
            end
          )}`,
          onClick: () => onSelectOfflineBooking(offline),
        });
      } else {
        const reason =
          e.title?.trim() ||
          (e.event_type === "personal" ? "Personal" : "Maintenance");
        pushBar(e.room_id, start, end, {
          id: `block-${e.id}`,
          label: reason,
          sublabel: e.event_type === "personal" ? "Personal" : "Blocked",
          colorClass:
            "bg-red-100 text-red-950 border border-red-300 hover:bg-red-200/90",
          fullTitle: `${reason} (${roomName}) • ${formatManilaDateRange(
            start,
            end
          )}`,
          onClick: () =>
            onSelectBlock({
              eventId: e.id,
              roomName,
              title: reason,
              eventType: e.event_type,
              startDate: start,
              endDate: end,
              description: e.description,
            }),
        });
      }
    }

    return map;
  }, [
    rooms,
    onlineBookings,
    activeEvents,
    windowStart,
    windowEnd,
    roomNameById,
    todayManila,
    onSelectOnlineBooking,
    onSelectOfflineBooking,
    onSelectBlock,
  ]);

  const timelineTrackWidthPx = VISIBLE_DAYS * DAY_COL_WIDTH_PX;
  const visibleEndInclusive = addDaysToDateString(windowStart, VISIBLE_DAYS - 1);

  return (
    <div className="space-y-3">
      {/* Navigation & Date Jump Toolbar */}
      <div className="rounded-2xl border border-neutral-200 bg-white p-3.5 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setWindowStart((prev) => addDaysToDateString(prev, -VISIBLE_DAYS))
            }
            aria-label="Previous 14 days"
            className="h-10 px-3 rounded-xl border border-neutral-200 bg-white text-xs font-semibold text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1 transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Prev</span>
          </button>

          <button
            type="button"
            onClick={() => setWindowStart(todayManila)}
            className={`h-10 px-3.5 rounded-xl border text-xs font-bold transition-colors ${
              windowStart === todayManila
                ? "bg-neutral-900 text-white border-neutral-900"
                : "bg-white text-neutral-800 border-neutral-200 hover:bg-neutral-50"
            }`}
          >
            Today
          </button>

          <button
            type="button"
            onClick={() =>
              setWindowStart((prev) => addDaysToDateString(prev, VISIBLE_DAYS))
            }
            aria-label="Next 14 days"
            className="h-10 px-3 rounded-xl border border-neutral-200 bg-white text-xs font-semibold text-neutral-800 hover:bg-neutral-50 inline-flex items-center gap-1 transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>

          <span className="text-xs font-semibold text-neutral-700 inline-flex items-center gap-1.5 pl-1">
            <CalendarDays className="h-3.5 w-3.5 text-neutral-500" />
            {formatManilaDateRange(windowStart, visibleEndInclusive)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label
            htmlFor="timeline-jump-date"
            className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 shrink-0"
          >
            Jump to
          </label>
          <input
            id="timeline-jump-date"
            type="date"
            value={windowStart}
            onChange={(e) => {
              const next = extractDateString(e.target.value);
              if (next) setWindowStart(next);
            }}
            className="h-10 px-2.5 text-xs sm:text-sm font-medium border border-neutral-200 rounded-xl bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-black"
          />
        </div>
      </div>

      {/* Horizontally Scrollable Timeline Grid */}
      <div className="rounded-2xl border border-neutral-200 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <div style={{ minWidth: `${136 + timelineTrackWidthPx}px` }}>
            {/* Header Row: Sticky Room Label + 14 Date Columns */}
            <div className="flex border-b border-neutral-200 bg-neutral-50">
              <div className="sticky left-0 z-30 w-[136px] sm:w-[164px] shrink-0 bg-neutral-50 border-r border-neutral-200 px-3 py-2.5 flex items-center">
                <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-600">
                  Rooms ({rooms.length})
                </span>
              </div>

              <div
                className="grid shrink-0 divide-x divide-neutral-200/70"
                style={{
                  width: `${timelineTrackWidthPx}px`,
                  gridTemplateColumns: `repeat(${VISIBLE_DAYS}, ${DAY_COL_WIDTH_PX}px)`,
                }}
              >
                {windowDates.map((dateStr) => {
                  const isToday = dateStr === todayManila;
                  const weekday = formatManilaDate(dateStr, {
                    weekday: "short",
                  });
                  const dayMonth = formatManilaDate(dateStr, {
                    month: "short",
                    day: "numeric",
                  });
                  return (
                    <div
                      key={dateStr}
                      className={`py-2 px-1 text-center flex flex-col items-center justify-center ${
                        isToday ? "bg-amber-50" : ""
                      }`}
                    >
                      <span
                        className={`text-[10px] font-bold uppercase ${
                          isToday ? "text-amber-800" : "text-neutral-500"
                        }`}
                      >
                        {isToday ? "Today" : weekday}
                      </span>
                      <span
                        className={`text-xs font-bold mt-0.5 px-1.5 py-0.5 rounded-full ${
                          isToday
                            ? "bg-neutral-900 text-white"
                            : "text-neutral-900"
                        }`}
                      >
                        {dayMonth}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Room Rows */}
            <div className="divide-y divide-neutral-200">
              {rooms.map((room) => {
                const roomBars = barsByRoom.get(room.id) || [];

                // Build quick occupancy set for empty-cell click safety
                const occupiedCols = new Set<number>();
                for (const bar of roomBars) {
                  for (let c = bar.startCol; c < bar.startCol + bar.spanCols; c++) {
                    occupiedCols.add(c);
                  }
                }

                return (
                  <div key={room.id} className="flex items-stretch">
                    {/* Sticky Room Cell */}
                    <div className="sticky left-0 z-20 w-[136px] sm:w-[164px] shrink-0 bg-white border-r border-neutral-200 px-3 py-2.5 flex flex-col justify-center">
                      <p className="text-xs sm:text-sm font-bold text-neutral-900 truncate">
                        {room.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                        <span className="text-[11px] text-neutral-500">
                          Max {room.max_capacity}
                        </span>
                        {!room.is_active && (
                          <span className="text-[10px] font-semibold text-neutral-600 bg-neutral-100 px-1.5 py-0.5 rounded">
                            Hidden online
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 14-Day Track (Background Cells + Overlaid Booking Bars) */}
                    <div
                      className="relative shrink-0 h-[58px]"
                      style={{ width: `${timelineTrackWidthPx}px` }}
                    >
                      {/* Background Day Cells */}
                      <div
                        className="grid h-full divide-x divide-neutral-100"
                        style={{
                          gridTemplateColumns: `repeat(${VISIBLE_DAYS}, ${DAY_COL_WIDTH_PX}px)`,
                        }}
                      >
                        {windowDates.map((dateStr, colIdx) => {
                          const isToday = dateStr === todayManila;
                          const isOccupied = occupiedCols.has(colIdx);

                          if (isOccupied) {
                            return (
                              <div
                                key={dateStr}
                                className={`h-full ${
                                  isToday ? "bg-amber-50/50" : "bg-white"
                                }`}
                              />
                            );
                          }

                          const nextDay = addDaysToDateString(dateStr, 1);
                          return (
                            <button
                              key={dateStr}
                              type="button"
                              onClick={() =>
                                onSelectEmptyCell(room.id, dateStr, nextDay)
                              }
                              aria-label={`Add booking or block for ${room.name} on ${formatManilaDate(
                                dateStr
                              )}`}
                              className={`group h-full w-full flex items-center justify-center transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-black ${
                                isToday
                                  ? "bg-amber-50/50 hover:bg-emerald-50/80"
                                  : "bg-white hover:bg-emerald-50/70"
                              }`}
                            >
                              <Plus className="h-3.5 w-3.5 text-neutral-300 group-hover:text-emerald-700 transition-colors" />
                            </button>
                          );
                        })}
                      </div>

                      {/* Overlaid Booking / Block Bars */}
                      {roomBars.map((bar) => {
                        const leftPx =
                          bar.startCol * DAY_COL_WIDTH_PX +
                          (bar.continuesLeft ? 0 : 2);
                        const widthPx =
                          bar.spanCols * DAY_COL_WIDTH_PX -
                          (bar.continuesLeft ? 0 : 2) -
                          (bar.continuesRight ? 0 : 2);

                        const radiusClass = `${
                          bar.continuesLeft ? "rounded-l-none border-l-0" : "rounded-l-lg"
                        } ${
                          bar.continuesRight
                            ? "rounded-r-none border-r-0"
                            : "rounded-r-lg"
                        }`;

                        return (
                          <button
                            key={bar.id}
                            type="button"
                            onClick={bar.onClick}
                            title={bar.fullTitle}
                            style={{
                              left: `${leftPx}px`,
                              width: `${Math.max(24, widthPx)}px`,
                            }}
                            className={`absolute top-1.5 bottom-1.5 z-10 px-2 text-left flex flex-col justify-center overflow-hidden shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-black ${radiusClass} ${bar.colorClass}`}
                          >
                            <span className="text-[11px] font-bold leading-tight truncate flex items-center gap-0.5">
                              {bar.continuesLeft && (
                                <span aria-hidden="true" className="opacity-70">
                                  ‹
                                </span>
                              )}
                              <span className="truncate">{bar.label}</span>
                              {bar.continuesRight && (
                                <span aria-hidden="true" className="opacity-70 ml-auto">
                                  ›
                                </span>
                              )}
                            </span>
                            {bar.spanCols >= 2 && (
                              <span className="text-[10px] leading-tight opacity-80 truncate">
                                {bar.sublabel}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Legend & Tip */}
        <div className="p-3.5 sm:p-4 border-t border-neutral-100 bg-neutral-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-neutral-700">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-neutral-900 inline-block" />
              <span className="font-medium">Online Confirmed</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-amber-200 border border-amber-400 inline-block" />
              <span className="font-medium">Online Pending</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-neutral-200 border border-neutral-400 inline-block" />
              <span className="font-medium">Checked-out</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-emerald-200 border border-emerald-400 inline-block" />
              <span className="font-medium">Walk-in / Facebook / Other</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-red-200 border border-red-400 inline-block" />
              <span className="font-medium">Maintenance / Personal Block</span>
            </div>
          </div>
          <span className="text-[11px] text-neutral-500">
            Swipe sideways • Tap empty cell to book • Tap bar for details
          </span>
        </div>
      </div>
    </div>
  );
}
