"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowUpDown,
  BedDouble,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock,
  DollarSign,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  Ticket,
  UserCheck,
  Users,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import {
  OwnerBookingCard,
  type OwnerBookingItem,
} from "@/components/owner/owner-booking-card";
import { OwnerViewPayoutModal } from "@/components/owner/owner-view-payout-modal";
import { CalendarEventModal } from "@/components/owner/calendar-event-modal";
import { MetricCard } from "@/components/ui/metric-card";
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
import { EmptyState } from "@/components/tourist/empty-state";
import { updateBookingStatusAction } from "@/app/actions/booking-actions";
import { cancelHostCalendarEventAction } from "@/app/actions/host-availability-actions";
import { notifyBookingStatusChange } from "@/app/actions/notify-actions";
import { useAuth } from "@/hooks/use-auth";
import { useRealtimeBookings } from "@/hooks/use-realtime-bookings";
import {
  markBookingsAsSeen,
  useNotificationCounts,
} from "@/hooks/use-notification-counts";
import {
  addDaysToDateString,
  countNights,
  formatManilaDate,
  formatManilaDateRange,
  formatManilaDateTime,
  getTodayInManila,
} from "@/lib/manila-date";
import {
  matchesBookingDateRange,
  matchesBookingSearch,
  matchesBookingStatus,
  parseOfflineCalendarEvent,
  sortHostBookings,
  toUnifiedOnlineBooking,
  type BookingSource,
  type HostBookingSortOption,
  type HostBookingStatusFilter,
  type RawCalendarEventRow,
  type UnifiedHostBooking,
} from "@/lib/host-bookings";

const QRCheckinScannerModal = dynamic(
  () =>
    import("@/components/owner/qr-checkin-scanner-modal").then(
      (mod) => mod.QRCheckinScannerModal
    ),
  { ssr: false }
);

export interface HostBookingsViewProps {
  propertyType: "homestay" | "resort";
}

interface HostBookingsBundle {
  propertyId: string;
  rooms: { id: string; name: string }[];
  onlineBookings: OwnerBookingItem[];
  offlineEvents: RawCalendarEventRow[];
}

async function fetchHostBookingsBundle(
  userId: string,
  propertyType: "homestay" | "resort"
): Promise<HostBookingsBundle> {
  const supabase = createClient();

  // 1. Get owner's properties for this dashboard type
  const { data: propData, error: propError } = await supabase
    .from("properties")
    .select("id, name")
    .eq("owner_id", userId)
    .eq("type", propertyType);

  if (propError) throw propError;

  const propIds = ((propData as { id: string }[] | null) || []).map((p) => p.id);
  if (propIds.length === 0) {
    return { propertyId: "", rooms: [], onlineBookings: [], offlineEvents: [] };
  }

  // 2. Get rooms for these properties
  const { data: roomsData, error: roomsError } = await supabase
    .from("rooms")
    .select("id, name")
    .in("property_id", propIds)
    .order("name", { ascending: true });

  if (roomsError) throw roomsError;

  const rooms = (roomsData as { id: string; name: string }[] | null) || [];
  const roomIds = rooms.map((r) => r.id);
  if (roomIds.length === 0) {
    return {
      propertyId: propIds[0],
      rooms: [],
      onlineBookings: [],
      offlineEvents: [],
    };
  }

  // 3. Fetch online bookings and offline walk-in calendar events in parallel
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
      .order("created_at", { ascending: false }),
    supabase
      .from("calendar_events")
      .select(
        "id, room_id, title, description, start_date, end_date, event_type, created_at, guest_name, guest_phone, guest_count, booking_source, status, amount_paid, rooms(name)"
      )
      .in("room_id", roomIds)
      .eq("event_type", "offline_booking")
      .order("start_date", { ascending: false }),
  ]);

  if (bookingsRes.error) throw bookingsRes.error;
  // Calendar events failure shouldn't block online bookings, but log it clearly
  if (eventsRes.error) {
    console.error("[HostBookings] Failed to load offline bookings:", eventsRes.error);
  }

  const defaultRoomLabel = propertyType === "resort" ? "Resort Room" : "Homestay Room";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const onlineBookings: OwnerBookingItem[] = ((bookingsRes.data || []) as any[]).map((b) => ({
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
    downpayment_amount: b.downpayment_amount ? Number(b.downpayment_amount) : undefined,
    host_payout_amount: b.host_payout_amount ? Number(b.host_payout_amount) : undefined,
    commission_amount: b.commission_amount ? Number(b.commission_amount) : undefined,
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
    host_refund_amount: b.host_refund_amount != null ? Number(b.host_refund_amount) : null,
    host_refund_status: b.host_refund_status,
    host_refund_due_at: b.host_refund_due_at,
    host_refund_receipt_url: b.host_refund_receipt_url,
    refund_gcash_number: b.refund_gcash_number,
  }));

  const offlineEvents = (eventsRes.data as RawCalendarEventRow[] | null) || [];

  return {
    propertyId: propIds[0],
    rooms,
    onlineBookings,
    offlineEvents,
  };
}

function getSourceBadgeStyle(source: BookingSource): string {
  switch (source) {
    case "Online":
      return "bg-blue-50 text-blue-700 border-blue-200";
    case "Walk-in":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "Facebook":
      return "bg-indigo-50 text-indigo-700 border-indigo-200";
    default:
      return "bg-neutral-100 text-neutral-700 border-neutral-200";
  }
}

function getStatusBadgeInfo(booking: UnifiedHostBooking): {
  label: string;
  variant: "warning" | "success" | "destructive" | "outline" | "secondary" | "default";
  icon: React.ComponentType<{ className?: string }>;
} {
  if (booking.isStayingNow) {
    return {
      label: "Checked-in",
      variant: "success",
      icon: CheckCircle2,
    };
  }

  switch (booking.status) {
    case "pending":
      return { label: "Pending", variant: "warning", icon: Clock };
    case "accepted":
      return { label: "Confirmed", variant: "default", icon: CheckCircle2 };
    case "completed":
      return { label: "Checked-out", variant: "secondary", icon: CheckCircle2 };
    case "cancelled":
      return { label: "Cancelled", variant: "outline", icon: XCircle };
    case "declined":
      return { label: "Declined", variant: "destructive", icon: XCircle };
  }
}

export function HostBookingsView({ propertyType }: HostBookingsViewProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const deepLinkBookingId = searchParams.get("booking")?.trim() || null;

  const queryPrefix = propertyType === "resort" ? "resort" : "homestay";
  const bookingsQueryKey = React.useMemo(
    () => [`${queryPrefix}-bookings`, user?.id] as const,
    [queryPrefix, user?.id]
  );

  // Filters & Sort
  const [statusFilter, setStatusFilter] = React.useState<HostBookingStatusFilter>("all");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");
  const [sortBy, setSortBy] = React.useState<HostBookingSortOption>("newest_booked");

  // Modals
  const [selectedBookingId, setSelectedBookingId] = React.useState<string | null>(null);
  const [deepLinkedBooking, setDeepLinkedBooking] = React.useState<UnifiedHostBooking | null>(null);
  const lastHandledDeepLinkRef = React.useRef<string | null>(null);
  const {
    isSubmitting: isCancellingOffline,
    isSlow: isSlowCancelOffline,
    run: runCancelOffline,
  } = useSubmitGuard({ slowAfterMs: 8000 });
  const [isScannerOpen, setIsScannerOpen] = React.useState(false);
  const [isWalkInModalOpen, setIsWalkInModalOpen] = React.useState(false);
  const [viewReceiptPath, setViewReceiptPath] = React.useState<string | null>(null);

  const todayManila = getTodayInManila();

  const {
    data: bundle,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: bookingsQueryKey,
    queryFn: () => fetchHostBookingsBundle(user!.id, propertyType),
    enabled: !!user?.id,
  });

  const { data: commissionPercentage = 8 } = useQuery({
    queryKey: ["system-settings-commission"],
    queryFn: async () => {
      const supabase = createClient();
      const { data } = await supabase
        .from("system_settings")
        .select("commission_percentage")
        .single();
      return (data as { commission_percentage?: number } | null)?.commission_percentage || 8;
    },
  });

  // Supabase Realtime — invalidate on INSERT/UPDATE to owner's bookings
  useRealtimeBookings(user?.id, "host", [`${queryPrefix}-bookings`]);

  const { refreshCounts } = useNotificationCounts();
  const hasMarkedSeenRef = React.useRef(false);

  React.useEffect(() => {
    if (user?.id && !hasMarkedSeenRef.current) {
      hasMarkedSeenRef.current = true;
      markBookingsAsSeen().then(() => {
        refreshCounts();
      });
    }
  }, [user?.id, refreshCounts]);

  const onlineBookings = React.useMemo(
    () => bundle?.onlineBookings ?? [],
    [bundle?.onlineBookings]
  );

  const unifiedBookings = React.useMemo<UnifiedHostBooking[]>(() => {
    const online = onlineBookings.map((b) => toUnifiedOnlineBooking(b, todayManila));
    const offline = (bundle?.offlineEvents ?? []).map((e) =>
      parseOfflineCalendarEvent(e, todayManila)
    );

    return [...online, ...offline];
  }, [onlineBookings, bundle?.offlineEvents, todayManila]);

  const clearBookingQueryParam = React.useCallback(() => {
    if (!searchParams.has("booking")) return;
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("booking");
    const qs = nextParams.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  // Deep-link: when ?booking=<id> is in the URL, fetch directly from Supabase by id
  // restricted to rooms owned by this host (works even if hidden by filters or older).
  React.useEffect(() => {
    if (!deepLinkBookingId || !user?.id) return;
    if (lastHandledDeepLinkRef.current === deepLinkBookingId) return;
    lastHandledDeepLinkRef.current = deepLinkBookingId;

    let cancelled = false;

    const loadDeepLinkedBooking = async () => {
      try {
        const supabase = createClient();
        const defaultRoomLabel =
          propertyType === "resort" ? "Resort Room" : "Homestay Room";

        // 1. Direct DB lookup on bookings, strictly scoped to properties owned by user.id
        const { data: b, error: bErr } = await supabase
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
            rooms!inner(name, properties!inner(owner_id)),
            booking_addons (
              price_at_booking,
              commission_amount,
              extra_services(name)
            )
          `)
          .eq("id", deepLinkBookingId)
          .eq("rooms.properties.owner_id", user.id)
          .maybeSingle();

        if (cancelled) return;

        if (!bErr && b) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const row = b as any;
          const onlineItem: OwnerBookingItem = {
            id: row.id,
            tourist_id: row.tourist_id,
            tourist_name: row.profiles?.full_name || "Tourist Guest",
            tourist_phone: row.profiles?.phone_number || "",
            tourist_email: row.profiles?.email || "",
            room_id: row.room_id,
            room_name: row.rooms?.name || defaultRoomLabel,
            check_in_date: row.check_in_date,
            check_out_date: row.check_out_date,
            guest_count: row.guest_count,
            total_price: Number(row.total_price),
            downpayment_amount: row.downpayment_amount
              ? Number(row.downpayment_amount)
              : undefined,
            host_payout_amount: row.host_payout_amount
              ? Number(row.host_payout_amount)
              : undefined,
            commission_amount: row.commission_amount
              ? Number(row.commission_amount)
              : undefined,
            convenience_fee: row.convenience_fee ? Number(row.convenience_fee) : 0,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            addons: (row.booking_addons || []).map((a: any) => ({
              name: a.extra_services?.name || "Add-on",
              price: Number(a.price_at_booking || 0),
              commission: Number(a.commission_amount || 0),
            })),
            payment_status: row.payment_status,
            status: row.status,
            payout_status: row.payout_status,
            receipt_url: row.receipt_url,
            created_at: row.created_at,
            notes: row.notes,
            cancelled_by: row.cancelled_by,
            cancelled_at: row.cancelled_at,
            cancellation_reason: row.cancellation_reason,
            refund_total: row.refund_total != null ? Number(row.refund_total) : null,
            host_refund_amount:
              row.host_refund_amount != null ? Number(row.host_refund_amount) : null,
            host_refund_status: row.host_refund_status,
            host_refund_due_at: row.host_refund_due_at,
            host_refund_receipt_url: row.host_refund_receipt_url,
            refund_gcash_number: row.refund_gcash_number,
          };
          setDeepLinkedBooking(toUnifiedOnlineBooking(onlineItem, todayManila));
          setSelectedBookingId(row.id);
          return;
        }

        // 2. Fallback: check host's own offline walk-in booking in calendar_events
        const { data: ev, error: evErr } = await supabase
          .from("calendar_events")
          .select(
            "id, room_id, title, description, start_date, end_date, event_type, created_at, guest_name, guest_phone, guest_count, booking_source, status, amount_paid, rooms(name)"
          )
          .eq("id", deepLinkBookingId)
          .eq("owner_id", user.id)
          .eq("event_type", "offline_booking")
          .maybeSingle();

        if (cancelled) return;

        if (!evErr && ev) {
          const parsed = parseOfflineCalendarEvent(
            ev as RawCalendarEventRow,
            todayManila
          );
          setDeepLinkedBooking(parsed);
          setSelectedBookingId(parsed.id);
          return;
        }

        toast.error("Booking not found or you don't have access to it.");
        clearBookingQueryParam();
      } catch {
        if (!cancelled) {
          toast.error("Booking not found or you don't have access to it.");
          clearBookingQueryParam();
        }
      }
    };

    loadDeepLinkedBooking();
    return () => {
      cancelled = true;
    };
  }, [deepLinkBookingId, user?.id, propertyType, todayManila, clearBookingQueryParam]);

  // Prefer live list item if present (so optimistic status updates stay in sync),
  // otherwise use the direct-by-ID fetched booking.
  const selectedBooking = React.useMemo(() => {
    if (!selectedBookingId) return null;
    const fromList = unifiedBookings.find((b) => b.id === selectedBookingId);
    if (fromList) return fromList;
    if (deepLinkedBooking && deepLinkedBooking.id === selectedBookingId) {
      return deepLinkedBooking;
    }
    return null;
  }, [unifiedBookings, selectedBookingId, deepLinkedBooking]);

  // Bookings filtered by search & date range (used for live status counts)
  const searchAndDateFiltered = React.useMemo(() => {
    return unifiedBookings.filter(
      (b) =>
        matchesBookingSearch(b, searchQuery) &&
        matchesBookingDateRange(b, dateFrom, dateTo)
    );
  }, [unifiedBookings, searchQuery, dateFrom, dateTo]);

  const filteredBookings = React.useMemo(() => {
    const statusMatched = searchAndDateFiltered.filter((b) =>
      matchesBookingStatus(b, statusFilter)
    );
    return sortHostBookings(statusMatched, sortBy);
  }, [searchAndDateFiltered, statusFilter, sortBy]);

  const statusCounts = React.useMemo(
    () => ({
      all: searchAndDateFiltered.length,
      pending: searchAndDateFiltered.filter((b) => b.status === "pending").length,
      accepted: searchAndDateFiltered.filter((b) => b.status === "accepted").length,
      checked_in: searchAndDateFiltered.filter((b) => b.isStayingNow).length,
      completed: searchAndDateFiltered.filter((b) => b.status === "completed").length,
      cancelled: searchAndDateFiltered.filter((b) => b.status === "cancelled").length,
      declined: searchAndDateFiltered.filter((b) => b.status === "declined").length,
    }),
    [searchAndDateFiltered]
  );

  // Preserve exact existing deposit/commission metrics calculation (online bookings only)
  const metrics = React.useMemo(() => {
    const validTxs = onlineBookings.filter(
      (b) =>
        (b.status === "accepted" || b.status === "completed") &&
        b.payment_status !== "awaiting_deposit"
    );
    const totalDeposits = validTxs.reduce((sum, b) => {
      const roomDeposit = Math.max(
        0,
        (b.downpayment_amount || 0) - (b.convenience_fee || 0)
      );
      return sum + roomDeposit;
    }, 0);
    const totalCommissions = validTxs.reduce(
      (sum, b) => sum + (b.commission_amount || 0),
      0
    );
    return { totalDeposits, totalCommissions };
  }, [onlineBookings]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() || statusFilter !== "all" || dateFrom || dateTo
  );

  const handleClearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setDateFrom("");
    setDateTo("");
  };

  const handleCancelOfflineBooking = async (eventId: string) => {
    if (!window.confirm("Cancel this walk-in / offline booking and free the room dates?")) {
      return;
    }
    await runCancelOffline(async () => {
      const res = await cancelHostCalendarEventAction(eventId);
      if (!res.success) {
        toast.error(res.error || "Could not cancel booking.");
        return false;
      }
      toast.success(res.message || "Booking cancelled and dates freed.");
      setSelectedBookingId(null);
      await refetch();
      queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-calendar`] });
      queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-rooms-availability`] });
      return true;
    });
  };

  const handleUpdateStatus = React.useCallback(
    async (
      bookingId: string,
      newStatus: "accepted" | "declined" | "cancelled" | "completed",
      reason?: string
    ) => {
      try {
        const res = await updateBookingStatusAction(bookingId, newStatus, reason);
        if (!res.success) throw new Error(res.error);

        // Optimistic update on cached bundle
        queryClient.setQueryData<HostBookingsBundle>(bookingsQueryKey, (old) => {
          if (!old) return old;
          return {
            ...old,
            onlineBookings: old.onlineBookings.map((b) =>
              b.id === bookingId ? { ...b, status: newStatus } : b
            ),
          };
        });

        setDeepLinkedBooking((prev) => {
          if (!prev || prev.id !== bookingId || !prev.onlineBooking) return prev;
          return toUnifiedOnlineBooking(
            { ...prev.onlineBooking, status: newStatus },
            todayManila
          );
        });

        toast.success(
          newStatus === "accepted"
            ? "Booking accepted! Guest reservation confirmed."
            : newStatus === "cancelled"
              ? "Confirmed booking was cancelled successfully."
              : newStatus === "completed"
                ? "Stay marked checked-out! Guest has been invited to rate their stay."
                : "Booking request declined."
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
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Failed to update booking status";
        toast.error(msg);
      }
    },
    [onlineBookings, queryClient, bookingsQueryKey]
  );

  const statusTabs: { id: HostBookingStatusFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: statusCounts.all },
    { id: "pending", label: "Pending", count: statusCounts.pending },
    { id: "accepted", label: "Confirmed", count: statusCounts.accepted },
    { id: "checked_in", label: "Checked-in", count: statusCounts.checked_in },
    { id: "completed", label: "Checked-out", count: statusCounts.completed },
    { id: "cancelled", label: "Cancelled", count: statusCounts.cancelled },
    { id: "declined", label: "Declined", count: statusCounts.declined },
  ];

  const isTodaySelected = dateFrom === todayManila && dateTo === todayManila;
  const next7End = addDaysToDateString(todayManila, 7);
  const isNext7Selected = dateFrom === todayManila && dateTo === next7End;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-neutral-200 pb-3.5 sm:pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-neutral-900 tracking-tight">
            {propertyType === "resort"
              ? "Resort Bookings"
              : "Guest Bookings"}
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Find any guest, filter by dates or status, and manage arrivals
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => setIsWalkInModalOpen(true)}
            variant="outline"
            className="border-neutral-300 hover:bg-neutral-50 text-xs h-10 px-3.5 font-bold flex items-center gap-1.5"
          >
            <UserCheck className="h-4 w-4 text-neutral-700" />
            <span>Record Walk-in</span>
          </Button>

          <Button
            onClick={() => setIsScannerOpen(true)}
            className="bg-black text-white hover:bg-neutral-800 text-xs h-10 px-3.5 font-bold flex items-center gap-1.5"
          >
            <QrCode className="h-4 w-4" />
            <span>Scan QR</span>
          </Button>

          <button
            type="button"
            onClick={() => refetch()}
            disabled={isLoading}
            className="flex items-center gap-1.5 text-xs font-semibold text-neutral-600 hover:text-black h-10 px-2.5 rounded-lg hover:bg-neutral-100 transition-colors"
            aria-label="Refresh bookings"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Metrics Dashboard */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
        <MetricCard
          label="Deposits Held by Panaw"
          value={`₱${metrics.totalDeposits.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`}
          subtext="Room deposits from your confirmed/completed bookings"
          icon={Wallet}
          variant="emerald"
        />
        <MetricCard
          label={`Platform Commissions (${commissionPercentage}%)`}
          value={`₱${metrics.totalCommissions.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`}
          subtext="Amount allocated to the platform"
          icon={DollarSign}
          variant="dark"
        />
      </div>

      {/* Search & Filters Panel */}
      <div className="rounded-2xl border border-neutral-200 bg-white p-3.5 sm:p-4 space-y-3.5 shadow-xs">
        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search guest, ref, phone, room"
            aria-label="Search bookings by guest name, reference, phone number, or room"
            className="w-full h-11 pl-10 pr-10 text-sm border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-black bg-neutral-50/50 focus:bg-white transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full hover:bg-neutral-200/70 text-neutral-500 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Status Filter Pills (horizontally scrollable on phone) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 no-scrollbar">
          {statusTabs.map((tab) => {
            const isActive = statusFilter === tab.id;
            const isPendingAlert = tab.id === "pending" && tab.count > 0;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`shrink-0 inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                  isActive
                    ? "bg-neutral-900 text-white border-neutral-900"
                    : isPendingAlert
                      ? "bg-white text-neutral-900 border-amber-300 hover:bg-amber-50/60"
                      : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                    isPendingAlert
                      ? "bg-amber-100 text-amber-800"
                      : isActive
                        ? "bg-white/20 text-white"
                        : "bg-neutral-100 text-neutral-600"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Date Range Filter */}
        <div className="pt-2.5 border-t border-neutral-100 flex flex-col sm:flex-row sm:items-end justify-between gap-3 min-w-0">
          <div className="grid grid-cols-2 gap-3 min-w-0 w-full sm:flex-1 sm:max-w-md">
            <div className="min-w-0">
              <label
                htmlFor={`${queryPrefix}-date-from`}
                className="block text-[11px] font-semibold text-neutral-600 mb-1 truncate"
              >
                From date
              </label>
              <DateInput
                id={`${queryPrefix}-date-from`}
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="h-10"
              />
            </div>
            <div className="min-w-0">
              <label
                htmlFor={`${queryPrefix}-date-to`}
                className="block text-[11px] font-semibold text-neutral-600 mb-1 truncate"
              >
                To date
              </label>
              <DateInput
                id={`${queryPrefix}-date-to`}
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="h-10"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDateFrom(todayManila);
                setDateTo(todayManila);
              }}
              className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                isTodaySelected
                  ? "bg-neutral-900 text-white border-neutral-900"
                  : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => {
                setDateFrom(todayManila);
                setDateTo(next7End);
              }}
              className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                isNext7Selected
                  ? "bg-neutral-900 text-white border-neutral-900"
                  : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
              }`}
            >
              Next 7 days
            </button>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="h-9 px-3 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 border border-red-200 transition-colors"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>

        {/* Sort Control */}
        <div className="pt-2.5 border-t border-neutral-100 flex items-center justify-between gap-2">
          <label
            htmlFor={`${queryPrefix}-bookings-sort`}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600 shrink-0"
          >
            <ArrowUpDown className="h-3.5 w-3.5 text-neutral-500" />
            <span>Sort by</span>
          </label>
          <select
            id={`${queryPrefix}-bookings-sort`}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as HostBookingSortOption)}
            aria-label="Sort bookings"
            className="h-9 min-w-0 max-w-[220px] flex-1 sm:flex-initial sm:w-52 rounded-xl border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-800 focus:outline-none focus:ring-2 focus:ring-black transition-colors"
          >
            <option value="newest_booked">Newest booked</option>
            <option value="oldest_booked">Oldest booked</option>
            <option value="checkin_soonest">Check-in: soonest first</option>
          </select>
        </div>
      </div>

      {/* Pending Approval Callout Banner */}
      {!isLoading &&
        !isError &&
        statusCounts.pending > 0 &&
        statusFilter !== "pending" && (
          <button
            type="button"
            onClick={() => setStatusFilter("pending")}
            className="w-full flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-xs sm:text-sm font-semibold text-amber-900 hover:bg-amber-100/80 transition-colors"
          >
            <span className="flex items-start sm:items-center gap-2 min-w-0">
              <Clock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
              <span className="leading-snug">
                {statusCounts.pending} pending booking{" "}
                {statusCounts.pending === 1 ? "request" : "requests"} waiting for
                your approval. Tap to view.
              </span>
            </span>
            <ChevronRight className="h-4 w-4 text-amber-700 shrink-0" />
          </button>
        )}

      {/* Results Count */}
      {!isLoading && !isError && unifiedBookings.length > 0 && (
        <div className="flex items-center justify-between px-1 text-xs text-neutral-600">
          <span>
            Showing <strong className="text-neutral-900">{filteredBookings.length}</strong>{" "}
            {filteredBookings.length === 1 ? "booking" : "bookings"}
            {hasActiveFilters ? ` (filtered from ${unifiedBookings.length})` : ""}
          </span>
          <span className="text-[11px] text-neutral-500">
            Tap any booking for details
          </span>
        </div>
      )}

      {/* Bookings List / Loading / Error / Empty */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-neutral-200 bg-white p-4 space-y-3"
            >
              <div className="flex justify-between">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-5 w-20" />
              </div>
              <Skeleton className="h-4 w-56" />
              <Skeleton className="h-4 w-36" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-center space-y-3">
          <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-red-900">
              Could not load bookings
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
      ) : filteredBookings.length === 0 ? (
        <EmptyState
          icon={Ticket}
          title="No bookings found"
          description={
            hasActiveFilters
              ? "No bookings match your current search or filters. Try clearing your filters to see all bookings."
              : "When guests book online or you record a walk-in, their bookings will appear here."
          }
          actionLabel={hasActiveFilters ? "Clear filters" : "Refresh List"}
          onAction={hasActiveFilters ? handleClearFilters : () => refetch()}
        />
      ) : (
        <div className="space-y-2.5">
          {filteredBookings.map((booking) => {
            const statusInfo = getStatusBadgeInfo(booking);
            const StatusIcon = statusInfo.icon;
            const nights = countNights(booking.checkInDate, booking.checkOutDate);
            const formattedCreatedAt = formatManilaDateTime(booking.createdAt);

            return (
              <button
                key={booking.id}
                type="button"
                onClick={() => setSelectedBookingId(booking.id)}
                className={`w-full text-left rounded-2xl border bg-white p-4 shadow-xs transition-all active:scale-[0.995] hover:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-black ${
                  booking.status === "pending"
                    ? "border-amber-300 ring-1 ring-amber-200/70"
                    : "border-neutral-200"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Row 1: Guest Name + Source Badge */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-base text-neutral-900 truncate">
                        {booking.guestName}
                      </span>
                      <span
                        className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${getSourceBadgeStyle(
                          booking.source
                        )}`}
                      >
                        {booking.source}
                      </span>
                    </div>

                    {/* Row 2: Room + Ref + Phone */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-600">
                      <span className="inline-flex items-center gap-1 font-semibold text-neutral-800">
                        <BedDouble className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
                        {booking.roomName}
                      </span>
                      <span className="font-mono text-[11px] text-neutral-500">
                        {booking.referenceCode}
                      </span>
                      {booking.guestPhone && (
                        <span className="inline-flex items-center gap-1 text-neutral-600">
                          <Phone className="h-3 w-3 text-neutral-400 shrink-0" />
                          {booking.guestPhone}
                        </span>
                      )}
                    </div>

                    {/* Row 3: Dates */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-neutral-700 pt-0.5">
                      <CalendarDays className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
                      <span>
                        {formatManilaDateRange(
                          booking.checkInDate,
                          booking.checkOutDate
                        )}
                      </span>
                      <span className="text-neutral-400">•</span>
                      <span className="text-neutral-500">
                        {nights} {nights === 1 ? "night" : "nights"}
                      </span>
                    </div>

                    {/* Row 4: Booked / Recorded Timestamp (Asia/Manila) */}
                    {formattedCreatedAt && (
                      <div className="flex items-center gap-1 text-[11px] text-neutral-500">
                        <Clock className="h-3 w-3 text-neutral-400 shrink-0" />
                        <span className="truncate">
                          {booking.kind === "online" ? "Booked" : "Recorded"}{" "}
                          {formattedCreatedAt}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Right Column: Status + Chevron */}
                  <div className="flex flex-col items-end justify-between gap-2 shrink-0">
                    <Badge variant={statusInfo.variant} className="gap-1 text-xs">
                      <StatusIcon className="h-3 w-3" />
                      <span>{statusInfo.label}</span>
                    </Badge>
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-neutral-500">
                      Details
                      <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Booking Details Modal */}
      <Dialog
        open={!!selectedBooking}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedBookingId(null);
            setDeepLinkedBooking(null);
            clearBookingQueryParam();
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          {selectedBooking?.kind === "online" && selectedBooking.onlineBooking ? (
            <>
              <DialogHeader className="pb-2">
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <span>Booking Details</span>
                  <span className="font-mono text-xs font-semibold text-neutral-500">
                    {selectedBooking.referenceCode}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Online Panaw reservation •{" "}
                  {formatManilaDateRange(
                    selectedBooking.checkInDate,
                    selectedBooking.checkOutDate
                  )}
                </DialogDescription>
              </DialogHeader>
              <OwnerBookingCard
                booking={selectedBooking.onlineBooking}
                onUpdateStatus={handleUpdateStatus}
                onViewPayoutReceipt={(path) => setViewReceiptPath(path)}
                chatHrefPrefix={`/${queryPrefix}/chat`}
                className="border-0 shadow-none p-0 ring-0"
              />
            </>
          ) : selectedBooking?.kind === "offline" && selectedBooking.offlineBooking ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex flex-wrap items-center gap-2">
                  <span>{selectedBooking.guestName}</span>
                  <span
                    className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${getSourceBadgeStyle(
                      selectedBooking.source
                    )}`}
                  >
                    {selectedBooking.source}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Offline booking record • Ref {selectedBooking.referenceCode}
                </DialogDescription>
                {formatManilaDateTime(selectedBooking.createdAt) && (
                  <p className="flex items-center gap-1.5 text-[11px] text-neutral-500 pt-0.5">
                    <Clock className="h-3 w-3 text-neutral-400 shrink-0" />
                    <span>
                      Recorded {formatManilaDateTime(selectedBooking.createdAt)}
                    </span>
                  </p>
                )}
              </DialogHeader>

              <div className="space-y-4 pt-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Room
                    </p>
                    <p className="font-bold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <BedDouble className="h-4 w-4 text-neutral-600" />
                      {selectedBooking.roomName}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Status
                    </p>
                    <div className="mt-1">
                      {(() => {
                        const info = getStatusBadgeInfo(selectedBooking);
                        const Icon = info.icon;
                        return (
                          <Badge variant={info.variant} className="gap-1 text-xs">
                            <Icon className="h-3 w-3" />
                            <span>{info.label}</span>
                          </Badge>
                        );
                      })()}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-in
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedBooking.checkInDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Check-out
                    </p>
                    <p className="font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                      {formatManilaDate(selectedBooking.checkOutDate)} (
                      {countNights(
                        selectedBooking.checkInDate,
                        selectedBooking.checkOutDate
                      )}{" "}
                      nights)
                    </p>
                  </div>
                </div>

                {selectedBooking.guestPhone && (
                  <div className="flex items-center justify-between rounded-xl border border-neutral-200 p-3.5">
                    <div>
                      <p className="text-[11px] font-semibold uppercase text-neutral-500">
                        Guest Phone
                      </p>
                      <p className="text-sm font-semibold text-neutral-900 mt-0.5">
                        {selectedBooking.guestPhone}
                      </p>
                    </div>
                    <a
                      href={`tel:${selectedBooking.guestPhone.replace(/\s+/g, "")}`}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      Call
                    </a>
                  </div>
                )}

                {selectedBooking.guestCount && (
                  <div className="rounded-xl border border-neutral-200 p-3.5">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Guests
                    </p>
                    <p className="text-sm font-semibold text-neutral-900 mt-0.5 flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-neutral-500" />
                      {selectedBooking.guestCount}{" "}
                      {selectedBooking.guestCount === 1 ? "guest" : "guests"}
                    </p>
                  </div>
                )}

                {selectedBooking.offlineBooking.amount_paid && (
                  <div className="rounded-xl border border-neutral-200 p-3.5">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Amount Paid (Recorded by Host)
                    </p>
                    <p className="text-sm font-bold text-neutral-900 mt-0.5">
                      ₱{selectedBooking.offlineBooking.amount_paid}
                    </p>
                  </div>
                )}

                {selectedBooking.offlineBooking.notes && (
                  <div className="rounded-xl border border-neutral-200 p-3.5">
                    <p className="text-[11px] font-semibold uppercase text-neutral-500">
                      Notes
                    </p>
                    <p className="text-sm text-neutral-700 mt-0.5 whitespace-pre-wrap">
                      {selectedBooking.offlineBooking.notes}
                    </p>
                  </div>
                )}

                {selectedBooking.offlineBooking.event_status === "active" ? (
                  <div className="pt-2 border-t border-neutral-100 flex justify-end">
                    <SubmitButton
                      type="button"
                      variant="outline"
                      isLoading={isCancellingOffline}
                      isSlow={isSlowCancelOffline}
                      loadingLabel="Cancelling..."
                      slowLabel="Still cancelling... please wait"
                      icon={<XCircle className="h-4 w-4" />}
                      onClick={() =>
                        handleCancelOfflineBooking(selectedBooking.offlineBooking!.id)
                      }
                      className="min-w-[205px] border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 h-10 text-xs font-semibold"
                    >
                      Cancel Booking & Free Dates
                    </SubmitButton>
                  </div>
                ) : (
                  <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 text-xs text-neutral-600">
                    This booking was cancelled. Its dates are free again.
                  </div>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* QR Check-in Scanner Modal */}
      <QRCheckinScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onCheckinSuccess={() => refetch()}
        bookings={onlineBookings}
      />

      {/* Payout Receipt Modal */}
      <OwnerViewPayoutModal
        isOpen={!!viewReceiptPath}
        onClose={() => setViewReceiptPath(null)}
        receiptPath={viewReceiptPath}
      />

      {/* Walk-in Booking Modal */}
      <CalendarEventModal
        isOpen={isWalkInModalOpen}
        onClose={() => setIsWalkInModalOpen(false)}
        onSuccess={() => {
          refetch();
          queryClient.invalidateQueries({ queryKey: [`${queryPrefix}-calendar`] });
          queryClient.invalidateQueries({
            queryKey: [`${queryPrefix}-rooms-availability`],
          });
        }}
        propertyId={bundle?.propertyId || ""}
        rooms={bundle?.rooms || []}
        initialEventType="offline_booking"
      />
    </div>
  );
}
