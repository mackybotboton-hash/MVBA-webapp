-- =============================================================================
-- Migration: 20261121000000_host_availability_and_walkin_protection.sql
-- Description:
--   1. Adds structured walk-in/Facebook booking fields and status to
--      public.calendar_events (nullable/defaulted; never deletes or overwrites
--      existing rows).
--   2. Enforces strict half-open date ranges (end_date > start_date) and a
--      GiST exclusion constraint preventing overlapping active events on the
--      same room (matches bookings.no_overlapping_bookings).
--   3. Tightens RLS on public.calendar_events: creates strict host-owner and
--      approved-admin policies FIRST, then drops the public SELECT policy so
--      hosts never lose access and walk-in guest PII is protected.
--   4. Adds SECURITY DEFINER atomic RPCs (service_role ONLY) to create and
--      cancel host walk-ins / room blocks while checking overlaps against BOTH
--      public.bookings (excluding cancelled/declined) and public.calendar_events
--      (status = 'active').
-- Safe to re-run (idempotent).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Ensure btree_gist extension is available for exclusion constraint
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- -----------------------------------------------------------------------------
-- 2. Add structured walk-in / availability columns to public.calendar_events
--    (All nullable or defaulted so existing rows remain completely intact)
-- -----------------------------------------------------------------------------
ALTER TABLE public.calendar_events
  ADD COLUMN IF NOT EXISTS guest_name TEXT,
  ADD COLUMN IF NOT EXISTS guest_phone TEXT,
  ADD COLUMN IF NOT EXISTS guest_count INTEGER,
  ADD COLUMN IF NOT EXISTS booking_source TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS amount_paid NUMERIC(10, 2) DEFAULT NULL;

-- -----------------------------------------------------------------------------
-- 3. Add CHECK constraints and GiST exclusion constraint (idempotent)
-- -----------------------------------------------------------------------------
ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_date_range_check;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT calendar_events_date_range_check
  CHECK (end_date > start_date);

ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_guest_count_check;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT calendar_events_guest_count_check
  CHECK (guest_count IS NULL OR guest_count > 0);

ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_booking_source_check;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT calendar_events_booking_source_check
  CHECK (
    booking_source IS NULL
    OR booking_source IN ('walk_in', 'facebook', 'other')
  );

ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_status_check;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT calendar_events_status_check
  CHECK (status IN ('active', 'cancelled'));

ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_amount_paid_check;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT calendar_events_amount_paid_check
  CHECK (amount_paid IS NULL OR amount_paid >= 0);

-- Prevents two active calendar_events on the same room from overlapping.
-- Uses half-open '[)' so same-day check-out / check-in is allowed, matching
-- public.bookings.no_overlapping_bookings.
ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS no_overlapping_calendar_events;
ALTER TABLE public.calendar_events
  ADD CONSTRAINT no_overlapping_calendar_events
  EXCLUDE USING gist (
    room_id WITH =,
    daterange(start_date, end_date, '[)') WITH &&
  )
  WHERE (status = 'active');

-- Helpful indexes for host room availability lookups
CREATE INDEX IF NOT EXISTS idx_calendar_events_room_dates
  ON public.calendar_events (room_id, start_date, end_date)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_calendar_events_owner
  ON public.calendar_events (owner_id);

-- -----------------------------------------------------------------------------
-- 4. Tighten RLS on public.calendar_events
--    Order matters: create the new strict host & admin policies FIRST, then
--    drop the legacy open policies so hosts never lose access mid-migration.
-- -----------------------------------------------------------------------------
ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Strict_Tenant_Owner_Select_CalendarEvents" ON public.calendar_events;
CREATE POLICY "Strict_Tenant_Owner_Select_CalendarEvents"
  ON public.calendar_events
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1
      FROM public.rooms r
      JOIN public.properties p ON p.id = r.property_id
      WHERE r.id = calendar_events.room_id
        AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Strict_Tenant_Owner_Insert_CalendarEvents" ON public.calendar_events;
CREATE POLICY "Strict_Tenant_Owner_Insert_CalendarEvents"
  ON public.calendar_events
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1
      FROM public.rooms r
      JOIN public.properties p ON p.id = r.property_id
      WHERE r.id = calendar_events.room_id
        AND p.id = calendar_events.property_id
        AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Strict_Tenant_Owner_Update_CalendarEvents" ON public.calendar_events;
CREATE POLICY "Strict_Tenant_Owner_Update_CalendarEvents"
  ON public.calendar_events
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1
      FROM public.rooms r
      JOIN public.properties p ON p.id = r.property_id
      WHERE r.id = calendar_events.room_id
        AND p.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1
      FROM public.rooms r
      JOIN public.properties p ON p.id = r.property_id
      WHERE r.id = calendar_events.room_id
        AND p.id = calendar_events.property_id
        AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Strict_Tenant_Owner_Delete_CalendarEvents" ON public.calendar_events;
CREATE POLICY "Strict_Tenant_Owner_Delete_CalendarEvents"
  ON public.calendar_events
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1
      FROM public.rooms r
      JOIN public.properties p ON p.id = r.property_id
      WHERE r.id = calendar_events.room_id
        AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Strict_Admin_Select_CalendarEvents" ON public.calendar_events;
CREATE POLICY "Strict_Admin_Select_CalendarEvents"
  ON public.calendar_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles
      WHERE id = auth.uid()
        AND role = 'admin'
        AND is_approved = true
    )
  );

-- Now safe to drop the legacy open SELECT policy and permissive owner policy
DROP POLICY IF EXISTS "Anyone can view calendar events for availability" ON public.calendar_events;
DROP POLICY IF EXISTS "Owners can manage their calendar events" ON public.calendar_events;

-- -----------------------------------------------------------------------------
-- 5. Atomic RPC: create_host_calendar_event_atomic
--    Locks the room row, verifies host ownership, checks strict overlap against
--    BOTH public.bookings (excluding cancelled/declined) and active
--    public.calendar_events, and inserts the walk-in or room block atomically.
--    Uses Asia/Manila calendar dates; end_date is exclusive (the day the room
--    becomes free again).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_host_calendar_event_atomic(
  p_owner_id UUID,
  p_room_id UUID,
  p_event_type TEXT,
  p_start_date DATE,
  p_end_date DATE,
  p_title TEXT,
  p_description TEXT DEFAULT NULL,
  p_guest_name TEXT DEFAULT NULL,
  p_guest_phone TEXT DEFAULT NULL,
  p_guest_count INT DEFAULT NULL,
  p_booking_source TEXT DEFAULT NULL,
  p_amount_paid NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_variable
DECLARE
  v_property_id UUID;
  v_room_owner_id UUID;
  v_room_capacity INT;
  v_clean_title TEXT;
  v_clean_guest_name TEXT;
  v_clean_source TEXT;
  v_conflict_id UUID;
  v_conflict_start DATE;
  v_conflict_end DATE;
  v_conflict_status TEXT;
  v_conflict_title TEXT;
  v_new_event_id UUID;
BEGIN
  -- A. Basic date & field validation
  IF p_start_date IS NULL OR p_end_date IS NULL OR p_start_date >= p_end_date THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_DATES',
      'message', 'End date (check-out) must be after start date (check-in).'
    );
  END IF;

  IF p_event_type NOT IN ('offline_booking', 'maintenance', 'personal') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_EVENT_TYPE',
      'message', 'Invalid event type.'
    );
  END IF;

  v_clean_guest_name := NULLIF(btrim(COALESCE(p_guest_name, '')), '');
  v_clean_title := NULLIF(btrim(COALESCE(p_title, '')), '');

  IF p_event_type = 'offline_booking' THEN
    IF v_clean_guest_name IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error_code', 'MISSING_GUEST_NAME',
        'message', 'Please enter the guest name.'
      );
    END IF;

    v_clean_source := COALESCE(NULLIF(btrim(COALESCE(p_booking_source, '')), ''), 'walk_in');
    IF v_clean_source NOT IN ('walk_in', 'facebook', 'other') THEN
      RETURN jsonb_build_object(
        'success', false,
        'error_code', 'INVALID_SOURCE',
        'message', 'Booking source must be walk_in, facebook, or other.'
      );
    END IF;

    IF p_guest_count IS NOT NULL AND p_guest_count < 1 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error_code', 'INVALID_GUEST_COUNT',
        'message', 'Guest count must be at least 1.'
      );
    END IF;

    IF p_amount_paid IS NOT NULL AND p_amount_paid < 0 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error_code', 'INVALID_AMOUNT',
        'message', 'Amount paid cannot be negative.'
      );
    END IF;

    IF v_clean_title IS NULL THEN
      v_clean_title := CASE v_clean_source
        WHEN 'facebook' THEN 'Facebook: ' || v_clean_guest_name
        WHEN 'other' THEN 'Other: ' || v_clean_guest_name
        ELSE 'Walk-in: ' || v_clean_guest_name
      END;
    END IF;
  ELSE
    v_clean_source := NULL;
    IF v_clean_title IS NULL THEN
      v_clean_title := CASE p_event_type
        WHEN 'personal' THEN 'Personal / Owner Use'
        ELSE 'Maintenance Block'
      END;
    END IF;
  END IF;

  -- B. Row-level lock on room + verify host owns the room's property
  SELECT r.property_id, r.max_capacity, p.owner_id
  INTO v_property_id, v_room_capacity, v_room_owner_id
  FROM public.rooms r
  JOIN public.properties p ON p.id = r.property_id
  WHERE r.id = p_room_id
  FOR UPDATE OF r;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'ROOM_NOT_FOUND',
      'message', 'Room not found.'
    );
  END IF;

  IF v_room_owner_id <> p_owner_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_ROOM',
      'message', 'You do not have permission to manage this room.'
    );
  END IF;

  IF p_event_type = 'offline_booking' AND p_guest_count IS NOT NULL AND p_guest_count > v_room_capacity THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'CAPACITY_EXCEEDED',
      'message', format('Guest count exceeds room maximum capacity of %s.', v_room_capacity)
    );
  END IF;

  -- C. Strict overlap check against online bookings (matches no_overlapping_bookings:
  --    pending, accepted, completed occupy; cancelled & declined do NOT block)
  SELECT b.id, b.check_in_date, b.check_out_date, b.status::text
  INTO v_conflict_id, v_conflict_start, v_conflict_end, v_conflict_status
  FROM public.bookings b
  WHERE b.room_id = p_room_id
    AND b.status NOT IN ('cancelled', 'declined')
    AND b.check_in_date < p_end_date
    AND b.check_out_date > p_start_date
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'BOOKING_CONFLICT',
      'message', format(
        'This room already has an online booking (%s) from %s to %s.',
        v_conflict_status, v_conflict_start, v_conflict_end
      ),
      'conflict', jsonb_build_object(
        'source', 'booking',
        'id', v_conflict_id,
        'start_date', v_conflict_start,
        'end_date', v_conflict_end,
        'status', v_conflict_status
      )
    );
  END IF;

  -- D. Strict overlap check against active calendar_events (walk-ins & blocks)
  SELECT ce.id, ce.start_date, ce.end_date, ce.event_type, ce.title
  INTO v_conflict_id, v_conflict_start, v_conflict_end, v_conflict_status, v_conflict_title
  FROM public.calendar_events ce
  WHERE ce.room_id = p_room_id
    AND ce.status = 'active'
    AND ce.start_date < p_end_date
    AND ce.end_date > p_start_date
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'EVENT_CONFLICT',
      'message', format(
        'This room is already booked or blocked ("%s") from %s to %s.',
        v_conflict_title, v_conflict_start, v_conflict_end
      ),
      'conflict', jsonb_build_object(
        'source', 'calendar_event',
        'id', v_conflict_id,
        'start_date', v_conflict_start,
        'end_date', v_conflict_end,
        'event_type', v_conflict_status,
        'title', v_conflict_title
      )
    );
  END IF;

  -- E. Insert active event
  INSERT INTO public.calendar_events (
    owner_id,
    property_id,
    room_id,
    title,
    description,
    start_date,
    end_date,
    event_type,
    guest_name,
    guest_phone,
    guest_count,
    booking_source,
    status,
    amount_paid,
    updated_at
  ) VALUES (
    p_owner_id,
    v_property_id,
    p_room_id,
    v_clean_title,
    NULLIF(btrim(COALESCE(p_description, '')), ''),
    p_start_date,
    p_end_date,
    p_event_type,
    v_clean_guest_name,
    NULLIF(btrim(COALESCE(p_guest_phone, '')), ''),
    p_guest_count,
    v_clean_source,
    'active',
    p_amount_paid,
    now()
  )
  RETURNING id INTO v_new_event_id;

  RETURN jsonb_build_object(
    'success', true,
    'event_id', v_new_event_id,
    'message', CASE
      WHEN p_event_type = 'offline_booking' THEN 'Walk-in / offline booking saved.'
      ELSE 'Room dates blocked.'
    END
  );
END;
$$;

-- Restrict execution to service_role ONLY
REVOKE EXECUTE ON FUNCTION public.create_host_calendar_event_atomic(
  UUID, UUID, TEXT, DATE, DATE, TEXT, TEXT, TEXT, TEXT, INT, TEXT, NUMERIC
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_host_calendar_event_atomic(
  UUID, UUID, TEXT, DATE, DATE, TEXT, TEXT, TEXT, TEXT, INT, TEXT, NUMERIC
) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Atomic RPC: cancel_host_calendar_event_atomic
--    Soft-cancels a walk-in or room block (never deletes rows), verifying that
--    the caller owns both the event and the room's property. Setting status to
--    'cancelled' immediately releases the dates from the exclusion constraint.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_host_calendar_event_atomic(
  p_owner_id UUID,
  p_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_variable
DECLARE
  v_event_owner_id UUID;
  v_room_owner_id UUID;
  v_current_status TEXT;
BEGIN
  SELECT ce.owner_id, p.owner_id, ce.status
  INTO v_event_owner_id, v_room_owner_id, v_current_status
  FROM public.calendar_events ce
  JOIN public.rooms r ON r.id = ce.room_id
  JOIN public.properties p ON p.id = r.property_id
  WHERE ce.id = p_event_id
  FOR UPDATE OF ce;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'EVENT_NOT_FOUND',
      'message', 'Booking or block not found.'
    );
  END IF;

  IF v_event_owner_id <> p_owner_id OR v_room_owner_id <> p_owner_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_EVENT',
      'message', 'You do not have permission to modify this event.'
    );
  END IF;

  IF v_current_status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_cancelled', true,
      'message', 'Event was already cancelled.'
    );
  END IF;

  UPDATE public.calendar_events
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = p_event_id;

  RETURN jsonb_build_object(
    'success', true,
    'event_id', p_event_id,
    'message', 'Booking or block cancelled and dates freed.'
  );
END;
$$;

-- Restrict execution to service_role ONLY
REVOKE EXECUTE ON FUNCTION public.cancel_host_calendar_event_atomic(UUID, UUID)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cancel_host_calendar_event_atomic(UUID, UUID)
  TO service_role;
