"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { extractDateString } from "@/lib/manila-date";

export type HostEventType = "offline_booking" | "maintenance" | "personal";
export type HostBookingSource = "walk_in" | "facebook" | "other";

export interface CreateHostCalendarEventPayload {
  roomId: string;
  eventType: HostEventType;
  startDate: string;
  endDate: string;
  title?: string;
  description?: string;
  guestName?: string;
  guestPhone?: string;
  guestCount?: number | null;
  bookingSource?: HostBookingSource | null;
  amountPaid?: number | null;
}

export interface HostCalendarActionResult {
  success: boolean;
  eventId?: string;
  message?: string;
  error?: string;
  errorCode?: string;
}

interface RpcJsonResult {
  success?: boolean;
  event_id?: string;
  message?: string;
  error_code?: string;
  already_cancelled?: boolean;
}

function revalidateHostAvailabilityPaths() {
  revalidatePath("/homestay/rooms");
  revalidatePath("/homestay/bookings");
  revalidatePath("/homestay/calendar");
  revalidatePath("/resort/rooms");
  revalidatePath("/resort/bookings");
  revalidatePath("/resort/calendar");
}

/**
 * Creates a walk-in/Facebook booking or a maintenance/personal room block
 * via the atomic database RPC `create_host_calendar_event_atomic`.
 *
 * Security: Never accepts an owner ID from the client. Always reads `user.id`
 * from the verified server session and passes it as `p_owner_id`.
 */
export async function createHostCalendarEventAction(
  payload: CreateHostCalendarEventPayload
): Promise<HostCalendarActionResult> {
  try {
    const supabaseUser = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabaseUser.auth.getUser();

    if (authError || !user) {
      return {
        success: false,
        error: "You must be logged in to manage room availability.",
        errorCode: "UNAUTHENTICATED",
      };
    }

    const startDate = extractDateString(payload.startDate);
    const endDate = extractDateString(payload.endDate);

    if (!payload.roomId) {
      return {
        success: false,
        error: "Please select a room.",
        errorCode: "MISSING_ROOM",
      };
    }

    if (!startDate || !endDate || startDate >= endDate) {
      return {
        success: false,
        error: "Check-out / end date must be after check-in / start date.",
        errorCode: "INVALID_DATES",
      };
    }

    if (payload.eventType === "offline_booking" && !payload.guestName?.trim()) {
      return {
        success: false,
        error: "Please enter the guest name.",
        errorCode: "MISSING_GUEST_NAME",
      };
    }

    const supabaseAdmin = createAdminClient();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabaseAdmin as any).rpc(
      "create_host_calendar_event_atomic",
      {
        p_owner_id: user.id,
        p_room_id: payload.roomId,
        p_event_type: payload.eventType,
        p_start_date: startDate,
        p_end_date: endDate,
        p_title: payload.title?.trim() || null,
        p_description: payload.description?.trim() || null,
        p_guest_name: payload.guestName?.trim() || null,
        p_guest_phone: payload.guestPhone?.trim() || null,
        p_guest_count:
          typeof payload.guestCount === "number" && Number.isFinite(payload.guestCount)
            ? Math.trunc(payload.guestCount)
            : null,
        p_booking_source: payload.bookingSource ?? null,
        p_amount_paid:
          typeof payload.amountPaid === "number" && Number.isFinite(payload.amountPaid)
            ? payload.amountPaid
            : null,
      }
    );

    if (error) {
      return {
        success: false,
        error: error.message || "Could not save room booking or block.",
      };
    }

    const rpcRes = (data || {}) as RpcJsonResult;
    if (!rpcRes.success) {
      return {
        success: false,
        error: rpcRes.message || "These dates are not available.",
        errorCode: rpcRes.error_code,
      };
    }

    revalidateHostAvailabilityPaths();
    return {
      success: true,
      eventId: rpcRes.event_id,
      message: rpcRes.message || "Saved successfully.",
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Something went wrong while saving.",
    };
  }
}

/**
 * Blocks multiple rooms (e.g. "Entire Property") atomically per room,
 * reporting clearly which rooms were blocked and which rooms were skipped
 * (and why), even if an unexpected error occurs partway through.
 */
export async function createHostMultiRoomBlockAction(payload: {
  rooms: { id: string; name: string }[];
  eventType: "maintenance" | "personal";
  startDate: string;
  endDate: string;
  title: string;
  description?: string;
}): Promise<{
  success: boolean;
  blockedCount: number;
  blockedRooms: string[];
  skippedRooms: { roomName: string; reason: string }[];
  error?: string;
}> {
  if (!payload.rooms || payload.rooms.length === 0) {
    return {
      success: false,
      blockedCount: 0,
      blockedRooms: [],
      skippedRooms: [],
      error: "No rooms selected to block.",
    };
  }

  // Validate login and dates once up front before looping
  const supabaseUser = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabaseUser.auth.getUser();

  if (authError || !user) {
    return {
      success: false,
      blockedCount: 0,
      blockedRooms: [],
      skippedRooms: [],
      error: "You must be logged in to block room dates.",
    };
  }

  const startDate = extractDateString(payload.startDate);
  const endDate = extractDateString(payload.endDate);
  if (!startDate || !endDate || startDate >= endDate) {
    return {
      success: false,
      blockedCount: 0,
      blockedRooms: [],
      skippedRooms: [],
      error: "End date (free day) must be after start date.",
    };
  }

  const blockedRooms: string[] = [];
  const skippedRooms: { roomName: string; reason: string }[] = [];

  for (const room of payload.rooms) {
    const roomName = room.name || "Room";
    try {
      const res = await createHostCalendarEventAction({
        roomId: room.id,
        eventType: payload.eventType,
        startDate,
        endDate,
        title: payload.title,
        description: payload.description,
      });

      if (res.success) {
        blockedRooms.push(roomName);
      } else {
        skippedRooms.push({
          roomName,
          reason:
            res.error || "Dates conflict with an existing booking or block.",
        });
      }
    } catch (err: unknown) {
      skippedRooms.push({
        roomName,
        reason:
          err instanceof Error
            ? `Unexpected error: ${err.message}`
            : "Unexpected error while blocking this room.",
      });
    }
  }

  if (blockedRooms.length === 0) {
    return {
      success: false,
      blockedCount: 0,
      blockedRooms,
      skippedRooms,
      error:
        skippedRooms[0]?.reason ||
        "Could not block any rooms because of existing bookings or blocks.",
    };
  }

  return {
    success: true,
    blockedCount: blockedRooms.length,
    blockedRooms,
    skippedRooms,
  };
}

/**
 * Soft-cancels a walk-in/Facebook booking or room block via
 * `cancel_host_calendar_event_atomic`, freeing the dates immediately.
 *
 * Security: Reads `user.id` from the verified server session. Never accepts
 * an owner ID from the client.
 */
export async function cancelHostCalendarEventAction(
  eventId: string
): Promise<HostCalendarActionResult> {
  try {
    const supabaseUser = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabaseUser.auth.getUser();

    if (authError || !user) {
      return {
        success: false,
        error: "You must be logged in to cancel this booking or block.",
        errorCode: "UNAUTHENTICATED",
      };
    }

    if (!eventId) {
      return {
        success: false,
        error: "Invalid event ID.",
        errorCode: "MISSING_EVENT",
      };
    }

    const supabaseAdmin = createAdminClient();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabaseAdmin as any).rpc(
      "cancel_host_calendar_event_atomic",
      {
        p_owner_id: user.id,
        p_event_id: eventId,
      }
    );

    if (error) {
      return {
        success: false,
        error: error.message || "Could not cancel this booking or block.",
      };
    }

    const rpcRes = (data || {}) as RpcJsonResult;
    if (!rpcRes.success) {
      return {
        success: false,
        error: rpcRes.message || "Could not cancel this booking or block.",
        errorCode: rpcRes.error_code,
      };
    }

    revalidateHostAvailabilityPaths();
    return {
      success: true,
      eventId: rpcRes.event_id || eventId,
      message: rpcRes.message || "Cancelled and dates freed.",
    };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Something went wrong while cancelling.",
    };
  }
}
