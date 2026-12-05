"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { absoluteUrl } from "@/lib/site-url";
import type { NotificationType } from "@/lib/types/database";

/**
 * Resolves the bookings path for a host based on their property type
 * (homestay vs resort), falling back to their profile role or /homestay/bookings
 * if they have no property yet. Never throws.
 */
async function resolveHostBookingsBasePath(ownerId: string): Promise<string> {
  try {
    const supabaseAdmin = createAdminClient();
    const { data: props } = await supabaseAdmin
      .from("properties")
      .select("type")
      .eq("owner_id", ownerId)
      .limit(1);

    const propType = (props as { type?: string }[] | null)?.[0]?.type;
    if (propType === "resort") return "/resort/bookings";
    if (propType === "homestay") return "/homestay/bookings";

    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", ownerId)
      .maybeSingle<{ role?: string }>();

    if (profile?.role === "resort") return "/resort/bookings";
    if (profile?.role === "homestay") return "/homestay/bookings";
  } catch (err) {
    console.warn("[Notify] Could not resolve host property type:", err);
  }
  return "/homestay/bookings";
}

/**
 * Resolves the chat path for any recipient (admin / resort / homestay / tourist).
 * For hosts, prefers their property type over profile role. Never throws.
 */
async function resolveRecipientChatBasePath(userId: string): Promise<string> {
  try {
    const supabaseAdmin = createAdminClient();
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle<{ role?: string }>();

    if (profile?.role === "admin") return "/admin/chat";
    if (profile?.role === "homestay" || profile?.role === "resort") {
      const { data: props } = await supabaseAdmin
        .from("properties")
        .select("type")
        .eq("owner_id", userId)
        .limit(1);
      const propType = (props as { type?: string }[] | null)?.[0]?.type;
      if (propType === "resort") return "/resort/chat";
      if (propType === "homestay") return "/homestay/chat";
      return profile.role === "resort" ? "/resort/chat" : "/homestay/chat";
    }
  } catch (err) {
    console.warn("[Notify] Could not resolve recipient chat path:", err);
  }
  return "/chat";
}

function appendBookingParam(basePath: string, bookingId?: string): string {
  if (!bookingId) return basePath;
  const separator = basePath.includes("?") ? "&" : "?";
  return `${basePath}${separator}booking=${encodeURIComponent(bookingId)}`;
}

// ============================================================================
// sendNotification — fire-and-forget push + persistent inbox row
// ============================================================================
// CRITICAL DESIGN PRINCIPLE:
//   Every external call in this function is wrapped in its own try/catch.
//   A push notification failure MUST NEVER bubble up and roll back the
//   underlying booking, message, or payment transaction that triggered it.
//   Errors are logged for debugging but silently swallowed.
// ============================================================================

interface NotificationPayload {
  targetUserId: string;
  type: NotificationType;
  title: string;
  body: string;
  url?: string;
}

/**
 * Sends a push notification via OneSignal AND inserts a persistent row
 * into the `notifications` table. Both operations are fire-and-forget:
 * any failure is caught and logged, never re-thrown.
 */
export async function sendNotification(payload: NotificationPayload): Promise<void> {
  const { targetUserId, type, title, body, url } = payload;

  if (!targetUserId) return;

  const supabaseAdmin = createAdminClient();

  // ── 1. Persist notification row (in-app inbox) ──────────────────────────
  try {
    await supabaseAdmin.from("notifications").insert({
      user_id: targetUserId,
      type,
      title,
      body,
      url: url || null,
      is_read: false,
    } as any);
  } catch (dbErr) {
    console.error("[Notify] Failed to insert notification row:", dbErr);
    // Swallowed intentionally — do not block the parent transaction
  }

  // ── 2. Send OneSignal push via External ID (alias method) ───────────────
  // PushInitializer calls OneSignal.login(supabaseUserId) on every sign-in,
  // which registers the Supabase UUID as the OneSignal External ID. We target
  // that alias directly — no DB column lookup required, no per-device gap.
  //
  // Previous approach used include_subscription_ids with profiles.onesignal_id,
  // which silently failed whenever the push-subscription change event didn't
  // fire (e.g., user accepted push on a previous browser session). The External
  // ID is set at the OneSignal account level and survives browser clears.
  const appId = process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID;
  const restApiKey = process.env.ONESIGNAL_REST_API_KEY;

  if (!appId || !restApiKey) {
    console.warn("[Notify] OneSignal credentials not configured. Skipping push.");
    return;
  }

  try {
    const response = await fetch("https://onesignal.com/api/v1/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${restApiKey}`,
      },
      body: JSON.stringify({
        app_id: appId,
        // target_channel is required when using include_aliases (OneSignal v1 API)
        target_channel: "push",
        include_aliases: { external_id: [targetUserId] },
        headings: { en: title },
        contents: { en: body },
        url: url
          ? url.startsWith("http://") || url.startsWith("https://")
            ? url
            : absoluteUrl(url)
          : absoluteUrl("/"),
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("[Notify] OneSignal API error:", response.status, errText);
    }
  } catch (pushErr) {
    console.error("[Notify] OneSignal fetch failed:", pushErr);
    // Swallowed — network error should never roll back a booking
  }
}

// ============================================================================
// Convenience wrappers for each business event
// These look up the correct recipient(s) from the database, then fire
// sendNotification. All wrappers are also fire-and-forget.
// ============================================================================

/**
 * Fired when a tourist creates a booking.
 * Notifies the HOST (owner) AND the ADMIN.
 */
export async function notifyNewBooking(params: {
  bookingId: string;
  ownerId: string;
  touristName: string;
  propertyName: string;
  checkIn: string;
}) {
  const { bookingId, ownerId, touristName, propertyName, checkIn } = params;

  const supabaseAdmin = createAdminClient();

  const hostBasePath = await resolveHostBookingsBasePath(ownerId);

  // Notify host
  await sendNotification({
    targetUserId: ownerId,
    type: "new_booking",
    title: "New Booking Request",
    body: `${touristName} requested a stay at ${propertyName} starting ${checkIn}.`,
    url: appendBookingParam(hostBasePath, bookingId),
  });

  // Notify all admins
  try {
    const { data: admins } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("role", "admin");

    for (const admin of (admins as any[]) || []) {
      await sendNotification({
        targetUserId: admin.id,
        type: "new_booking",
        title: "New Booking — Deposit Pending",
        body: `${touristName} booked ${propertyName}. Awaiting GCash deposit.`,
        url: appendBookingParam("/admin/transactions", bookingId),
      });
    }
  } catch (adminLookupErr) {
    console.error("[Notify] Failed to lookup admins for new booking:", adminLookupErr);
  }
}

/**
 * Fired when a host accepts or declines a booking.
 * Notifies the TOURIST.
 */
export async function notifyBookingStatusChange(params: {
  bookingId?: string;
  touristId: string;
  newStatus: "accepted" | "declined" | "cancelled" | "completed";
  propertyName: string;
  checkIn: string;
}) {
  const { bookingId, touristId, newStatus, propertyName, checkIn } = params;
  const touristUrl = appendBookingParam("/bookings", bookingId);

  if (newStatus === "completed") {
    await sendNotification({
      targetUserId: touristId,
      type: "booking_status",
      title: "How was your stay?",
      body: `Your stay at ${propertyName} is completed! Tap here to rate your stay and leave a review.`,
      url: touristUrl,
    });
    return;
  }

  if (newStatus === "cancelled") {
    await sendNotification({
      targetUserId: touristId,
      type: "booking_status",
      title: "Booking Cancelled",
      body: `Your booking at ${propertyName} for ${checkIn} was cancelled.`,
      url: touristUrl,
    });
    return;
  }

  const isAccepted = newStatus === "accepted";

  await sendNotification({
    targetUserId: touristId,
    type: "booking_status",
    title: isAccepted ? "Booking Confirmed!" : "Booking Declined",
    body: isAccepted
      ? `Your stay at ${propertyName} on ${checkIn} has been confirmed! Please upload your GCash deposit to finalize.`
      : `Your booking request for ${propertyName} on ${checkIn} was declined. Browse other properties.`,
    url: touristUrl,
  });
}

/**
 * Fired when admin verifies the deposit.
 * Notifies the HOST and the TOURIST.
 */
export async function notifyDepositVerified(params: {
  bookingId?: string;
  touristId: string;
  ownerId: string;
  propertyName: string;
}) {
  const { bookingId, touristId, ownerId, propertyName } = params;

  // Notify tourist
  await sendNotification({
    targetUserId: touristId,
    type: "deposit_verified",
    title: "Deposit Verified!",
    body: `Your GCash deposit for ${propertyName} has been verified by the admin. You're all set!`,
    url: appendBookingParam("/bookings", bookingId),
  });

  // Notify host
  const hostBasePath = ownerId
    ? await resolveHostBookingsBasePath(ownerId)
    : "/homestay/bookings";
  await sendNotification({
    targetUserId: ownerId,
    type: "deposit_verified",
    title: "Deposit Confirmed",
    body: `The deposit for your ${propertyName} booking has been verified. Payout is being processed.`,
    url: appendBookingParam(hostBasePath, bookingId),
  });
}

/**
 * Fired when a tourist or host sends a message.
 * Notifies the RECIPIENT.
 */
export async function notifyNewMessage(params: {
  recipientId: string;
  senderName: string;
  senderId: string;
  messagePreview: string;
}) {
  const { recipientId, senderName, senderId, messagePreview } = params;
  const chatBasePath = await resolveRecipientChatBasePath(recipientId);

  await sendNotification({
    targetUserId: recipientId,
    type: "new_message",
    title: senderName,
    body: messagePreview.length > 80 ? `${messagePreview.slice(0, 77)}...` : messagePreview,
    url: `${chatBasePath}?conversation=${encodeURIComponent(senderId)}`,
  });
}

/**
 * Fired when a tourist cancels a booking.
 * Notifies the HOST.
 */
export async function notifyBookingCancelled(params: {
  bookingId?: string;
  ownerId: string;
  touristName: string;
  propertyName: string;
  checkIn: string;
}) {
  const { bookingId, ownerId, touristName, propertyName, checkIn } = params;
  const hostBasePath = await resolveHostBookingsBasePath(ownerId);

  await sendNotification({
    targetUserId: ownerId,
    type: "booking_cancelled",
    title: "Booking Cancelled",
    body: `${touristName} cancelled their booking at ${propertyName} for ${checkIn}.`,
    url: appendBookingParam(hostBasePath, bookingId),
  });
}

/**
 * Fired when admin disburses a Panaw refund to a tourist.
 * Notifies the TOURIST.
 */
export async function notifyRefundDisbursed(params: {
  bookingId?: string;
  touristId: string;
  propertyName: string;
  amount: number;
  gcashNumber?: string | null;
}) {
  const { bookingId, touristId, propertyName, amount, gcashNumber } = params;
  const gcashNote = gcashNumber ? ` sent to your GCash (${gcashNumber})` : "";
  await sendNotification({
    targetUserId: touristId,
    type: "booking_status",
    title: "Refund Disbursed!",
    body: `Your refund of ₱${amount.toLocaleString()} for ${propertyName} has been${gcashNote}. Tap to view receipt.`,
    url: appendBookingParam("/bookings", bookingId),
  });
}

/**
 * Fired when a booking is cancelled after host payout was already disbursed.
 * Notifies the HOST with 72-hour return deadline.
 */
export async function notifyHostRefundRequired(params: {
  bookingId?: string;
  ownerId: string;
  propertyName: string;
  guestName: string;
  amount: number;
  dueAt?: string | null;
}) {
  const { bookingId, ownerId, propertyName, guestName, amount, dueAt } = params;
  const deadline = dueAt
    ? `by ${new Date(dueAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
    : "within 72 hours";
  const hostBasePath = await resolveHostBookingsBasePath(ownerId);

  await sendNotification({
    targetUserId: ownerId,
    type: "booking_cancelled",
    title: "Action Required: Deposit Return Due",
    body: `Booking for ${guestName} at ${propertyName} was cancelled. Please return ₱${amount.toLocaleString()} deposit payout ${deadline}.`,
    url: appendBookingParam(hostBasePath, bookingId),
  });
}

/**
 * Fired when a host submits proof of deposit return.
 * Notifies all ADMINS.
 */
export async function notifyHostRefundProofUploaded(params: {
  bookingId: string;
  propertyName: string;
  hostName: string;
  amount: number;
}) {
  const { bookingId, propertyName, hostName, amount } = params;
  const supabaseAdmin = createAdminClient();
  try {
    const { data: admins } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("role", "admin");

    for (const admin of (admins as any[]) || []) {
      await sendNotification({
        targetUserId: admin.id,
        type: "booking_status",
        title: "Host Return Proof Submitted",
        body: `${hostName} submitted deposit return proof (₱${amount.toLocaleString()}) for ${propertyName} (#${bookingId.slice(0, 8)}).`,
        url: appendBookingParam("/admin/transactions?tab=cancelled", bookingId),
      });
    }
  } catch (err) {
    console.error("[Notify] Failed to notify admins of host refund proof:", err);
  }
}

/**
 * Fired when a tourist or host reports an issue/dispute with a refund.
 * Notifies all ADMINS.
 */
export async function notifyRefundIssueReported(params: {
  bookingId: string;
  reporterName: string;
  propertyName: string;
  reason: string;
}) {
  const { bookingId, reporterName, propertyName, reason } = params;
  const supabaseAdmin = createAdminClient();
  try {
    const { data: admins } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("role", "admin");

    for (const admin of (admins as any[]) || []) {
      await sendNotification({
        targetUserId: admin.id,
        type: "booking_status",
        title: "Refund Dispute / Issue Reported",
        body: `${reporterName} reported an issue on booking #${bookingId.slice(0, 8)} (${propertyName}): "${reason.slice(0, 70)}"`,
        url: appendBookingParam("/admin/transactions?tab=cancelled", bookingId),
      });
    }
  } catch (err) {
    console.error("[Notify] Failed to notify admins of refund issue:", err);
  }
}

// ============================================================================
// Secure Authenticated Server Actions for Notifications & Seen State
// ============================================================================
// All actions below authenticate the user from the server session (cookies)
// and operate ONLY on rows belonging to that user. Client-supplied userId is rejected.
// ============================================================================

import { createClient as createServerSupabase } from "@/lib/supabase/server";

/**
 * Marks all unseen bookings as seen for the authenticated host.
 */
export async function markBookingsAsSeenAction(): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user }, error: authErr } = await supabase.auth.getUser();

    if (authErr || !user) {
      return { success: false, error: "Unauthorized" };
    }

    const admin = createAdminClient();
    const { error: updateErr } = await (admin.from("bookings") as any)
      .update({ seen_by_host_at: new Date().toISOString() })
      .eq("owner_id", user.id)
      .is("seen_by_host_at", null);

    if (updateErr) {
      console.error("[NotifyActions] Failed to mark bookings as seen:", updateErr);
      return { success: false, error: updateErr.message };
    }

    return { success: true };
  } catch (err: any) {
    console.error("[NotifyActions] markBookingsAsSeenAction error:", err);
    return { success: false, error: err.message };
  }
}

/**
 * Marks a specific booking as seen for the authenticated host.
 */
export async function markSingleBookingAsSeenAction(bookingId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user }, error: authErr } = await supabase.auth.getUser();

    if (authErr || !user) {
      return { success: false, error: "Unauthorized" };
    }

    const admin = createAdminClient();
    const { error: updateErr } = await (admin.from("bookings") as any)
      .update({ seen_by_host_at: new Date().toISOString() })
      .eq("id", bookingId)
      .eq("owner_id", user.id)
      .is("seen_by_host_at", null);

    if (updateErr) {
      console.error("[NotifyActions] Failed to mark single booking as seen:", updateErr);
      return { success: false, error: updateErr.message };
    }

    return { success: true };
  } catch (err: any) {
    console.error("[NotifyActions] markSingleBookingAsSeenAction error:", err);
    return { success: false, error: err.message };
  }
}

/**
 * Deletes all notifications for the authenticated user.
 * If includeBookingsSeen is true (for hosts), also marks unseen bookings as seen.
 */
export async function deleteAllNotificationsAction(options?: { includeBookingsSeen?: boolean }): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user }, error: authErr } = await supabase.auth.getUser();

    if (authErr || !user) {
      return { success: false, error: "Unauthorized" };
    }

    const admin = createAdminClient();

    // 1. Delete notifications belonging to authenticated user
    const { error: deleteErr } = await (admin.from("notifications") as any)
      .delete()
      .eq("user_id", user.id);

    if (deleteErr) {
      console.error("[NotifyActions] Failed to delete notifications:", deleteErr);
      return { success: false, error: deleteErr.message };
    }

    // 2. If host opted to clear unseen bookings as well, mark them seen
    if (options?.includeBookingsSeen) {
      const { error: seenErr } = await (admin.from("bookings") as any)
        .update({ seen_by_host_at: new Date().toISOString() })
        .eq("owner_id", user.id)
        .is("seen_by_host_at", null);

      if (seenErr) {
        console.error("[NotifyActions] Failed to mark bookings as seen during deleteAll:", seenErr);
      }
    }

    return { success: true };
  } catch (err: any) {
    console.error("[NotifyActions] deleteAllNotificationsAction error:", err);
    return { success: false, error: err.message };
  }
}

/**
 * Marks a single notification as read for the authenticated user.
 */
export async function markNotificationReadAction(notificationId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user }, error: authErr } = await supabase.auth.getUser();

    if (authErr || !user) {
      return { success: false, error: "Unauthorized" };
    }

    const admin = createAdminClient();
    const { error: updateErr } = await (admin.from("notifications") as any)
      .update({ is_read: true })
      .eq("id", notificationId)
      .eq("user_id", user.id);

    if (updateErr) {
      console.error("[NotifyActions] Failed to mark notification read:", updateErr);
      return { success: false, error: updateErr.message };
    }

    return { success: true };
  } catch (err: any) {
    console.error("[NotifyActions] markNotificationReadAction error:", err);
    return { success: false, error: err.message };
  }
}

/**
 * Marks all notifications as read for the authenticated user.
 */
export async function markAllNotificationsReadAction(): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user }, error: authErr } = await supabase.auth.getUser();

    if (authErr || !user) {
      return { success: false, error: "Unauthorized" };
    }

    const admin = createAdminClient();
    const { error: updateErr } = await (admin.from("notifications") as any)
      .update({ is_read: true })
      .eq("user_id", user.id)
      .eq("is_read", false);

    if (updateErr) {
      console.error("[NotifyActions] Failed to mark all notifications read:", updateErr);
      return { success: false, error: updateErr.message };
    }

    return { success: true };
  } catch (err: any) {
    console.error("[NotifyActions] markAllNotificationsReadAction error:", err);
    return { success: false, error: err.message };
  }
}

