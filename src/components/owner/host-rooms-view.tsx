"use client";

import * as React from "react";
import Image from "next/image";
import { toast } from "sonner";
import {
  AlertCircle,
  BedDouble,
  Building2,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock,
  Edit2,
  Home,
  LayoutList,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  Users,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { DateInput } from "@/components/ui/date-input";
import { useSubmitGuard } from "@/hooks/use-submit-guard";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RoomFormModal } from "@/components/owner/room-form-modal";
import { PropertyFormModal } from "@/components/owner/property-form-modal";
import { CalendarEventModal } from "@/components/owner/calendar-event-modal";
import { RoomTimelineCalendar } from "@/components/owner/room-timeline-calendar";
import {
  OwnerBookingCard,
  type OwnerBookingItem,
} from "@/components/owner/owner-booking-card";
import { OwnerViewPayoutModal } from "@/components/owner/owner-view-payout-modal";
import { EmptyState } from "@/components/tourist/empty-state";
import { useAuth } from "@/hooks/use-auth";
import { useRealtimeBookings } from "@/hooks/use-realtime-bookings";
import { updateBookingStatusAction } from "@/app/actions/booking-actions";
import { cancelHostCalendarEventAction } from "@/app/actions/host-availability-actions";
import { notifyBookingStatusChange } from "@/app/actions/notify-actions";
import {
  addDaysToDateString,
  countNights,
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

export interface HostRoomsViewProps {
  propertyType: "homestay" | "resort";
}

interface HostRoomItem {
  id: string;
  property_id: string;
  name: string;
  description?: string | null;
  base_price: number;
  max_capacity: number;
  is_active: boolean;
  image_url?: string | null;
  room_images?: { id: string; image_url: string; display_order: number }[];
}

interface HostPropertySummary {
  id: string;
  name: string;
  type: "homestay" | "resort";
}

interface ActiveCalendarEvent extends RawCalendarEventRow {
  status?: string | null;
}

interface HostRoomsBundle {
  property: HostPropertySummary | null;
  rooms: HostRoomItem[];
  onlineBookings: OwnerBookingItem[];
  activeEvents: ActiveCalendarEvent[];
}

type RoomAvailabilityResult =
  | { state: "available" }
  | {
      state: "booked";
      kind: "online";
      guestName: string;
      checkIn: string;
      checkOut: string;
      statusLabel: string;
      isPending: boolean;
      onlineBooking: OwnerBookingItem;
    }
  | {
      state: "booked";
      kind: "offline";
      guestName: string;
      checkIn: string;
      checkOut: string;
      sourceLabel: string;
      offlineBooking: OfflineBookingRecord;
    }
  | {
      state: "blocked";
      title: string;
      eventType: string;
      checkIn: string;
      checkOut: string;
      description: string | null;
      eventId: string;
    };

type SelectedDetail =
  | { kind: "online"; booking: OwnerBookingItem }
  | { kind: "offline"; booking: OfflineBookingRecord }
  | {
      kind: "block";
      eventId: string;
      roomName: string;
      title: string;
      eventType: string;
      startDate: string;
      endDate: string;
      description: string | null;
    };

async function fetchHostRoomsBundle(
  userId: string,
  propertyType: "homestay" | "resort"
): Promise<HostRoomsBundle> {
  const supabase = createClient();

  const { data: propData, error: propError } = await supabase
    .from("properties")
    .select("id, name, type")
    .eq("owner_id", userId)
    .eq("type", propertyType)
    .limit(1);

  if (propError) throw propError;

  const property =
    propData && propData.length > 0
      ? (propData[0] as HostPropertySummary)
      : null;

  if (!property) {
    return { property: null, rooms: [], onlineBookings: [], activeEvents: [] };
  }

  const { data: roomsData, error: roomsError } = await supabase
    .from("rooms")
    .select("*, room_images(id, image_url, display_order)")
    .eq("property_id", property.id)
    .order("created_at", { ascending: true });

  if (roomsError) throw roomsError;

  const rooms = (roomsData as HostRoomItem[] | null) || [];
  const roomIds = rooms.map((r) => r.id);

  if (roomIds.length === 0) {
    return { property, rooms: [], onlineBookings: [], activeEvents: [] };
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

  const activeEvents = (eventsRes.data as ActiveCalendarEvent[] | null) || [];

  return { property, rooms, onlineBookings, activeEvents };
}

function getRoomStatusForRange(
  roomId: string,
  rangeStart: string,
  rangeEnd: string,
  onlineBookings: OwnerBookingItem[],
  activeEvents: ActiveCalendarEvent[],
  todayManila: string
): RoomAvailabilityResult {
  // 1. Check occupying online bookings (pending, accepted, completed)
  const matchingOnline = onlineBookings.find(
    (b) =>
      b.room_id === roomId &&
      doesBookingOccupyRoom(b.status) &&
      doDateRangesOverlap(b.check_in_date, b.check_out_date, rangeStart, rangeEnd)
  );

  if (matchingOnline) {
    const statusLabel =
      matchingOnline.status === "pending"
        ? "Pending"
        : matchingOnline.status === "completed"
          ? "Checked-out"
          : "Confirmed";
    return {
      state: "booked",
      kind: "online",
      guestName: matchingOnline.tourist_name || "Online Guest",
      checkIn: extractDateString(matchingOnline.check_in_date),
      checkOut: extractDateString(matchingOnline.check_out_date),
      statusLabel,
      isPending: matchingOnline.status === "pending",
      onlineBooking: matchingOnline,
    };
  }

  // 2. Check active calendar_events (walk-ins & blocks)
  const matchingEvent = activeEvents.find(
    (e) =>
      e.room_id === roomId &&
      e.status !== "cancelled" &&
      doDateRangesOverlap(e.start_date, e.end_date, rangeStart, rangeEnd)
  );

  if (matchingEvent) {
    if (matchingEvent.event_type === "offline_booking") {
      const parsed = parseOfflineCalendarEvent(matchingEvent, todayManila);
      return {
        state: "booked",
        kind: "offline",
        guestName: parsed.guestName,
        checkIn: parsed.checkInDate,
        checkOut: parsed.checkOutDate,
        sourceLabel: parsed.source,
        offlineBooking: parsed.offlineBooking!,
      };
    }

    return {
      state: "blocked",
      title:
        matchingEvent.title ||
        (matchingEvent.event_type === "personal"
          ? "Personal / Owner Use"
          : "Maintenance"),
      eventType: matchingEvent.event_type,
      checkIn: extractDateString(matchingEvent.start_date),
      checkOut: extractDateString(matchingEvent.end_date),
      description: matchingEvent.description,
      eventId: matchingEvent.id,
    };
  }

  return { state: "available" };
}

export function HostRoomsView({ propertyType }: HostRoomsViewProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const queryPrefix = propertyType === "resort" ? "resort" : "homestay";
  const roomsQueryKey = React.useMemo(
    () => [`${queryPrefix}-rooms-availability`, user?.id] as const,
    [queryPrefix, user?.id]
  );

  const [todayManila, setTodayManila] = React.useState(() => getTodayInManila());
  const tomorrowManila = addDaysToDateString(todayManila, 1);

  // Refresh "today" in Asia/Manila if the host leaves the tab open past midnight
  React.useEffect(() => {
    const syncToday = () => {
      if (document.visibilityState === "hidden") return;
      const current = getTodayInManila();
      setTodayManila((prev) => (prev === current ? prev : current));
    };
    document.addEventListener("visibilitychange", syncToday);
    window.addEventListener("focus", syncToday);
    return () => {
      document.removeEventListener("visibilitychange", syncToday);
      window.removeEventListener("focus", syncToday);
    };
  }, []);

  // View mode: List (default) | Calendar timeline
  const [viewMode, setViewMode] = React.useState<"list" | "calendar">("list");

  // Availability date range (default: today -> tomorrow, i.e. 1 night starting today)
  const [checkInDate, setCheckInDate] = React.useState(todayManila);
  const [checkOutDate, setCheckOutDate] = React.useState(tomorrowManila);

  // Filters
  const [availableOnly, setAvailableOnly] = React.useState(false);
  const [minCapacity, setMinCapacity] = React.useState<number>(0);
  const [searchQuery, setSearchQuery] = React.useState("");

  // Room CRUD modals
  const [isRoomModalOpen, setIsRoomModalOpen] = React.useState(false);
  const [editingRoom, setEditingRoom] = React.useState<HostRoomItem | null>(null);
  const [isPropertyModalOpen, setIsPropertyModalOpen] = React.useState(false);

  // Add booking / block modal
  const [eventModalState, setEventModalState] = React.useState<{
    isOpen: boolean;
    eventType: "offline_booking" | "maintenance";
    roomId?: string;
    startDate?: string;
    endDate?: string;
  }>({ isOpen: false, eventType: "offline_booking" });

  // Details modal for tapped booked/blocked rooms
  const [selectedDetail, setSelectedDetail] = React.useState<SelectedDetail | null>(
    null
  );
  const {
    isSubmitting: isCancellingEvent,
    isSlow: isSlowCancelEvent,
    run: runCancelEvent,
  } = useSubmitGuard({ slowAfterMs: 8000 });
  const [deletingRoomId, setDeletingRoomId] = React.useState<string | null>(null);
  const deletingRoomRef = React.useRef(false);
  const [viewReceiptPath, setViewReceiptPath] = React.useState<string | null>(null);

  const {
    data: bundle,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: roomsQueryKey,
    queryFn: () => fetchHostRoomsBundle(user!.id, propertyType),
    enabled: !!user?.id,
  });

  useRealtimeBookings(user?.id, "host", [`${queryPrefix}-rooms-availability`]);

  // Normalize effective [rangeStart, rangeEnd): end date is exclusive (check-out day is free)
  const effectiveStart = extractDateString(checkInDate) || todayManila;
  const rawEnd = extractDateString(checkOutDate);
  const effectiveEnd =
    rawEnd && rawEnd > effectiveStart
      ? rawEnd
      : addDaysToDateString(effectiveStart, 1);
  const selectedNights = countNights(effectiveStart, effectiveEnd);

  const property = bundle?.property ?? null;
  const rooms = React.useMemo(() => bundle?.rooms ?? [], [bundle?.rooms]);
  const onlineBookings = React.useMemo(
    () => bundle?.onlineBookings ?? [],
    [bundle?.onlineBookings]
  );
  const activeEvents = React.useMemo(
    () => bundle?.activeEvents ?? [],
    [bundle?.activeEvents]
  );

  // Compute availability for every room
  const roomsWithStatus = React.useMemo(() => {
    return rooms.map((room) => ({
      room,
      availability: getRoomStatusForRange(
        room.id,
        effectiveStart,
        effectiveEnd,
        onlineBookings,
        activeEvents,
        todayManila
      ),
    }));
  }, [rooms, effectiveStart, effectiveEnd, onlineBookings, activeEvents, todayManila]);

  const counts = React.useMemo(() => {
    let available = 0;
    let booked = 0;
    let blocked = 0;
    for (const item of roomsWithStatus) {
      if (item.availability.state === "available") available += 1;
      else if (item.availability.state === "booked") booked += 1;
      else blocked += 1;
    }
    return { available, booked, blocked };
  }, [roomsWithStatus]);

  const filteredRooms = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return roomsWithStatus.filter(({ room, availability }) => {
      if (availableOnly && availability.state !== "available") return false;
      if (minCapacity > 0 && (room.max_capacity || 0) < minCapacity) return false;
      if (q) {
        const nameMatch = room.name?.toLowerCase().includes(q);
        const guestMatch =
          availability.state === "booked" &&
          availability.guestName.toLowerCase().includes(q);
        if (!nameMatch && !guestMatch) return false;
      }
      return true;
    });
  }, [roomsWithStatus, availableOnly, minCapacity, searchQuery]);

  const hasActiveFilters = Boolean(
    availableOnly || minCapacity > 0 || searchQuery.trim()
  );

  const refreshAllHostViews = React.useCallback(() => {
    refetch();
    queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-bookings`] });
    queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-calendar`] });
  }, [refetch, queryClient, queryPrefix]);

  const handleToggleActive = async (roomId: string, currentStatus: boolean) => {
    try {
      const supabase = createClient();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error: err } = await (supabase.from("rooms") as any)
        .update({ is_active: !currentStatus })
        .eq("id", roomId);
      if (err) throw err;
      toast.success(
        !currentStatus ? "Room is now visible to tourists" : "Room marked hidden"
      );
      refetch();
    } catch {
      toast.error("Failed to update room visibility.");
    }
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (deletingRoomRef.current) return;
    if (!window.confirm("Are you sure you want to remove this room?")) return;
    deletingRoomRef.current = true;
    setDeletingRoomId(roomId);
    try {
      const supabase = createClient();
      const { error: err } = await supabase.from("rooms").delete().eq("id", roomId);
      if (err) throw err;
      toast.success("Room removed.");
      refetch();
    } catch {
      toast.error("Failed to delete room.");
    } finally {
      deletingRoomRef.current = false;
      setDeletingRoomId(null);
    }
  };

  const handleCancelCalendarEvent = async (eventId: string, label: string) => {
    if (
      !window.confirm(
        `Cancel "${label}" and make this room available again for these dates?`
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
      setSelectedDetail(null);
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

        setSelectedDetail(null);
        refreshAllHostViews();
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Failed to update booking status."
        );
      }
    },
    [onlineBookings, refreshAllHostViews]
  );

  const isTodayQuick =
    effectiveStart === todayManila && effectiveEnd === tomorrowManila;
  const isTomorrowQuick =
    effectiveStart === tomorrowManila &&
    effectiveEnd === addDaysToDateString(tomorrowManila, 1);

  const PropertyIcon = propertyType === "resort" ? Building2 : Home;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-neutral-200 pb-3.5 sm:pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-neutral-900 tracking-tight">
            {propertyType === "resort"
              ? "Resort Rooms & Availability"
              : "Homestay Rooms & Availability"}
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Check which rooms are free for any dates, record walk-ins, or block dates
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* List | Calendar Toggle */}
          {property && rooms.length > 0 && (
            <div
              role="group"
              aria-label="Rooms view mode"
              className="inline-flex rounded-xl border border-neutral-200 bg-neutral-100 p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                  viewMode === "list"
                    ? "bg-white text-neutral-900 shadow-xs"
                    : "text-neutral-600 hover:text-neutral-900"
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" />
                <span>List</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("calendar")}
                className={`h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                  viewMode === "calendar"
                    ? "bg-white text-neutral-900 shadow-xs"
                    : "text-neutral-600 hover:text-neutral-900"
                }`}
              >
                <CalendarDays className="h-3.5 w-3.5" />
                <span>Calendar</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => refetch()}
            disabled={isLoading}
            title="Refresh"
            aria-label="Refresh rooms"
            className="h-10 w-10 flex items-center justify-center rounded-xl border border-neutral-200 hover:bg-neutral-100 text-neutral-600 transition-colors"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          </button>

          {property && (
            <Button
              onClick={() => {
                setEditingRoom(null);
                setIsRoomModalOpen(true);
              }}
              className="bg-black text-white hover:bg-neutral-800 text-xs h-10 px-4 font-semibold"
            >
              <Plus className="h-4 w-4 mr-1.5" />
              Add Room
            </Button>
          )}
        </div>
      </div>

      {/* Date Picker & Availability Filter Bar (List view only) */}
      {property && rooms.length > 0 && viewMode === "list" && (
        <div className="rounded-2xl border border-neutral-200 bg-white p-3.5 sm:p-4 space-y-3.5 shadow-xs">
          {/* Date Picker Row */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 min-w-0">
            <div className="grid grid-cols-2 gap-3 min-w-0 w-full sm:flex-1 sm:max-w-md">
              <div className="min-w-0">
                <label
                  htmlFor={`${queryPrefix}-avail-checkin`}
                  className="block text-[11px] font-bold uppercase tracking-wider text-neutral-600 mb-1 truncate"
                >
                  Check-in / Date
                </label>
                <DateInput
                  id={`${queryPrefix}-avail-checkin`}
                  value={checkInDate}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setCheckInDate(nextStart);
                    if (nextStart && (!checkOutDate || checkOutDate <= nextStart)) {
                      setCheckOutDate(addDaysToDateString(nextStart, 1));
                    }
                  }}
                />
              </div>
              <div className="min-w-0">
                <label
                  htmlFor={`${queryPrefix}-avail-checkout`}
                  className="block text-[11px] font-bold uppercase tracking-wider text-neutral-600 mb-1 truncate"
                >
                  Check-out (Free Day)
                </label>
                <DateInput
                  id={`${queryPrefix}-avail-checkout`}
                  min={addDaysToDateString(effectiveStart, 1)}
                  value={checkOutDate}
                  onChange={(e) => setCheckOutDate(e.target.value)}
                />
              </div>
            </div>

            {/* Quick Date Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCheckInDate(todayManila);
                  setCheckOutDate(tomorrowManila);
                }}
                className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                  isTodayQuick
                    ? "bg-neutral-900 text-white border-neutral-900"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheckInDate(tomorrowManila);
                  setCheckOutDate(addDaysToDateString(tomorrowManila, 1));
                }}
                className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                  isTomorrowQuick
                    ? "bg-neutral-900 text-white border-neutral-900"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                Tomorrow
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheckOutDate(addDaysToDateString(effectiveStart, 2));
                }}
                className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                  selectedNights === 2
                    ? "bg-neutral-900 text-white border-neutral-900"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                2 nights
              </button>
            </div>
          </div>

          {/* Availability Summary Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-neutral-50 border border-neutral-200/80 px-3 py-2 text-xs">
            <span className="font-semibold text-neutral-800 flex items-center gap-1.5">
              <CalendarDays className="h-3.5 w-3.5 text-neutral-500" />
              {formatManilaDateRange(effectiveStart, effectiveEnd)} ({selectedNights}{" "}
              {selectedNights === 1 ? "night" : "nights"})
            </span>
            <div className="flex items-center gap-3 font-semibold">
              <span className="text-emerald-700">{counts.available} Available</span>
              <span className="text-blue-700">{counts.booked} Booked</span>
              <span className="text-red-700">{counts.blocked} Blocked</span>
            </div>
          </div>

          {/* Search + Available Only + Capacity Filters */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-1">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400 pointer-events-none" />
              <input
                type="text"
                placeholder="Search room or guest name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-10 pl-9 pr-9 text-sm border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-black bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear room search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full hover:bg-neutral-100 text-neutral-500"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={availableOnly}
                onClick={() => setAvailableOnly((prev) => !prev)}
                className={`h-10 px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-2 transition-colors ${
                  availableOnly
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Available only</span>
              </button>

              <select
                aria-label="Minimum guest capacity"
                value={minCapacity}
                onChange={(e) => setMinCapacity(Number(e.target.value))}
                className="h-10 px-3 rounded-xl text-xs font-semibold border border-neutral-200 bg-white text-neutral-800 focus:outline-none focus:ring-2 focus:ring-black"
              >
                <option value={0}>Any capacity</option>
                <option value={2}>2+ guests</option>
                <option value={4}>4+ guests</option>
                <option value={6}>6+ guests</option>
              </select>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setAvailableOnly(false);
                    setMinCapacity(0);
                    setSearchQuery("");
                  }}
                  className="h-10 px-3 rounded-xl text-xs font-semibold text-red-600 border border-red-200 hover:bg-red-50 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-neutral-200 bg-white p-5 space-y-4"
            >
              <div className="flex gap-4">
                <Skeleton className="h-20 w-24 rounded-xl" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-4 w-28" />
                </div>
              </div>
              <Skeleton className="h-10 w-full rounded-xl" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-center space-y-3">
          <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-red-900">
              Could not load rooms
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
      ) : !property ? (
        <EmptyState
          icon={PropertyIcon}
          title={
            propertyType === "resort"
              ? "Create a resort listing first"
              : "Create a homestay listing first"
          }
          description="You need to set up your property profile before adding rooms."
          actionLabel={
            propertyType === "resort"
              ? "Create Resort Profile"
              : "Create Homestay Profile"
          }
          onAction={() => setIsPropertyModalOpen(true)}
        />
      ) : rooms.length === 0 ? (
        <EmptyState
          icon={BedDouble}
          title="No rooms added yet"
          description="Add your first room with rates and capacity to start managing availability."
          actionLabel="Add Your First Room"
          onAction={() => {
            setEditingRoom(null);
            setIsRoomModalOpen(true);
          }}
        />
      ) : viewMode === "calendar" ? (
        <RoomTimelineCalendar
          rooms={rooms.map((r) => ({
            id: r.id,
            name: r.name,
            max_capacity: r.max_capacity,
            is_active: r.is_active,
          }))}
          onlineBookings={onlineBookings}
          activeEvents={activeEvents}
          todayManila={todayManila}
          onSelectOnlineBooking={(booking) =>
            setSelectedDetail({ kind: "online", booking })
          }
          onSelectOfflineBooking={(booking) =>
            setSelectedDetail({ kind: "offline", booking })
          }
          onSelectBlock={(block) =>
            setSelectedDetail({ kind: "block", ...block })
          }
          onSelectEmptyCell={(roomId, startDate, endDate) =>
            setEventModalState({
              isOpen: true,
              eventType: "offline_booking",
              roomId,
              startDate,
              endDate,
            })
          }
        />
      ) : filteredRooms.length === 0 ? (
        <EmptyState
          icon={BedDouble}
          title="No rooms match your filter"
          description={
            availableOnly
              ? "No rooms are free for the selected dates and capacity. Try different dates or clear your filters."
              : "Try adjusting your search or capacity filter."
          }
          actionLabel="Clear filters"
          onAction={() => {
            setAvailableOnly(false);
            setMinCapacity(0);
            setSearchQuery("");
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredRooms.map(({ room, availability }) => {
            const roomImage =
              room.room_images?.[0]?.image_url ||
              room.image_url ||
              "https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=600&q=80";

            const cardBorder =
              availability.state === "available"
                ? "border-emerald-200/90"
                : availability.state === "booked"
                  ? "border-blue-200/90"
                  : "border-red-200/90";

            return (
              <div
                key={room.id}
                className={`rounded-2xl border bg-white p-4 sm:p-5 shadow-xs flex flex-col justify-between gap-3.5 transition-all ${cardBorder}`}
              >
                {/* Top: Thumbnail + Room Info + Availability Status */}
                <div className="flex items-start gap-3.5">
                  <div className="relative h-20 w-24 rounded-xl overflow-hidden bg-neutral-100 shrink-0 border border-neutral-200">
                    <Image
                      src={roomImage}
                      alt={room.name}
                      fill
                      className="object-cover"
                    />
                  </div>

                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-bold text-base text-neutral-900 leading-snug truncate">
                        {room.name}
                      </h3>

                      {availability.state === "available" ? (
                        <Badge variant="success" size="sm" dot>
                          Available
                        </Badge>
                      ) : availability.state === "booked" ? (
                        <Badge
                          variant={
                            availability.kind === "online" &&
                            availability.isPending
                              ? "warning"
                              : "default"
                          }
                          size="sm"
                        >
                          {availability.kind === "online" &&
                          availability.isPending
                            ? "Pending"
                            : "Booked"}
                        </Badge>
                      ) : (
                        <Badge variant="destructive" size="sm">
                          Blocked
                        </Badge>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-600 font-medium">
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3 w-3 text-neutral-500" />
                        Max {room.max_capacity}
                      </span>
                      <span className="font-bold text-neutral-900">
                        ₱{Number(room.base_price).toLocaleString()}
                        <span className="font-normal text-neutral-500">/night</span>
                      </span>
                      {!room.is_active && (
                        <span className="text-[11px] font-semibold text-neutral-500 bg-neutral-100 px-1.5 py-0.5 rounded">
                          Hidden online
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Middle: Availability Action / Tap-to-Open Banner */}
                {availability.state === "available" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      onClick={() =>
                        setEventModalState({
                          isOpen: true,
                          eventType: "offline_booking",
                          roomId: room.id,
                        })
                      }
                      className="h-10 bg-neutral-900 text-white hover:bg-neutral-800 text-xs font-bold"
                    >
                      <UserCheck className="h-3.5 w-3.5 mr-1.5" />
                      Add booking
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setEventModalState({
                          isOpen: true,
                          eventType: "maintenance",
                          roomId: room.id,
                        })
                      }
                      className="h-10 border-neutral-300 text-neutral-800 hover:bg-neutral-50 text-xs font-semibold"
                    >
                      <Wrench className="h-3.5 w-3.5 mr-1.5" />
                      Block dates
                    </Button>
                  </div>
                ) : availability.state === "booked" ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (availability.kind === "online") {
                        setSelectedDetail({
                          kind: "online",
                          booking: availability.onlineBooking,
                        });
                      } else {
                        setSelectedDetail({
                          kind: "offline",
                          booking: availability.offlineBooking,
                        });
                      }
                    }}
                    className="w-full text-left rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100/70 px-3.5 py-2.5 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-neutral-900 truncate">
                        {availability.guestName}
                        <span className="ml-1.5 font-semibold text-[11px] text-blue-700">
                          (
                          {availability.kind === "online"
                            ? `Online • ${availability.statusLabel}`
                            : availability.sourceLabel}
                          )
                        </span>
                      </p>
                      <p className="text-[11px] text-neutral-600 mt-0.5">
                        {formatManilaDateRange(
                          availability.checkIn,
                          availability.checkOut
                        )}
                      </p>
                    </div>
                    <span className="inline-flex items-center text-[11px] font-bold text-blue-800 shrink-0">
                      Open
                      <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDetail({
                        kind: "block",
                        eventId: availability.eventId,
                        roomName: room.name,
                        title: availability.title,
                        eventType: availability.eventType,
                        startDate: availability.checkIn,
                        endDate: availability.checkOut,
                        description: availability.description,
                      })
                    }
                    className="w-full text-left rounded-xl border border-red-200 bg-red-50/70 hover:bg-red-100/70 px-3.5 py-2.5 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-red-900 truncate">
                        {availability.title}
                      </p>
                      <p className="text-[11px] text-red-700 mt-0.5">
                        {formatManilaDateRange(
                          availability.checkIn,
                          availability.checkOut
                        )}
                      </p>
                    </div>
                    <span className="inline-flex items-center text-[11px] font-bold text-red-800 shrink-0">
                      Manage
                      <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </button>
                )}

                {/* Footer: Room Listing Controls */}
                <div className="pt-2.5 border-t border-neutral-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(room.id, room.is_active)}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-neutral-200 text-neutral-600 hover:bg-neutral-50 transition-colors"
                  >
                    {room.is_active ? "Hide online" : "Show online"}
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRoom(room);
                        setIsRoomModalOpen(true);
                      }}
                      className="p-2 rounded-lg border border-neutral-200 text-neutral-600 hover:text-black hover:bg-neutral-50 transition-colors"
                      title="Edit room"
                      aria-label={`Edit ${room.name}`}
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      disabled={deletingRoomId !== null}
                      aria-busy={deletingRoomId === room.id}
                      onClick={() => handleDeleteRoom(room.id)}
                      className="p-2 rounded-lg border border-neutral-200 text-neutral-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 disabled:opacity-50 disabled:pointer-events-none transition-colors"
                      title="Delete room"
                      aria-label={`Delete ${room.name}`}
                    >
                      {deletingRoomId === room.id ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-red-600" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Details Modal (Booked or Blocked Room) */}
      <Dialog
        open={!!selectedDetail}
        onOpenChange={(open) => {
          if (!open) setSelectedDetail(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          {selectedDetail?.kind === "online" ? (
            <>
              <DialogHeader className="pb-2">
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <span>Online Booking</span>
                  <span className="font-mono text-xs font-semibold text-neutral-500">
                    {formatOnlineBookingRef(selectedDetail.booking.id)}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedDetail.booking.room_name} •{" "}
                  {formatManilaDateRange(
                    selectedDetail.booking.check_in_date,
                    selectedDetail.booking.check_out_date
                  )}
                </DialogDescription>
              </DialogHeader>
              <OwnerBookingCard
                booking={selectedDetail.booking}
                onUpdateStatus={handleUpdateOnlineBookingStatus}
                onViewPayoutReceipt={(path) => setViewReceiptPath(path)}
                chatHrefPrefix={`/${queryPrefix}/chat`}
                className="border-0 shadow-none p-0 ring-0"
              />
            </>
          ) : selectedDetail?.kind === "offline" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex flex-wrap items-center gap-2">
                  <span>{selectedDetail.booking.guest_name}</span>
                  <Badge variant="secondary" className="text-[10px]">
                    {selectedDetail.booking.source}
                  </Badge>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedDetail.booking.room_name} •{" "}
                  {formatManilaDateRange(
                    selectedDetail.booking.start_date,
                    selectedDetail.booking.end_date
                  )}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3.5 pt-2">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-in
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedDetail.booking.start_date)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-out
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedDetail.booking.end_date)}
                    </p>
                  </div>
                </div>

                {selectedDetail.booking.guest_phone && (
                  <div className="flex items-center justify-between rounded-xl border border-neutral-200 p-3.5">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-neutral-500">
                        Phone
                      </p>
                      <p className="text-sm font-semibold text-neutral-900 mt-0.5">
                        {selectedDetail.booking.guest_phone}
                      </p>
                    </div>
                    <a
                      href={`tel:${selectedDetail.booking.guest_phone.replace(/\s+/g, "")}`}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      Call
                    </a>
                  </div>
                )}

                {selectedDetail.booking.guest_count && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Guests
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5">
                      {selectedDetail.booking.guest_count}{" "}
                      {selectedDetail.booking.guest_count === 1
                        ? "guest"
                        : "guests"}
                    </p>
                  </div>
                )}

                {selectedDetail.booking.amount_paid && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Amount Paid
                    </p>
                    <p className="font-bold text-neutral-900 mt-0.5">
                      ₱{selectedDetail.booking.amount_paid}
                    </p>
                  </div>
                )}

                {selectedDetail.booking.notes && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Note
                    </p>
                    <p className="text-neutral-700 mt-0.5 whitespace-pre-wrap">
                      {selectedDetail.booking.notes}
                    </p>
                  </div>
                )}

                <div className="pt-2 border-t border-neutral-100 flex justify-end">
                  <SubmitButton
                    type="button"
                    variant="outline"
                    isLoading={isCancellingEvent}
                    isSlow={isSlowCancelEvent}
                    loadingLabel="Cancelling..."
                    slowLabel="Still cancelling... please wait"
                    icon={<XCircle className="h-4 w-4" />}
                    onClick={() =>
                      handleCancelCalendarEvent(
                        selectedDetail.booking.id,
                        selectedDetail.booking.guest_name
                      )
                    }
                    className="min-w-[205px] border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 h-10 text-xs font-semibold"
                  >
                    Cancel Booking & Free Dates
                  </SubmitButton>
                </div>
              </div>
            </>
          ) : selectedDetail?.kind === "block" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <Wrench className="h-4 w-4 text-red-600" />
                  <span>{selectedDetail.title}</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {selectedDetail.roomName} •{" "}
                  {selectedDetail.eventType === "personal"
                    ? "Personal / Owner Use"
                    : "Maintenance Block"}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3.5 pt-2">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Blocked From
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedDetail.startDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Free Again On
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedDetail.endDate)}
                    </p>
                  </div>
                </div>

                {selectedDetail.description && (
                  <div className="rounded-xl border border-neutral-200 p-3.5 text-sm">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Notes
                    </p>
                    <p className="text-neutral-700 mt-0.5 whitespace-pre-wrap">
                      {selectedDetail.description}
                    </p>
                  </div>
                )}

                <div className="pt-2 border-t border-neutral-100 flex justify-end">
                  <SubmitButton
                    type="button"
                    variant="outline"
                    isLoading={isCancellingEvent}
                    isSlow={isSlowCancelEvent}
                    loadingLabel="Unblocking..."
                    slowLabel="Still unblocking... please wait"
                    icon={<XCircle className="h-4 w-4" />}
                    onClick={() =>
                      handleCancelCalendarEvent(
                        selectedDetail.eventId,
                        selectedDetail.title
                      )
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

      {/* Add Walk-in Booking / Block Dates Modal */}
      {property && (
        <CalendarEventModal
          isOpen={eventModalState.isOpen}
          onClose={() =>
            setEventModalState((prev) => ({ ...prev, isOpen: false }))
          }
          onSuccess={refreshAllHostViews}
          propertyId={property.id}
          rooms={rooms.map((r) => ({
            id: r.id,
            name: r.name,
            max_capacity: r.max_capacity,
          }))}
          initialEventType={eventModalState.eventType}
          initialRoomId={eventModalState.roomId}
          initialStartDate={eventModalState.startDate || effectiveStart}
          initialEndDate={eventModalState.endDate || effectiveEnd}
        />
      )}

      {/* Room CRUD Modals */}
      {property && (
        <RoomFormModal
          isOpen={isRoomModalOpen}
          onClose={() => setIsRoomModalOpen(false)}
          onSuccess={refreshAllHostViews}
          propertyId={property.id}
          initialData={
            editingRoom
              ? {
                  ...editingRoom,
                  description: editingRoom.description ?? "",
                  image_url: editingRoom.image_url ?? undefined,
                }
              : null
          }
        />
      )}

      <PropertyFormModal
        isOpen={isPropertyModalOpen}
        onClose={() => setIsPropertyModalOpen(false)}
        onSuccess={refreshAllHostViews}
        defaultType={propertyType}
      />

      <OwnerViewPayoutModal
        isOpen={!!viewReceiptPath}
        onClose={() => setViewReceiptPath(null)}
        receiptPath={viewReceiptPath}
      />
    </div>
  );
}
