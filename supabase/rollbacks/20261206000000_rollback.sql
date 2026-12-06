-- =============================================================================
-- Rollback: 20261206000000_rollback.sql
-- Reverts: 20261206000000_calendar_events_lockdown_writes.sql
-- Description:
--   Recreates the three host write policies on public.calendar_events EXACTLY
--   as defined in 20261121000000_host_availability_and_walkin_protection.sql.
-- =============================================================================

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
