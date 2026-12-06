-- =============================================================================
-- Migration: 20261206000000_calendar_events_lockdown_writes.sql
-- Must run AFTER 20261121000000_host_availability_and_walkin_protection.sql.
-- Description:
--   Drops the direct browser INSERT, UPDATE, and DELETE RLS policies on
--   public.calendar_events so ALL writes must go through the service_role-only
--   atomic RPCs (`create_host_calendar_event_atomic` and
--   `cancel_host_calendar_event_atomic`).
--   Keeps RLS enabled and preserves both SELECT policies:
--     - Strict_Tenant_Owner_Select_CalendarEvents (host reads own events)
--     - Strict_Admin_Select_CalendarEvents (approved admin reads events)
--   Does not alter any table, column, function, or constraint.
-- Safe to re-run (idempotent).
-- =============================================================================

ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Strict_Tenant_Owner_Insert_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Update_CalendarEvents" ON public.calendar_events;
DROP POLICY IF EXISTS "Strict_Tenant_Owner_Delete_CalendarEvents" ON public.calendar_events;
