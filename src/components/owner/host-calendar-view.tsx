"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  BedDouble,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Phone,
  Plus,
  RefreshCw,
  UserCheck,
  Users,
  Wrench,
  XCircle,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSubmitGuard } from "@/hooks/use-submit-guard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CalendarEventModal } from "@/components/owner/calendar-event-modal";
import {
  OwnerBookingCard,
  type OwnerBookingItem,
} from "@/components/owner/owner-booking-card";
import { OwnerViewPayoutModal } from "@/components/owner/owner-view-payout-modal";
import { useAuth } from "@/hooks/use-auth";
import { useRealtimeBookings } from "@/hooks/use-realtime-bookings";
import { updateBookingStatusAction } from "@/app/actions/booking-actions";
import { cancelHostCalendarEventAction } from "@/app/actions/host-availability-actions";
import { notifyBookingStatusChange } from "@/app/actions/notify-actions";
import {
  addDaysToDateString,
  doDateRangesOverlap,
  doesBookingOccupyRoom,
  extractDateString,
  formatManilaDate,
  formatManilaDateRange,
  getTodayInManila,
} from "@/lib/manila-date";
import {
  formatOnlineBookingRef,
  parseOfflineCalendarEvent,
  type OfflineBookingRecord,
  type RawCalendarEventRow,
} from "@/lib/host-bookings";

export interface HostCalendarViewProps {
  propertyType: "homestay" | "resort";
}

interface HostCalendarBundle {
  propertyId: string;
  rooms: { id: string; name: string; max_capacity?: number }[];
  onlineBookings: OwnerBookingItem[];
  activeEvents: RawCalendarEventRow[];
}

type CalendarChipItem =
  | {
      id: string;
      kind: "online";
      roomName: string;
      label: string;
      shortLabel: string;
      status: OwnerBookingItem["status"];
      startDate: string;
      endDate: string;
      booking: OwnerBookingItem;
    }
  | {
      id: string;
      kind: "offline";
      roomName: string;
      label: string;
      shortLabel: string;
      source: OfflineBookingRecord["source"];
      startDate: string;
      endDate: string;
      booking: OfflineBookingRecord;
    }
  | {
      id: string;
      kind: "block";
      eventId: string;
      roomName: string;
      label: string;
      shortLabel: string;
      eventType: string;
      startDate: string;
      endDate: string;
      description: string | null;
    };

async function fetchHostCalendarBundle(
  userId: string,
  propertyType: "homestay" | "resort"
): Promise<HostCalendarBundle> {
  const supabase = createClient();

  const { data: propData, error: propError } = await supabase
    .from("properties")
    .select("id")
    .eq("owner_id", userId)
    .eq("type", propertyType);

  if (propError) throw propError;

  const propIds = ((propData as { id: string }[] | null) || []).map((p) => p.id);
  if (propIds.length === 0) {
    return { propertyId: "", rooms: [], onlineBookings: [], activeEvents: [] };
  }

  const { data: roomsData, error: roomsError } = await supabase
    .from("rooms")
    .select("id, name, max_capacity")
    .in("property_id", propIds)
    .order("name", { ascending: true });

  if (roomsError) throw roomsError;

  const rooms =
    (roomsData as { id: string; name: string; max_capacity?: number }[] | null) ||
    [];
  const roomIds = rooms.map((r) => r.id);
  if (roomIds.length === 0) {
    return {
      propertyId: propIds[0],
      rooms: [],
      onlineBookings: [],
      activeEvents: [],
    };
  }

  const [bookingsRes, eventsRes] = await Promise.all([
    supabase
      .from("bookings")
      .select(`
        id,
        tourist_id,
        room_id,
        check_in_date,
        check_out_date,
        guest_count,
        total_price,
        downpayment_amount,
        host_payout_amount,
        commission_amount,
        convenience_fee,
        payment_status,
        status,
        payout_status,
        receipt_url,
        created_at,
        notes,
        cancelled_by,
        cancelled_at,
        cancellation_reason,
        refund_total,
        host_refund_amount,
        host_refund_status,
        host_refund_due_at,
        host_refund_receipt_url,
        refund_gcash_number,
        profiles!tourist_id(full_name, phone_number, email),
        rooms!room_id(name),
        booking_addons (
          price_at_booking,
          commission_amount,
          extra_services(name)
        )
      `)
      .in("room_id", roomIds)
      .in("status", ["pending", "accepted", "completed"]),
    supabase
      .from("calendar_events")
      .select(
        "id, room_id, title, description, start_date, end_date, event_type, created_at, guest_name, guest_phone, guest_count, booking_source, status, amount_paid, rooms(name)"
      )
      .in("room_id", roomIds)
      .eq("status", "active"),
  ]);

  if (bookingsRes.error) throw bookingsRes.error;
  if (eventsRes.error) throw eventsRes.error;

  const defaultRoomLabel =
    propertyType === "resort" ? "Resort Room" : "Homestay Room";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const onlineBookings: OwnerBookingItem[] = ((bookingsRes.data || []) as any[]).map(
    (b) => ({
      id: b.id,
      tourist_id: b.tourist_id,
      tourist_name: b.profiles?.full_name || "Tourist Guest",
      tourist_phone: b.profiles?.phone_number || "",
      tourist_email: b.profiles?.email || "",
      room_id: b.room_id,
      room_name: b.rooms?.name || defaultRoomLabel,
      check_in_date: b.check_in_date,
      check_out_date: b.check_out_date,
      guest_count: b.guest_count,
      total_price: Number(b.total_price),
      downpayment_amount: b.downpayment_amount
        ? Number(b.downpayment_amount)
        : undefined,
      host_payout_amount: b.host_payout_amount
        ? Number(b.host_payout_amount)
        : undefined,
      commission_amount: b.commission_amount
        ? Number(b.commission_amount)
        : undefined,
      convenience_fee: b.convenience_fee ? Number(b.convenience_fee) : 0,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      addons: (b.booking_addons || []).map((a: any) => ({
        name: a.extra_services?.name || "Add-on",
        price: Number(a.price_at_booking || 0),
        commission: Number(a.commission_amount || 0),
      })),
      payment_status: b.payment_status,
      status: b.status,
      payout_status: b.payout_status,
      receipt_url: b.receipt_url,
      created_at: b.created_at,
      notes: b.notes,
      cancelled_by: b.cancelled_by,
      cancelled_at: b.cancelled_at,
      cancellation_reason: b.cancellation_reason,
      refund_total: b.refund_total != null ? Number(b.refund_total) : null,
      host_refund_amount:
        b.host_refund_amount != null ? Number(b.host_refund_amount) : null,
      host_refund_status: b.host_refund_status,
      host_refund_due_at: b.host_refund_due_at,
      host_refund_receipt_url: b.host_refund_receipt_url,
      refund_gcash_number: b.refund_gcash_number,
    })
  );

  const activeEvents = (eventsRes.data as RawCalendarEventRow[] | null) || [];

  return {
    propertyId: propIds[0],
    rooms,
    onlineBookings,
    activeEvents,
  };
}

function getChipColors(item: CalendarChipItem): string {
  if (item.kind === "online") {
    return item.status === "pending"
      ? "bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200/80"
      : "bg-neutral-900 text-white border border-neutral-900 hover:bg-neutral-800";
  }
  if (item.kind === "offline") {
    return "bg-emerald-100 text-emerald-900 border border-emerald-300 hover:bg-emerald-200/80";
  }
  return "bg-red-100 text-red-900 border border-red-300 hover:bg-red-200/80";
}

function getShortWord(text: string, maxLen = 10): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  const firstWord = clean.split(/\s+/)[0] || clean;
  return firstWord.length <= maxLen ? firstWord : clean.slice(0, maxLen - 1) + "…";
}

export function HostCalendarView({ propertyType }: HostCalendarViewProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const queryPrefix = propertyType === "resort" ? "resort" : "homestay";
  const calendarQueryKey = React.useMemo(
    () => [`${queryPrefix}-calendar`, user?.id] as const,
    [queryPrefix, user?.id]
  );

  const todayManila = getTodayInManila();
  const [viewMonth, setViewMonth] = React.useState(() => {
    const [y, m] = todayManila.split("-").map(Number);
    return { year: y, month: m - 1 };
  });

  // Modals
  const [modalState, setModalState] = React.useState<{
    isOpen: boolean;
    eventType: "offline_booking" | "maintenance";
    startDate?: string;
    endDate?: string;
  }>({ isOpen: false, eventType: "offline_booking" });

  const [selectedChip, setSelectedChip] = React.useState<CalendarChipItem | null>(
    null
  );
  const [dayListDate, setDayListDate] = React.useState<string | null>(null);
  const {
    isSubmitting: isCancelling,
    isSlow: isSlowCancelling,
    run: runCancelEvent,
  } = useSubmitGuard({ slowAfterMs: 8000 });
  const [viewReceiptPath, setViewReceiptPath] = React.useState<string | null>(null);

  const {
    data: bundle,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: calendarQueryKey,
    queryFn: () => fetchHostCalendarBundle(user!.id, propertyType),
    enabled: !!user?.id,
  });

  useRealtimeBookings(user?.id, "host", [`${queryPrefix}-calendar`]);

  const rooms = React.useMemo(() => bundle?.rooms ?? [], [bundle?.rooms]);
  const onlineBookings = React.useMemo(
    () => bundle?.onlineBookings ?? [],
    [bundle?.onlineBookings]
  );
  const activeEvents = React.useMemo(
    () => bundle?.activeEvents ?? [],
    [bundle?.activeEvents]
  );

  // Convert all active bookings & events into unified chip items
  const allItems = React.useMemo<CalendarChipItem[]>(() => {
    const list: CalendarChipItem[] = [];

    for (const b of onlineBookings) {
      if (!doesBookingOccupyRoom(b.status)) continue;
      const start = extractDateString(b.check_in_date);
      const end = extractDateString(b.check_out_date);
      if (!start || !end) continue;
      const roomName = b.room_name || "Room";
      const guestName = b.tourist_name || "Online Guest";
      list.push({
        id: `online-${b.id}`,
        kind: "online",
        roomName,
        label: `${roomName} • ${guestName}`,
        shortLabel: `${getShortWord(roomName, 8)}: ${getShortWord(guestName, 9)}`,
        status: b.status,
        startDate: start,
        endDate: end,
        booking: b,
      });
    }

    for (const e of activeEvents) {
      if (e.status === "cancelled") continue;
      const start = extractDateString(e.start_date);
      const end = extractDateString(e.end_date);
      if (!start || !end) continue;

      const roomObj = Array.isArray(e.rooms) ? e.rooms[0] : e.rooms;
      const roomName =
        roomObj?.name ||
        rooms.find((r) => r.id === e.room_id)?.name ||
        "Room";

      if (e.event_type === "offline_booking") {
        const parsed = parseOfflineCalendarEvent(e, todayManila);
        const guestName = parsed.guestName;
        list.push({
          id: `offline-${e.id}`,
          kind: "offline",
          roomName,
          label: `${roomName} • ${guestName}`,
          shortLabel: `${getShortWord(roomName, 8)}: ${getShortWord(guestName, 9)}`,
          source: parsed.offlineBooking!.source,
          startDate: start,
          endDate: end,
          booking: parsed.offlineBooking!,
        });
      } else {
        const reason =
          e.title?.trim() ||
          (e.event_type === "personal" ? "Personal" : "Maintenance");
        list.push({
          id: `block-${e.id}`,
          kind: "block",
          eventId: e.id,
          roomName,
          label: `${roomName} • ${reason}`,
          shortLabel: `${getShortWord(roomName, 8)}: ${getShortWord(reason, 9)}`,
          eventType: e.event_type,
          startDate: start,
          endDate: end,
          description: e.description,
        });
      }
    }

    return list;
  }, [onlineBookings, activeEvents, rooms, todayManila]);

  // Strict half-open helper: a day cell covers [dateString, dateString + 1 day),
  // so an event covers start_date up to (but NOT including) end_date.
  const getItemsForDate = React.useCallback(
    (dateString: string): CalendarChipItem[] => {
      const nextDay = addDaysToDateString(dateString, 1);
      return allItems.filter((item) =>
        doDateRangesOverlap(item.startDate, item.endDate, dateString, nextDay)
      );
    },
    [allItems]
  );

  const refreshAllHostViews = React.useCallback(() => {
    refetch();
    queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-bookings`] });
    queryClient.invalidateQueries({
      queryKey: [`${queryPrefix}-rooms-availability`],
    });
  }, [refetch, queryClient, queryPrefix]);

  const handleCancelEvent = async (eventId: string, label: string) => {
    if (
      !window.confirm(
        `Cancel "${label}" and free these dates?`
      )
    ) {
      return;
    }

    await runCancelEvent(async () => {
      const res = await cancelHostCalendarEventAction(eventId);
      if (!res.success) {
        toast.error(res.error || "Could not cancel.");
        return false;
      }
      toast.success(res.message || "Cancelled and dates freed.");
      setSelectedChip(null);
      refreshAllHostViews();
      return true;
    });
  };

  const handleUpdateOnlineBookingStatus = React.useCallback(
    async (
      bookingId: string,
      newStatus: "accepted" | "declined" | "cancelled" | "completed",
      reason?: string
    ) => {
      try {
        const res = await updateBookingStatusAction(bookingId, newStatus, reason);
        if (!res.success) throw new Error(res.error);

        toast.success(
          newStatus === "accepted"
            ? "Booking accepted!"
            : newStatus === "cancelled"
              ? "Booking cancelled and dates freed."
              : newStatus === "completed"
                ? "Stay marked checked-out!"
                : "Booking declined."
        );

        const booking = onlineBookings.find((b) => b.id === bookingId);
        if (booking) {
          notifyBookingStatusChange({
            bookingId,
            touristId: booking.tourist_id,
            newStatus,
            propertyName: booking.room_name,
            checkIn: booking.check_in_date,
          }).catch((err) =>
            console.error("[Notify] status change notify failed:", err)
          );
        }

        setSelectedChip(null);
        refreshAllHostViews();
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Failed to update booking status."
        );
      }
    },
    [onlineBookings, refreshAllHostViews]
  );

  const { year, month } = viewMonth;
  const firstDayIndex = new Date(Date.UTC(year, month, 1, 12, 0, 0)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0, 12, 0, 0)).getUTCDate();
  const monthName = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month, 1, 12, 0, 0)));

  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const prevMonth = () =>
    setViewMonth(({ year: y, month: m }) =>
      m === 0 ? { year: y - 1, month: 11 } : { year: y, month: m - 1 }
    );

  const nextMonth = () =>
    setViewMonth(({ year: y, month: m }) =>
      m === 11 ? { year: y + 1, month: 0 } : { year: y, month: m + 1 }
    );

  const goToToday = () => {
    const [y, m] = todayManila.split("-").map(Number);
    setViewMonth({ year: y, month: m - 1 });
  };

  const openModalForDate = (
    dateString: string,
    eventType: "offline_booking" | "maintenance" = "offline_booking"
  ) => {
    setModalState({
      isOpen: true,
      eventType,
      startDate: dateString,
      endDate: addDaysToDateString(dateString, 1),
    });
  };

  const dayListItems = React.useMemo(
    () => (dayListDate ? getItemsForDate(dayListDate) : []),
    [dayListDate, getItemsForDate]
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-neutral-200 pb-3.5 sm:pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-neutral-900 tracking-tight">
            {propertyType === "resort"
              ? "Resort Availability Calendar"
              : "Homestay Availability Calendar"}
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Tap any booking/block for details, or tap an empty day to add a booking or block
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => openModalForDate(todayManila, "offline_booking")}
            disabled={!bundle?.propertyId || rooms.length === 0}
            className="bg-black text-white hover:bg-neutral-800 text-xs h-10 px-3.5 font-bold flex items-center gap-1.5"
          >
            <UserCheck className="h-4 w-4" />
            <span>Add Booking / Block</span>
          </Button>

          <button
            type="button"
            onClick={() => refetch()}
            disabled={isLoading}
            aria-label="Refresh calendar"
            className="h-10 w-10 flex items-center justify-center rounded-xl border border-neutral-200 text-neutral-600 hover:text-black hover:bg-neutral-50 transition-colors"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Month Navigation */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={prevMonth}
            aria-label="Previous month"
            className="h-10 w-10 flex items-center justify-center rounded-xl border border-neutral-200 bg-white text-neutral-700 hover:text-black hover:bg-neutral-50 transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="px-3.5 py-2 rounded-xl border border-neutral-200 bg-white text-xs sm:text-sm font-bold text-neutral-900 min-w-[140px] sm:min-w-[165px] text-center">
            {monthName}
          </span>
          <button
            type="button"
            onClick={nextMonth}
            aria-label="Next month"
            className="h-10 w-10 flex items-center justify-center rounded-xl border border-neutral-200 bg-white text-neutral-700 hover:text-black hover:bg-neutral-50 transition-colors"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={goToToday}
          className="h-10 px-3.5 rounded-xl border border-neutral-200 bg-white text-xs font-semibold text-neutral-700 hover:bg-neutral-50 transition-colors"
        >
          Today
        </button>
      </div>

      {/* Error State */}
      {isError ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-center space-y-3">
          <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-red-900">
              Could not load calendar
            </h3>
            <p className="text-xs text-red-700">
              {error instanceof Error
                ? error.message
                : "Please check your internet connection and try again."}
            </p>
          </div>
          <Button
            onClick={() => refetch()}
            variant="outline"
            className="border-red-300 bg-white text-red-800 hover:bg-red-100 h-10 text-xs font-semibold"
          >
            Try again
          </Button>
        </div>
      ) : (
        /* Calendar Grid */
        <div className="rounded-2xl border border-neutral-200 bg-white overflow-hidden shadow-xs">
          {/* Days Header */}
          <div className="grid grid-cols-7 border-b border-neutral-200 bg-neutral-50">
            {days.map((day) => (
              <div
                key={day}
                className="py-2.5 text-center text-[11px] sm:text-xs font-bold text-neutral-600 uppercase tracking-wider"
              >
                {day}
              </div>
            ))}
          </div>

          {isLoading ? (
            <div className="grid grid-cols-7 gap-px bg-neutral-100 p-2">
              {Array.from({ length: 28 }).map((_, i) => (
                <Skeleton key={i} className="h-24 rounded-lg" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-7 divide-x divide-y divide-neutral-100">
              {/* Empty cells before month start */}
              {Array.from({ length: firstDayIndex }).map((_, i) => (
                <div
                  key={`empty-${i}`}
                  className="min-h-[88px] sm:min-h-[108px] bg-neutral-50/50 p-1.5"
                />
              ))}

              {/* Month days */}
              {Array.from({ length: daysInMonth }).map((_, i) => {
                const dayNum = i + 1;
                const dateString = `${year}-${String(month + 1).padStart(
                  2,
                  "0"
                )}-${String(dayNum).padStart(2, "0")}`;
                const isToday = dateString === todayManila;
                const dayItems = getItemsForDate(dateString);
                const visibleItems = dayItems.slice(0, 2);
                const hiddenCount = dayItems.length - visibleItems.length;

                return (
                  <div
                    key={dayNum}
                    onClick={() => {
                      if (dayItems.length === 0) {
                        if (bundle?.propertyId && rooms.length > 0) {
                          openModalForDate(dateString, "offline_booking");
                        }
                      } else {
                        setDayListDate(dateString);
                      }
                    }}
                    className={`min-h-[88px] sm:min-h-[108px] p-1 sm:p-1.5 relative transition-colors flex flex-col gap-1 cursor-pointer ${
                      isToday
                        ? "bg-amber-50/40 hover:bg-amber-50/70"
                        : "hover:bg-neutral-50"
                    }`}
                  >
                    <div className="flex items-center justify-between px-0.5">
                      <span
                        className={`text-[11px] sm:text-xs font-bold inline-flex items-center justify-center ${
                          isToday
                            ? "bg-neutral-900 text-white h-5 w-5 rounded-full"
                            : "text-neutral-700"
                        }`}
                      >
                        {dayNum}
                      </span>
                      {dayItems.length === 0 &&
                        bundle?.propertyId &&
                        rooms.length > 0 && (
                          <span className="hidden sm:inline text-[10px] text-neutral-300">
                            +
                          </span>
                        )}
                    </div>

                    <div className="space-y-1 flex-1 min-w-0">
                      {visibleItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedChip(item);
                          }}
                          title={item.label}
                          className={`w-full text-left text-[10px] sm:text-[11px] leading-tight px-1.5 py-1 rounded-md font-semibold truncate transition-colors block ${getChipColors(
                            item
                          )}`}
                        >
                          <span className="sm:hidden">{item.shortLabel}</span>
                          <span className="hidden sm:inline">{item.label}</span>
                        </button>
                      ))}

                      {hiddenCount > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDayListDate(dateString);
                          }}
                          className="w-full text-left text-[10px] font-bold text-neutral-700 bg-neutral-100 hover:bg-neutral-200 px-1.5 py-0.5 rounded transition-colors"
                        >
                          +{hiddenCount} more
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Legend */}
          <div className="p-3.5 sm:p-4 border-t border-neutral-100 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-700 bg-neutral-50/60">
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-neutral-900 inline-block" />
              <span className="font-medium">Online Confirmed</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-amber-200 border border-amber-400 inline-block" />
              <span className="font-medium">Online Pending</span>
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
        </div>
      )}

      {/* Day List Modal (when tapping "+N more" or a busy day cell) */}
      <Dialog
        open={!!dayListDate}
        onOpenChange={(open) => {
          if (!open) setDayListDate(null);
        }}
      >
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto p-4 sm:p-5">
          {dayListDate && (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold">
                  {formatManilaDate(dayListDate, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {dayListItems.length}{" "}
                  {dayListItems.length === 1 ? "room occupied" : "rooms occupied"}{" "}
                  on this night (check-out day is free)
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-2 pt-2">
                {dayListItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setDayListDate(null);
                      setSelectedChip(item);
                    }}
                    className={`w-full text-left rounded-xl p-3 transition-colors flex items-center justify-between gap-2 ${getChipColors(
                      item
                    )}`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold truncate">{item.label}</p>
                      <p className="text-[11px] opacity-85 mt-0.5">
                        {formatManilaDateRange(item.startDate, item.endDate)}
                      </p>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 opacity-80" />
                  </button>
                ))}
              </div>

              {bundle?.propertyId && rooms.length > 0 && (
                <div className="pt-3 border-t border-neutral-100 grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    onClick={() => {
                      const d = dayListDate;
                      setDayListDate(null);
                      openModalForDate(d, "offline_booking");
                    }}
                    className="h-10 bg-neutral-900 text-white hover:bg-neutral-800 text-xs font-bold"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add Booking
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const d = dayListDate;
                      setDayListDate(null);
                      openModalForDate(d, "maintenance");
                    }}
                    className="h-10 text-xs font-semibold"
                  >
                    <Wrench className="h-3.5 w-3.5 mr-1" />
                    Block Dates
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Chip Details Modal */}
      <Dialog
        open={!!selectedChip}
        onOpenChange={(open) => {
          if (!open) setSelectedChip(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          {selectedChip?.kind === "online" ? (
            <>
              <DialogHeader className="pb-2">
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <span>Online Booking</span>
                  <span className="font-mono text-xs font-semibold text-neutral-500">
                    {formatOnlineBookingRef(selectedChip.booking.id)}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedChip.roomName} •{" "}
                  {formatManilaDateRange(
                    selectedChip.startDate,
                    selectedChip.endDate
                  )}
                </DialogDescription>
              </DialogHeader>
              <OwnerBookingCard
                booking={selectedChip.booking}
                onUpdateStatus={handleUpdateOnlineBookingStatus}
                onViewPayoutReceipt={(path) => setViewReceiptPath(path)}
                chatHrefPrefix={`/${queryPrefix}/chat`}
                className="border-0 shadow-none p-0 ring-0"
              />
            </>
          ) : selectedChip?.kind === "offline" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex flex-wrap items-center gap-2">
                  <span>{selectedChip.booking.guest_name}</span>
                  <Badge variant="success" className="text-[10px]">
                    {selectedChip.source}
                  </Badge>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedChip.roomName} •{" "}
                  {formatManilaDateRange(
                    selectedChip.startDate,
                    selectedChip.endDate
                  )}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3.5 pt-2">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Room
                    </p>
                    <p className="font-bold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <BedDouble className="h-3.5 w-3.5 text-neutral-500" />
                      {selectedChip.roomName}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Status
                    </p>
                    <p className="font-semibold text-emerald-700 mt-0.5">
                      Confirmed ({selectedChip.source})
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-in
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedChip.startDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-out (Free Day)
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedChip.endDate)}
                    </p>
                  </div>
                </div>

                {selectedChip.booking.guest_phone && (
                  <div className="flex items-center justify-between rounded-xl border border-neutral-200 p-3.5">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-neutral-500">
                        Phone
                      </p>
                      <p className="text-sm font-semibold text-neutral-900 mt-0.5">
                        {selectedChip.booking.guest_phone}
                      </p>
                    </div>
                    <a
                      href={`tel:${selectedChip.booking.guest_phone.replace(/\s+/g, "")}`}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      Call
                    </a>
                  </div>
                )}

                {selectedChip.booking.guest_count && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Guests
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-neutral-500" />
                      {selectedChip.booking.guest_count}{" "}
                      {selectedChip.booking.guest_count === 1
                        ? "guest"
                        : "guests"}
                    </p>
                  </div>
                )}

                {selectedChip.booking.amount_paid && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Amount Paid
                    </p>
                    <p className="font-bold text-neutral-900 mt-0.5">
                      ₱{selectedChip.booking.amount_paid}
                    </p>
                  </div>
                )}

                {selectedChip.booking.notes && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Notes
                    </p>
                    <p className="text-neutral-700 mt-0.5 whitespace-pre-wrap">
                      {selectedChip.booking.notes}
                    </p>
                  </div>
                )}

                <div className="pt-2 border-t border-neutral-100 flex justify-end">
                  <SubmitButton
                    type="button"
                    variant="outline"
                    isLoading={isCancelling}
                    isSlow={isSlowCancelling}
                    loadingLabel="Cancelling..."
                    slowLabel="Still cancelling... please wait"
                    icon={<XCircle className="h-4 w-4" />}
                    onClick={() =>
                      handleCancelEvent(
                        selectedChip.booking.id,
                        `${selectedChip.roomName} • ${selectedChip.booking.guest_name}`
                      )
                    }
                    className="min-w-[205px] border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 h-10 text-xs font-semibold"
                  >
                    Cancel Booking & Free Dates
                  </SubmitButton>
                </div>
              </div>
            </>
          ) : selectedChip?.kind === "block" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <Wrench className="h-4 w-4 text-red-600" />
                  <span>{selectedChip.label}</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedChip.eventType === "personal"
                    ? "Personal / Owner Use"
                    : "Maintenance Block"}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3.5 pt-2">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Room
                    </p>
                    <p className="font-bold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <BedDouble className="h-3.5 w-3.5 text-neutral-500" />
                      {selectedChip.roomName}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Status
                    </p>
                    <p className="font-semibold text-red-700 mt-0.5">Blocked</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Blocked From
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedChip.startDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Free Again On
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedChip.endDate)}
                    </p>
                  </div>
                </div>

                {selectedChip.description && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Notes
                    </p>
                    <p className="text-neutral-700 mt-0.5 whitespace-pre-wrap">
                      {selectedChip.description}
                    </p>
                  </div>
                )}

                <div className="pt-2 border-t border-neutral-100 flex justify-end">
                  <SubmitButton
                    type="button"
                    variant="outline"
                    isLoading={isCancelling}
                    isSlow={isSlowCancelling}
                    loadingLabel="Unblocking..."
                    slowLabel="Still unblocking... please wait"
                    icon={<XCircle className="h-4 w-4" />}
                    onClick={() =>
                      handleCancelEvent(selectedChip.eventId, selectedChip.label)
                    }
                    className="min-w-[200px] border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 h-10 text-xs font-semibold"
                  >
                    Remove Block & Free Dates
                  </SubmitButton>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Add Booking / Block Modal */}
      <CalendarEventModal
        isOpen={modalState.isOpen}
        onClose={() => setModalState((prev) => ({ ...prev, isOpen: false }))}
        onSuccess={refreshAllHostViews}
        propertyId={bundle?.propertyId || ""}
        rooms={rooms}
        initialEventType={modalState.eventType}
        initialStartDate={modalState.startDate}
        initialEndDate={modalState.endDate}
      />

      <OwnerViewPayoutModal
        isOpen={!!viewReceiptPath}
        onClose={() => setViewReceiptPath(null)}
        receiptPath={viewReceiptPath}
      />
    </div>
  );
}
