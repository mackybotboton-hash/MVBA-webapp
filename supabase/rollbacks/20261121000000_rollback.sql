-- =============================================================================
-- Rollback: 20261121000000_rollback.sql
-- Reverts: 20261121000000_host_availability_and_walkin_protection.sql
-- Notes:
--   - Restores the original two RLS policies on public.calendar_events FIRST,
--     then drops the new policies so hosts never lose access.
--   - Removes the new RPCs, constraints, indexes, and added columns WITHOUT
--     deleting any existing rows.
-- =============================================================================

-- 1. Restore original RLS policies first
DROP POLICY IF EXISTS "Owners can manage their calendar events" ON public.calendar_events;
CREATE POLICY "Owners can manage their calendar events"
  ON public.calendar_events
  FOR ALL
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Anyone can view calendar events for availability" ON public.calendar_events;
CREATE POLICY "Anyone can view calendar events for availability"
  ON public.calendar_events
  FOR SELECT
  USING (true);

-- 2. Drop new RLS policies
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Select_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Insert_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Update_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Delete_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Admin_Select_CalendarEvents" ON public.calendar_events;

-- 3. Drop atomic RPCs
DROP FUNCTION IF EXISTS public.create_host_calendar_event_atomic(
  UUID, UUID, TEXT, DATE, DATE, TEXT, TEXT, TEXT, TEXT, INT, TEXT, NUMERIC
);
DROP FUNCTION IF EXISTS public.cancel_host_calendar_event_atomic(UUID, UUID);

-- 4. Drop new constraints and indexes
ALTER TABLE public.calendar_events
  DROP CONSTRAINT IF EXISTS no_overlapping_calendar_events,
  DROP CONSTRAINT IF EXISTS calendar_events_date_range_check,
  DROP CONSTRAINT IF EXISTS calendar_events_guest_count_check,
  DROP CONSTRAINT IF EXISTS calendar_events_booking_source_check,
  DROP CONSTRAINT IF EXISTS calendar_events_status_check,
  DROP CONSTRAINT IF EXISTS calendar_events_amount_paid_check;

DROP INDEX IF EXISTS public.idx_calendar_events_room_dates;
DROP INDEX IF EXISTS public.idx_calendar_events_owner;

-- 5. Drop added columns (existing rows & original columns stay intact)
ALTER TABLE public.calendar_events
  DROP COLUMN IF EXISTS guest_name,
  DROP COLUMN IF EXISTS guest_phone,
  DROP COLUMN IF EXISTS guest_count,
  DROP COLUMN IF EXISTS booking_source,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS amount_paid;
