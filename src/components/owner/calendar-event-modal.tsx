"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  X,
  CalendarRange,
  Save,
  UserCheck,
  Wrench,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { DateInput } from "@/components/ui/date-input";
import { useSubmitGuard } from "@/hooks/use-submit-guard";
import {
  createHostCalendarEventAction,
  createHostMultiRoomBlockAction,
  type HostBookingSource,
} from "@/app/actions/host-availability-actions";
import {
  addDaysToDateString,
  extractDateString,
  getTodayInManila,
} from "@/lib/manila-date";

interface CalendarEventModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  propertyId: string;
  rooms: { id: string; name: string; max_capacity?: number }[];
  initialEventType?: "offline_booking" | "maintenance" | "personal";
  initialRoomId?: string;
  initialStartDate?: string;
  initialEndDate?: string;
}

export function CalendarEventModal({
  isOpen,
  onClose,
  onSuccess,
  rooms,
  initialEventType = "offline_booking",
  initialRoomId,
  initialStartDate,
  initialEndDate,
}: CalendarEventModalProps) {
  const {
    isSubmitting,
    isSlow,
    run: runSubmit,
    reset: resetSubmit,
  } = useSubmitGuard({ slowAfterMs: 8000 });
  const [modalMode, setModalMode] = React.useState<"walk_in" | "maintenance">(
    initialEventType === "offline_booking" ? "walk_in" : "maintenance"
  );

  // Walk-in / Facebook booking form state
  const [walkInRoomId, setWalkInRoomId] = React.useState("");
  const [guestName, setGuestName] = React.useState("");
  const [guestPhone, setGuestPhone] = React.useState("");
  const [guestCount, setGuestCount] = React.useState("1");
  const [bookingSource, setBookingSource] =
    React.useState<HostBookingSource>("walk_in");
  const [amountPaid, setAmountPaid] = React.useState("");
  const [walkInStartDate, setWalkInStartDate] = React.useState("");
  const [walkInEndDate, setWalkInEndDate] = React.useState("");
  const [walkInNotes, setWalkInNotes] = React.useState("");

  // Blocked / Maintenance form state
  const [blockRoomId, setBlockRoomId] = React.useState("all");
  const [blockTitle, setBlockTitle] = React.useState("");
  const [blockType, setBlockType] = React.useState<"maintenance" | "personal">(
    "maintenance"
  );
  const [blockStartDate, setBlockStartDate] = React.useState("");
  const [blockEndDate, setBlockEndDate] = React.useState("");
  const [blockNotes, setBlockNotes] = React.useState("");
  const [multiBlockSummary, setMultiBlockSummary] = React.useState<{
    blockedRooms: string[];
    skippedRooms: { roomName: string; reason: string }[];
  } | null>(null);

  React.useEffect(() => {
    if (!isOpen) return;

    setModalMode(
      initialEventType === "offline_booking" ? "walk_in" : "maintenance"
    );

    const today = getTodayInManila();
    const start = extractDateString(initialStartDate) || today;
    const rawEnd = extractDateString(initialEndDate);
    const end =
      rawEnd && rawEnd > start ? rawEnd : addDaysToDateString(start, 1);

    const validInitialRoom =
      initialRoomId && rooms.some((r) => r.id === initialRoomId)
        ? initialRoomId
        : rooms.length > 0
          ? rooms[0].id
          : "";

    setWalkInRoomId(validInitialRoom);
    setGuestName("");
    setGuestPhone("");
    setGuestCount("1");
    setBookingSource("walk_in");
    setAmountPaid("");
    setWalkInStartDate(start);
    setWalkInEndDate(end);
    setWalkInNotes("");

    setBlockRoomId(initialRoomId && validInitialRoom ? validInitialRoom : "all");
    setBlockTitle("");
    setBlockType(initialEventType === "personal" ? "personal" : "maintenance");
    setBlockStartDate(start);
    setBlockEndDate(end);
    setBlockNotes("");
    setMultiBlockSummary(null);
    resetSubmit();
  }, [isOpen, initialEventType, initialRoomId, initialStartDate, initialEndDate, rooms, resetSubmit]);

  if (!isOpen) return null;

  const selectedRoom = rooms.find((r) => r.id === walkInRoomId);

  const handleSubmitWalkIn = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!walkInRoomId || walkInRoomId === "all") {
      toast.error("Please select a specific room for this guest.");
      return;
    }

    if (!guestName.trim()) {
      toast.error("Please enter the guest name.");
      return;
    }

    if (!walkInStartDate || !walkInEndDate) {
      toast.error("Please select both check-in and check-out dates.");
      return;
    }

    if (walkInStartDate >= walkInEndDate) {
      toast.error("Check-out date must be after check-in date (at least 1 night).");
      return;
    }

    const parsedGuests = Number.parseInt(guestCount, 10);
    if (!Number.isFinite(parsedGuests) || parsedGuests < 1) {
      toast.error("Number of guests must be at least 1.");
      return;
    }

    let parsedAmount: number | null = null;
    if (amountPaid.trim() !== "") {
      const n = Number(amountPaid);
      if (!Number.isFinite(n) || n < 0) {
        toast.error("Amount paid must be 0 or greater.");
        return;
      }
      parsedAmount = n;
    }

    await runSubmit(
      async () => {
        const res = await createHostCalendarEventAction({
          roomId: walkInRoomId,
          eventType: "offline_booking",
          startDate: walkInStartDate,
          endDate: walkInEndDate,
          guestName: guestName.trim(),
          guestPhone: guestPhone.trim() || undefined,
          guestCount: parsedGuests,
          bookingSource,
          amountPaid: parsedAmount,
          description: walkInNotes.trim() || undefined,
        });

        if (!res.success) {
          toast.error(
            res.error || "Could not save booking. Check for date conflicts."
          );
          return false;
        }

        toast.success(res.message || "Booking recorded and room dates blocked.");
        onSuccess();
        onClose();
        return true;
      },
      { keepLockedOnSuccess: true }
    );
  };

  const handleSubmitBlock = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!blockTitle.trim()) {
      toast.error("Please enter a reason or label for blocking.");
      return;
    }

    if (!blockStartDate || !blockEndDate) {
      toast.error("Please select both start and end dates.");
      return;
    }

    if (blockStartDate >= blockEndDate) {
      toast.error("End date (day room is free again) must be after start date.");
      return;
    }

    await runSubmit(
      async () => {
        if (blockRoomId === "all") {
          const res = await createHostMultiRoomBlockAction({
            rooms,
            eventType: blockType,
            startDate: blockStartDate,
            endDate: blockEndDate,
            title: blockTitle.trim(),
            description: blockNotes.trim() || undefined,
          });

          if (res.skippedRooms.length > 0) {
            // Keep modal open with full room-by-room summary so no skipped room is hidden
            setMultiBlockSummary({
              blockedRooms: res.blockedRooms,
              skippedRooms: res.skippedRooms,
            });
            if (res.blockedCount > 0) {
              const skippedShort = res.skippedRooms
                .map((s) => `${s.roomName} (${s.reason})`)
                .join("; ");
              toast.warning(
                `Blocked ${res.blockedCount} ${res.blockedCount === 1 ? "room" : "rooms"}. Skipped: ${skippedShort}`
              );
              onSuccess();
            } else {
              toast.error(
                res.error ||
                "No rooms were blocked because all rooms had conflicts."
              );
            }
            return false;
          }

          if (!res.success) {
            toast.error(res.error || "Could not block rooms.");
            return false;
          }

          toast.success(
            `Blocked ${res.blockedCount} ${res.blockedCount === 1 ? "room" : "rooms"} successfully.`
          );
        } else {
          const res = await createHostCalendarEventAction({
            roomId: blockRoomId,
            eventType: blockType,
            startDate: blockStartDate,
            endDate: blockEndDate,
            title: blockTitle.trim(),
            description: blockNotes.trim() || undefined,
          });

          if (!res.success) {
            toast.error(res.error || "Could not block dates.");
            return false;
          }

          toast.success(res.message || "Room dates blocked.");
        }

        onSuccess();
        onClose();
        return true;
      },
      { keepLockedOnSuccess: true }
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-sm"
        onClick={() => {
          if (!isSubmitting) onClose();
        }}
      />
      <div className="relative w-full max-w-lg max-h-[92vh] rounded-2xl bg-white shadow-xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-neutral-900 text-white">
              {modalMode === "walk_in" ? (
                <UserCheck className="h-4.5 w-4.5 text-white" />
              ) : (
                <CalendarRange className="h-4.5 w-4.5 text-white" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-bold text-neutral-900">
                {modalMode === "walk_in"
                  ? "Add Walk-in / Facebook Booking"
                  : "Block Room Dates"}
              </h2>
              <p className="text-[11px] text-neutral-500 font-medium">
                {modalMode === "walk_in"
                  ? "Checks for double-bookings automatically and blocks online calendar"
                  : "Block dates for maintenance, repairs, or personal use"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!isSubmitting) onClose();
            }}
            aria-label="Close"
            className="p-1.5 rounded-full text-neutral-500 hover:bg-neutral-100 disabled:opacity-40 disabled:pointer-events-none transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Selector Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-neutral-100 bg-neutral-50/70 shrink-0">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setModalMode("walk_in")}
              className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${modalMode === "walk_in"
                  ? "bg-white text-neutral-900 shadow-xs border border-neutral-200"
                  : "text-neutral-500 hover:text-neutral-900"
                }`}
            >
              <UserCheck className="h-3.5 w-3.5" />
              <span>Add Booking</span>
            </button>
            <button
              type="button"
              onClick={() => setModalMode("maintenance")}
              className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${modalMode === "maintenance"
                  ? "bg-white text-neutral-900 shadow-xs border border-neutral-200"
                  : "text-neutral-500 hover:text-neutral-900"
                }`}
            >
              <Wrench className="h-3.5 w-3.5" />
              <span>Block Dates</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto">
          {multiBlockSummary ? (
            <div className="p-5 space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
                <h3 className="text-sm font-bold text-amber-950">
                  {multiBlockSummary.blockedRooms.length > 0
                    ? `Blocked ${multiBlockSummary.blockedRooms.length} ${multiBlockSummary.blockedRooms.length === 1
                      ? "room"
                      : "rooms"
                    }. Skipped ${multiBlockSummary.skippedRooms.length} ${multiBlockSummary.skippedRooms.length === 1
                      ? "room"
                      : "rooms"
                    }.`
                    : `No rooms were blocked (${multiBlockSummary.skippedRooms.length} skipped).`}
                </h3>

                {multiBlockSummary.blockedRooms.length > 0 && (
                  <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                    <p className="font-bold">Blocked:</p>
                    <p className="mt-0.5">
                      {multiBlockSummary.blockedRooms.join(", ")}
                    </p>
                  </div>
                )}

                <div className="text-xs text-red-900 bg-white border border-red-200 rounded-lg p-2.5 space-y-1.5">
                  <p className="font-bold">Not blocked (skipped):</p>
                  <ul className="space-y-1 list-disc pl-4">
                    {multiBlockSummary.skippedRooms.map((item, idx) => (
                      <li key={`${item.roomName}-${idx}`}>
                        <strong>{item.roomName}:</strong> {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    setMultiBlockSummary(null);
                    onClose();
                  }}
                  className="bg-neutral-900 text-white hover:bg-neutral-800 h-10 px-5 text-xs font-bold"
                >
                  Done
                </Button>
              </div>
            </div>
          ) : modalMode === "walk_in" ? (
            <form onSubmit={handleSubmitWalkIn} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Room *
                  </label>
                  <select
                    required
                    value={walkInRoomId}
                    onChange={(e) => setWalkInRoomId(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none bg-white"
                  >
                    {rooms.length === 0 && (
                      <option value="">No rooms available</option>
                    )}
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name || "Unnamed Room"}
                        {r.max_capacity ? ` (max ${r.max_capacity})` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Booking Source *
                  </label>
                  <select
                    value={bookingSource}
                    onChange={(e) =>
                      setBookingSource(e.target.value as HostBookingSource)
                    }
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none bg-white"
                  >
                    <option value="walk_in">Walk-in</option>
                    <option value="facebook">Facebook</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Guest Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Juan Dela Cruz"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 placeholder:text-neutral-400 focus:ring-2 focus:ring-neutral-900 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    placeholder="e.g. 0917 123 4567"
                    value={guestPhone}
                    onChange={(e) => setGuestPhone(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 placeholder:text-neutral-400 focus:ring-2 focus:ring-neutral-900 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 min-w-0">
                <div className="min-w-0 space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block truncate">
                    Check-in Date *
                  </label>
                  <DateInput
                    required
                    value={walkInStartDate}
                    onChange={(e) => setWalkInStartDate(e.target.value)}
                    className="border-neutral-300 focus:ring-neutral-900"
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block truncate">
                    Check-out Date *
                  </label>
                  <DateInput
                    required
                    value={walkInEndDate}
                    onChange={(e) => setWalkInEndDate(e.target.value)}
                    className="border-neutral-300 focus:ring-neutral-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Guests *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={selectedRoom?.max_capacity || 50}
                    required
                    value={guestCount}
                    onChange={(e) => setGuestCount(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                    Amount Paid (Optional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="₱ Optional"
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 placeholder:text-neutral-400 focus:ring-2 focus:ring-neutral-900 outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                  Note (Optional)
                </label>
                <textarea
                  rows={2}
                  placeholder="e.g. Early arrival, paid cash at counter"
                  value={walkInNotes}
                  onChange={(e) => setWalkInNotes(e.target.value)}
                  className="w-full p-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none resize-none"
                />
              </div>

              <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-[11px] text-neutral-600 space-y-1">
                <p className="font-semibold text-neutral-900 flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5 text-neutral-700" />
                  Double-Booking Protection Active
                </p>
                <p>
                  This checks both online bookings and walk-ins on the server before
                  saving. The room is free again on the check-out day.
                </p>
              </div>

              <div className="pt-2 flex gap-2 justify-end">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={onClose}
                  className="h-10 px-4 text-xs font-semibold"
                >
                  Cancel
                </Button>
                <SubmitButton
                  type="submit"
                  isLoading={isSubmitting}
                  isSlow={isSlow}
                  loadingLabel="Saving..."
                  slowLabel="Still saving... please wait"
                  icon={<Save className="h-3.5 w-3.5" />}
                  className="min-w-[132px] bg-neutral-900 text-white hover:bg-neutral-800 h-10 px-5 text-xs font-bold"
                >
                  Save Booking
                </SubmitButton>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmitBlock} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                  Room *
                </label>
                <select
                  required
                  value={blockRoomId}
                  onChange={(e) => setBlockRoomId(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none bg-white"
                >
                  <option value="all">
                    Entire Property (All {rooms.length} Rooms)
                  </option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name || "Unnamed Room"}
                    </option>
                  ))}
                </select>
                {blockRoomId === "all" && rooms.length > 1 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    This will block all <strong>{rooms.length} rooms</strong>{" "}
                    individually (each room appears as its own labeled item on the
                    calendar). Any room with an existing booking will be skipped.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                  Block Reason *
                </label>
                <select
                  value={blockType}
                  onChange={(e) =>
                    setBlockType(e.target.value as "maintenance" | "personal")
                  }
                  className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none bg-white"
                >
                  <option value="maintenance">Maintenance / Repair / Cleaning</option>
                  <option value="personal">Personal / Family / Owner Use</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                  Label / Reason *
                </label>
                <input
                  type="text"
                  required
                  value={blockTitle}
                  onChange={(e) => setBlockTitle(e.target.value)}
                  placeholder="e.g. Aircon repair or Family stay"
                  className="w-full h-11 px-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 placeholder:text-neutral-400 focus:ring-2 focus:ring-neutral-900 outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 min-w-0">
                <div className="min-w-0 space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block truncate">
                    Start Date *
                  </label>
                  <DateInput
                    required
                    value={blockStartDate}
                    onChange={(e) => setBlockStartDate(e.target.value)}
                    className="border-neutral-300 focus:ring-neutral-900"
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block truncate">
                    Free Again On *
                  </label>
                  <DateInput
                    required
                    value={blockEndDate}
                    onChange={(e) => setBlockEndDate(e.target.value)}
                    className="border-neutral-300 focus:ring-neutral-900"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-neutral-900 uppercase tracking-wider block">
                  Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={blockNotes}
                  onChange={(e) => setBlockNotes(e.target.value)}
                  placeholder="Optional details"
                  className="w-full p-3 rounded-xl border border-neutral-300 text-sm font-medium text-neutral-900 focus:ring-2 focus:ring-neutral-900 outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex gap-2 justify-end">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={onClose}
                  className="h-10 px-4 text-xs font-semibold"
                >
                  Cancel
                </Button>
                <SubmitButton
                  type="submit"
                  isLoading={isSubmitting}
                  isSlow={isSlow}
                  loadingLabel="Saving..."
                  slowLabel="Still saving... please wait"
                  icon={<Save className="h-3.5 w-3.5" />}
                  className="min-w-[120px] bg-neutral-900 text-white hover:bg-neutral-800 h-10 px-5 text-xs font-bold"
                >
                  Save Block
                </SubmitButton>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
