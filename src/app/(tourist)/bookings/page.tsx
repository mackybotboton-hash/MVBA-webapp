"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Ticket,
  RefreshCw,
  Plus,
  WifiOff,
  Wifi,
  QrCode,
  ShieldCheck,
  Star,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Logo } from "@/components/shared/logo";
import {
  BookingCard,
  type BookingData,
} from "@/components/tourist/booking-card";
import { EmptyState } from "@/components/tourist/empty-state";
import { LoadingLogo } from "@/components/shared/loading-logo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DigitalBoardingPassModal } from "@/components/tourist/digital-boarding-pass-modal";
import { GCashDepositModal } from "@/components/tourist/gcash-deposit-modal";
import { TouristReviewModal } from "@/components/tourist/tourist-review-modal";
import { TouristViewPaymentModal } from "@/components/tourist/tourist-view-payment-modal";
import { submitDepositReceiptAction, cancelBookingAction } from "@/app/actions/booking-actions";
import { useOfflineBoardingPasses } from "@/hooks/use-offline-boarding-passes";
import { useAuth } from "@/hooks/use-auth";
import { BoardingPassData } from "@/lib/boarding-pass-generator";

type BookingFilterTab =
  | "all"
  | "pending"
  | "awaiting_deposit"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "offline";

function TouristBookingsContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const deepLinkBookingId = searchParams.get("booking")?.trim() || null;

  const [bookings, setBookings] = React.useState<BookingData[]>([]);
  const [highlightedBookingId, setHighlightedBookingId] = React.useState<string | null>(null);
  const lastHandledDeepLinkRef = React.useRef<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<BookingFilterTab>("all");
  const [selectedPassBooking, setSelectedPassBooking] =
    React.useState<BoardingPassData | null>(null);
  const [selectedDepositBooking, setSelectedDepositBooking] =
    React.useState<BookingData | null>(null);
  const [selectedPaymentBooking, setSelectedPaymentBooking] =
    React.useState<BookingData | null>(null);
  const [selectedReviewBooking, setSelectedReviewBooking] =
    React.useState<BookingData | null>(null);

  const {
    cachedPasses,
    isOnline,
    loadCachedPasses,
    syncPasses,
    hasPass,
    removePass,
  } = useOfflineBoardingPasses();

  const { user, profile, isLoading: authLoading } = useAuth();

  const clearBookingQueryParam = React.useCallback(() => {
    if (!searchParams.has("booking")) return;
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("booking");
    const qs = nextParams.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  // Deep-link: ?booking=<id> highlights and scrolls to the tourist's own booking
  React.useEffect(() => {
    if (!deepLinkBookingId || isLoading || !user?.id) return;
    if (lastHandledDeepLinkRef.current === deepLinkBookingId) return;
    lastHandledDeepLinkRef.current = deepLinkBookingId;

    const match = bookings.find((b) => b.id === deepLinkBookingId);
    if (!match) {
      toast.error("Booking not found or you don't have access to it.");
      clearBookingQueryParam();
      return;
    }

    setActiveTab("all");
    setHighlightedBookingId(match.id);
    setTimeout(() => {
      document
        .getElementById(`tourist-booking-${match.id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 100);
  }, [deepLinkBookingId, isLoading, user?.id, bookings, clearBookingQueryParam]);

  const userName =
    profile?.full_name ||
    user?.user_metadata?.full_name ||
    user?.email?.split("@")[0] ||
    "Tourist Guest";

  const fetchBookings = React.useCallback(
    async (isSilent = false) => {
      if (authLoading) return;
      
      if (!user) {
        setBookings([]);
        setIsLoading(false);
        return;
      }

      if (!isSilent) {
        setIsLoading(true);
      }

      try {
        const supabase = createClient();

        // Fetch bookings joined with room and property
        const { data, error } = await supabase
          .from("bookings")
          .select(`
            id,
            check_in_date,
            check_out_date,
            guest_count,
            total_price,
            status,
            payment_status,
            downpayment_amount,
            commission_amount,
            convenience_fee,
            receipt_url,
            created_at,
            cancelled_by,
            cancelled_at,
            cancellation_reason,
            cancellation_policy,
            refund_total,
            deposit_refund_amount,
            fee_refund_amount,
            refund_gcash_number,
            panaw_refund_status,
            host_refund_status,
            panaw_refund_receipt_url,
            host_refund_receipt_url,
            panaw_refund_amount,
            host_refund_amount,
            refund_issue_reported_at,
            refund_issue_reason,
            booking_addons (
              price_at_booking,
              commission_amount,
              extra_services(name)
            ),
            rooms (
              id,
              name,
              properties (
                id,
                name,
                type,
                owner_id
              )
            )
          `)
          .eq("tourist_id", user.id)
          .order("created_at", { ascending: false });

        if (error) {
          if (!navigator.onLine) {
            toast.info("Offline mode active. Displaying saved passes.");
          } else {
            toast.error("Failed to load bookings.");
          }
        } else {
          // Fetch reviews by this tourist to show rating badges and track unreviewed stays
          const { data: userReviews } = await supabase
            .from("reviews")
            .select("id, booking_id, rating, comment")
            .eq("tourist_id", user.id);

          const reviewMap = new Map<
            string,
            { id: string; rating: number; comment?: string | null }
          >();
          (userReviews || []).forEach((r: any) => {
            if (r.booking_id) {
              reviewMap.set(r.booking_id, {
                id: r.id,
                rating: Number(r.rating || 5),
                comment: r.comment,
              });
            }
          });

          const mapped: BookingData[] = (data || []).map((b: any) => ({
            id: b.id,
            property_id: b.rooms?.properties?.id,
            property_name: b.rooms?.properties?.name || "Bretania Island Stay",
            property_type: b.rooms?.properties?.type,
            room_name: b.rooms?.name || "Standard Accommodation",
            check_in_date: b.check_in_date,
            check_out_date: b.check_out_date,
            guest_count: b.guest_count,
            total_price: Number(b.total_price),
            downpayment_amount: Number(b.downpayment_amount),
            commission_amount: Number(b.commission_amount || 0),
            convenience_fee: Number(b.convenience_fee || 0),
            addons: (b.booking_addons || []).map((a: any) => ({
              name: a.extra_services?.name || "Add-on",
              price: Number(a.price_at_booking || 0),
              commission: Number(a.commission_amount || 0),
            })),
            payment_status: b.payment_status,
            receipt_url: b.receipt_url,
            status: b.status,
            owner_id: b.rooms?.properties?.owner_id,
            cancelled_by: b.cancelled_by,
            cancelled_at: b.cancelled_at,
            cancellation_reason: b.cancellation_reason,
            cancellation_policy: b.cancellation_policy,
            refund_total: b.refund_total != null ? Number(b.refund_total) : null,
            deposit_refund_amount: b.deposit_refund_amount != null ? Number(b.deposit_refund_amount) : null,
            fee_refund_amount: b.fee_refund_amount != null ? Number(b.fee_refund_amount) : null,
            refund_gcash_number: b.refund_gcash_number,
            panaw_refund_status: b.panaw_refund_status,
            host_refund_status: b.host_refund_status,
            panaw_refund_receipt_url: b.panaw_refund_receipt_url,
            host_refund_receipt_url: b.host_refund_receipt_url,
            panaw_refund_amount: b.panaw_refund_amount != null ? Number(b.panaw_refund_amount) : null,
            host_refund_amount: b.host_refund_amount != null ? Number(b.host_refund_amount) : null,
            refund_issue_reported_at: b.refund_issue_reported_at,
            refund_issue_reason: b.refund_issue_reason,
            review: reviewMap.get(b.id) || null,
          }));
          setBookings(mapped);

          // Authoritatively sync confirmed & completed reservations for offline island boarding
          // Strictly filters out cancelled or unverified bookings so cache stays clean
          const passesToCache: BoardingPassData[] = mapped
            .filter(
              (b) =>
                b.status !== "cancelled" &&
                (b.status === "completed" ||
                  (b.status === "accepted" && b.payment_status === "verified"))
            )
            .map((b) => ({
              id: b.id,
              property_name: b.property_name,
              room_name: b.room_name,
              guest_name: userName,
              check_in: b.check_in_date,
              check_out: b.check_out_date,
              guests_count: b.guest_count,
              total_price: b.total_price,
              status: b.status,
              reference_code: `PANAW-${b.id.slice(0, 4).toUpperCase()}`,
            }));

          syncPasses(passesToCache);
        }
      } catch {
        if (!navigator.onLine) {
          toast.info("Offline mode active. Saved passes are available.");
          const offlinePasses = loadCachedPasses();
          if (offlinePasses.length > 0) {
            const offlineFallback: BookingData[] = offlinePasses.map((p) => ({
              id: p.id,
              property_name: p.property_name || "Bretania Island Stay",
              room_name: p.room_name || "Standard Accommodation",
              check_in_date: p.check_in,
              check_out_date: p.check_out,
              guest_count: p.guests_count,
              total_price: p.total_price,
              status: (p.status as any) || "accepted",
              payment_status: "verified",
            }));
            setBookings(offlineFallback);
          }
        } else {
          toast.error("An error occurred while loading your bookings.");
        }
      } finally {
        setIsLoading(false);
      }
    },
    [authLoading, user, userName, syncPasses, loadCachedPasses]
  );

  const fetchBookingsRef = React.useRef(fetchBookings);
  React.useEffect(() => {
    fetchBookingsRef.current = fetchBookings;
  }, [fetchBookings]);

  React.useEffect(() => {
    if (authLoading) return;
    
    if (!user) {
      setBookings([]);
      setIsLoading(false);
      return;
    }

    // Initial load
    fetchBookingsRef.current(false);

    // Set up Realtime listener once per authenticated user
    const supabase = createClient();
    const channel = supabase
      .channel(`bookings_tourist_${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: `tourist_id=eq.${user.id}`,
        },
        () => {
          // Silent refresh on Realtime update without full-screen loading flash
          fetchBookingsRef.current(true);
        }
      )
      .subscribe();
    
    return () => {
      supabase.removeChannel(channel);
    };
  }, [user?.id, authLoading]);

  const handleCancelBooking = async (
    bookingId: string,
    details?: { reason: string; refundGcashNumber?: string }
  ) => {
    try {
      const res = await cancelBookingAction({
        bookingId,
        reason: details?.reason || "Cancelled by guest",
        refundGcashNumber: details?.refundGcashNumber,
      });
      if (!res.success) {
        throw new Error(res.error);
      }
      // Immediately purge the cancelled pass from local offline cache
      removePass(bookingId);
      toast.success("Booking cancelled successfully", {
        description:
          res.data?.refund_total && Number(res.data.refund_total) > 0
            ? `Estimated refund of ₱${Number(res.data.refund_total).toLocaleString()} scheduled for GCash.`
            : "The reservation has been cancelled.",
      });
      await fetchBookings(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to cancel booking. Please try again.");
      throw err;
    }
  };

  const filteredBookings = React.useMemo(() => {
    if (activeTab === "all") return bookings;
    if (activeTab === "offline") {
      // Return bookings that are in the offline cache and strictly confirmed/completed
      return bookings.filter(
        (b) =>
          hasPass(b.id) &&
          b.status !== "cancelled" &&
          (b.status === "completed" ||
            (b.status === "accepted" && b.payment_status === "verified"))
      );
    }
    if (activeTab === "awaiting_deposit") {
      return bookings.filter((b) => b.status === "accepted" && b.payment_status !== "verified");
    }
    if (activeTab === "confirmed") {
      return bookings.filter((b) => b.status === "accepted" && b.payment_status === "verified");
    }
    return bookings.filter((b) => b.status === activeTab);
  }, [bookings, activeTab, hasPass]);

  const counts = React.useMemo(() => {
    return {
      all: bookings.length,
      pending: bookings.filter((b) => b.status === "pending").length,
      awaiting_deposit: bookings.filter((b) => b.status === "accepted" && b.payment_status !== "verified").length,
      confirmed: bookings.filter((b) => b.status === "accepted" && b.payment_status === "verified").length,
      completed: bookings.filter((b) => b.status === "completed").length,
      cancelled: bookings.filter((b) => b.status === "cancelled").length,
      offline: cachedPasses.filter((p) => p.status !== "cancelled").length,
    };
  }, [bookings, cachedPasses]);

  // Find any completed or checked-out stay awaiting review
  const pendingReviewBooking = React.useMemo(() => {
    const now = new Date();
    return bookings.find((b) => {
      if (b.status === "cancelled" || b.review) return false;
      const isCompleted = b.status === "completed";
      const isCheckedOut =
        b.status === "accepted" &&
        b.payment_status === "verified" &&
        new Date(b.check_out_date) <= now;
      return isCompleted || isCheckedOut;
    });
  }, [bookings]);

  return (
    <div className="min-h-screen bg-white">
      {/* Top Header */}
      <header className="sticky top-0 z-40 w-full border-b border-neutral-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-4">
            <Logo size="small" />
            <span className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
              My Reservations
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* Offline indicator badge in header */}
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-medium">
                <WifiOff className="h-3 w-3" />
                Offline
              </span>
            )}

            <Link href="/">
              <Button
                size="sm"
                className="bg-black text-white hover:bg-neutral-800 text-xs h-8 px-3"
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Book New Stay
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-3.5 sm:px-6 py-4 sm:py-6 space-y-4 sm:space-y-5">
        {/* Offline Banner Callout when disconnected */}
        {!isOnline && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs animate-in fade-in">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-amber-100 text-amber-800 shrink-0 mt-0.5">
                <WifiOff className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold">You are currently offline</h3>
                <p className="text-xs text-amber-700 mt-0.5">
                  No cellular signal needed. Your {cachedPasses.length} saved boarding pass{cachedPasses.length === 1 ? "" : "es"} are securely stored on your device and ready to present at the dock.
                </p>
              </div>
            </div>

            {cachedPasses.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setActiveTab("offline")}
                className="border-amber-300 bg-white text-amber-900 hover:bg-amber-100 text-xs h-8 font-semibold shrink-0"
              >
                View Offline Passes ({cachedPasses.filter((p) => p.status !== "cancelled").length})
              </Button>
            )}
          </div>
        )}

        {/* Post-Checkout Review Callout Banner */}
        {pendingReviewBooking && (
          <div className="p-4 rounded-2xl bg-linear-to-r from-amber-50 to-orange-50 border border-amber-200/80 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-in fade-in">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-amber-100/80 text-amber-800 shrink-0 mt-0.5">
                <Star className="h-5 w-5 fill-amber-400 text-amber-500" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-200/60 text-amber-900 px-2 py-0.5 rounded-full">
                    Completed Stay
                  </span>
                  <span className="text-xs text-amber-800 font-medium">#{pendingReviewBooking.id.slice(0, 8)}</span>
                </div>
                <h3 className="text-sm font-bold text-neutral-900 mt-0.5">
                  How was your stay at {pendingReviewBooking.property_name}?
                </h3>
                <p className="text-xs text-neutral-600 mt-0.5">
                  Your review helps local island hosts, boat operators, and fellow Bretania travelers.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              onClick={() => setSelectedReviewBooking(pendingReviewBooking)}
              className="bg-neutral-900 hover:bg-black text-white text-xs h-9 px-4 font-semibold rounded-xl shadow-xs shrink-0 self-stretch sm:self-auto cursor-pointer"
            >
              <Star className="h-3.5 w-3.5 mr-1.5 fill-amber-400 text-amber-400" />
              Rate Your Stay
            </Button>
          </div>
        )}

        {/* Page Title & Context */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-neutral-900 tracking-tight">
                My Bookings
              </h1>
              {cachedPasses.length > 0 && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                  <ShieldCheck className="h-3 w-3" />
                  {cachedPasses.length} Pass{cachedPasses.length === 1 ? "" : "es"} Cached Offline
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-neutral-600 mt-1">
              Manage your upcoming island stays and access instant digital boarding passes
            </p>
          </div>

          <button
            onClick={() => {
              setIsRefreshing(true);
              fetchBookings(true).finally(() => setIsRefreshing(false));
            }}
            disabled={isLoading || isRefreshing}
            className="flex items-center gap-1.5 text-xs text-neutral-600 hover:text-black font-medium self-start sm:self-auto transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading || isRefreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {/* Status Segment Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide border-b border-neutral-200 pb-2">
          {[
            { id: "all", label: "All Bookings", count: counts.all },
            { id: "pending", label: "Pending", count: counts.pending },
            { id: "awaiting_deposit", label: "Awaiting Deposit", count: counts.awaiting_deposit },
            { id: "confirmed", label: "Confirmed", count: counts.confirmed },
            { id: "completed", label: "Completed", count: counts.completed },
            { id: "cancelled", label: "Cancelled", count: counts.cancelled },
            ...(cachedPasses.length > 0
              ? [{ id: "offline", label: "Offline Passes", icon: WifiOff, count: counts.offline }]
              : []),
          ].map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as BookingFilterTab)}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all shrink-0 select-none ${
                  isSelected
                    ? "bg-black text-white shadow-xs"
                    : "border border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300"
                }`}
              >
                {(() => {
                  const Icon = (tab as any).icon;
                  return Icon ? <Icon className="h-3.5 w-3.5 mr-0.5" /> : null;
                })()}
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                    isSelected
                      ? "bg-neutral-800 text-neutral-200"
                      : "bg-neutral-100 text-neutral-600"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Content: Loading Skeleton, Empty State, or Booking Cards List */}
        {isLoading || authLoading ? (
          <div className="flex flex-col items-center justify-center py-10 sm:py-14">
            <LoadingLogo size="large" />
            <p className="mt-3 text-xs sm:text-sm font-semibold tracking-wider uppercase text-neutral-400 animate-pulse">
              Loading your reservations
            </p>
          </div>
        ) : filteredBookings.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title={
              activeTab === "all"
                ? "No reservations found"
                : activeTab === "offline"
                ? "No offline boarding passes cached"
                : `No ${activeTab} reservations`
            }
            description={
              activeTab === "all"
                ? "You haven't requested any bookings yet. Explore accredited homestays and resorts in Bretania to plan your next island trip."
                : activeTab === "offline"
                ? "Boarding passes are automatically saved to your device when your reservation is confirmed."
                : `You currently do not have any bookings marked as ${activeTab}.`
            }
            actionLabel="Discover Stays in Bretania"
            onAction={() => (window.location.href = "/")}
            secondaryActionLabel="Refresh"
            onSecondaryAction={() => {
              setIsRefreshing(true);
              fetchBookings(true).finally(() => setIsRefreshing(false));
            }}
          />
        ) : (
          <div className="space-y-4">
            {filteredBookings.map((booking) => (
              <div
                key={booking.id}
                id={`tourist-booking-${booking.id}`}
                onClick={() => {
                  if (highlightedBookingId === booking.id) {
                    setHighlightedBookingId(null);
                    clearBookingQueryParam();
                  }
                }}
                className={`relative rounded-2xl transition-all ${
                  highlightedBookingId === booking.id
                    ? "ring-2 ring-black ring-offset-2"
                    : ""
                }`}
              >
                <BookingCard
                  booking={booking}
                  onCancelBooking={handleCancelBooking}
                  onViewBoardingPass={(b) =>
                    setSelectedPassBooking({
                      id: b.id,
                      property_name: b.property_name,
                      room_name: b.room_name,
                      guest_name: userName,
                      check_in: b.check_in_date,
                      check_out: b.check_out_date,
                      guests_count: b.guest_count,
                      total_price: b.total_price,
                      status: b.status,
                      reference_code: `PANAW-${b.id.slice(0, 4).toUpperCase()}`,
                    })
                  }
                  onViewPayment={(b) => setSelectedPaymentBooking(b)}
                  onPayDeposit={(b) => setSelectedDepositBooking(b)}
                  onRateStay={(b) => setSelectedReviewBooking(b)}
                />
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Digital Boarding Pass QR Modal */}
      <DigitalBoardingPassModal
        isOpen={!!selectedPassBooking}
        onClose={() => setSelectedPassBooking(null)}
        booking={selectedPassBooking}
      />

      {/* GCash Deposit Modal */}
      <GCashDepositModal
        isOpen={!!selectedDepositBooking}
        onClose={() => setSelectedDepositBooking(null)}
        bookingId={selectedDepositBooking?.id || ""}
        amount={selectedDepositBooking?.downpayment_amount}
        onUploadComplete={async (payload) => {
          if (!selectedDepositBooking) return;
          const supabase = createClient();

          try {
            const fileExt = payload.receiptFile.name.split(".").pop();
            const filePath = `${selectedDepositBooking.id}-${Date.now()}.${fileExt}`;

            const { data: uploadData, error: uploadError } = await supabase.storage
              .from("payment-receipts")
              .upload(filePath, payload.receiptFile);

            if (uploadError) throw uploadError;

            const result = await submitDepositReceiptAction({
              bookingId: selectedDepositBooking.id,
              receiptPath: uploadData.path,
              referenceNumber: payload.referenceNumber,
            });

            if (!result.success) {
              throw new Error(result.error || "Failed to record payment");
            }

            toast.success("Payment submitted successfully!");
            await fetchBookings(true);
          } catch (error) {
            console.error("Failed to upload deposit:", error);
            throw error;
          }
        }}
      />

      {/* Rate Stay Modal */}
      <TouristReviewModal
        isOpen={!!selectedReviewBooking}
        onClose={() => setSelectedReviewBooking(null)}
        booking={selectedReviewBooking}
        onSuccess={async () => {
          await fetchBookings(true);
        }}
      />

      {/* View Payment Modal */}
      <TouristViewPaymentModal
        isOpen={!!selectedPaymentBooking}
        onClose={() => setSelectedPaymentBooking(null)}
        booking={selectedPaymentBooking}
      />
    </div>
  );
}

export default function TouristBookingsPage() {
  return (
    <React.Suspense fallback={null}>
      <TouristBookingsContent />
    </React.Suspense>
  );
}
