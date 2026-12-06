-- =============================================================================
-- Test Script: calendar_events_lockdown_test.sql
-- Tests: 20261206000000_calendar_events_lockdown_writes.sql
-- Execution: Runs inside BEGIN ... ROLLBACK so NO test data persists.
--
-- Covers:
--   TEST 1: Authenticated host direct INSERT on their own room is rejected
--   TEST 2: Authenticated host direct UPDATE on their own event changes nothing / is rejected
--   TEST 3: Authenticated host direct DELETE on their own event removes nothing / is rejected
--   TEST 4: Authenticated host can still SELECT their own events
--   TEST 5: Authenticated host cannot SELECT another host's events
--   TEST 6: anon reads 0 rows
--   TEST 7: create_host_calendar_event_atomic and cancel_host_calendar_event_atomic
--           still work as service_role
--   TEST 8: Deleting a room (as service_role) cascades and removes its calendar_events
--   TEST 9: request_booking_atomic_v2 still sees active calendar_events
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_today_manila date := (now() AT TIME ZONE 'Asia/Manila')::date;
  v_tourist_id   uuid := '44444444-4444-4444-8444-444444444441';
  v_host_a_id    uuid := '44444444-4444-4444-8444-444444444442';
  v_host_b_id    uuid := '44444444-4444-4444-8444-444444444443';
  v_prop_a_id    uuid;
  v_prop_b_id    uuid;
  v_room_a_id    uuid;
  v_room_b_id    uuid;
  v_room_del_id  uuid;
  v_event_a_id   uuid;
  v_event_b_id   uuid;
  v_event_del_id uuid;
  v_res          jsonb;
  v_count        int;
  v_rows_affected int;
  v_title_after  text;
  v_rls_blocked  boolean;
BEGIN
  -- Setup as service_role
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  RAISE NOTICE '==============================================================';
  RAISE NOTICE 'Starting calendar_events Write-Lockdown Test Suite';
  RAISE NOTICE 'Today (Asia/Manila): %', v_today_manila;
  RAISE NOTICE '==============================================================';

  -- Create isolated test users, profiles, properties, and rooms
  BEGIN
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
      (v_tourist_id, 'authenticated', 'authenticated', 'lockdown_tourist@panaw.ph'),
      (v_host_a_id,  'authenticated', 'authenticated', 'lockdown_host_a@panaw.ph'),
      (v_host_b_id,  'authenticated', 'authenticated', 'lockdown_host_b@panaw.ph')
    ON CONFLICT (id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  INSERT INTO public.profiles (id, email, full_name, role, is_approved)
  VALUES
    (v_tourist_id, 'lockdown_tourist@panaw.ph', 'Lockdown Tourist', 'tourist', true),
    (v_host_a_id,  'lockdown_host_a@panaw.ph',  'Lockdown Host A',  'homestay', true),
    (v_host_b_id,  'lockdown_host_b@panaw.ph',  'Lockdown Host B',  'resort', true)
  ON CONFLICT (id) DO UPDATE
    SET role = EXCLUDED.role, is_approved = true;

  INSERT INTO public.properties (owner_id, type, name, status)
  VALUES (v_host_a_id, 'homestay', 'Lockdown Homestay A', 'active')
  RETURNING id INTO v_prop_a_id;

  INSERT INTO public.properties (owner_id, type, name, status)
  VALUES (v_host_b_id, 'resort', 'Lockdown Resort B', 'active')
  RETURNING id INTO v_prop_b_id;

  INSERT INTO public.rooms (property_id, name, base_price, max_capacity, is_active)
  VALUES (v_prop_a_id, 'Lockdown Room A1', 1500, 4, true)
  RETURNING id INTO v_room_a_id;

  INSERT INTO public.rooms (property_id, name, base_price, max_capacity, is_active)
  VALUES (v_prop_a_id, 'Lockdown Room DeleteTest', 1500, 2, true)
  RETURNING id INTO v_room_del_id;

  INSERT INTO public.rooms (property_id, name, base_price, max_capacity, is_active)
  VALUES (v_prop_b_id, 'Lockdown Room B1', 2500, 4, true)
  RETURNING id INTO v_room_b_id;

  -- Seed 1 event for Host A and 1 event for Host B using the service_role RPC
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 5, v_today_manila + 7,
    NULL, 'Seed event A', 'Maria Santos', '09171112222', 2, 'walk_in', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'SETUP FAILED: Host A RPC insert failed: %', v_res;
  END IF;
  v_event_a_id := (v_res->>'event_id')::uuid;

  v_res := public.create_host_calendar_event_atomic(
    v_host_b_id, v_room_b_id, 'offline_booking',
    v_today_manila + 5, v_today_manila + 7,
    NULL, 'Seed event B', 'Host B Guest', '09189998888', 2, 'facebook', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'SETUP FAILED: Host B RPC insert failed: %', v_res;
  END IF;
  v_event_b_id := (v_res->>'event_id')::uuid;

  -- ---------------------------------------------------------------------------
  -- TEST 1: Authenticated host direct INSERT on their OWN room is REJECTED
  -- ---------------------------------------------------------------------------
  v_rls_blocked := false;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);
  BEGIN
    INSERT INTO public.calendar_events (
      owner_id, property_id, room_id, title, start_date, end_date, event_type
    ) VALUES (
      v_host_a_id, v_prop_a_id, v_room_a_id, 'Direct Browser Insert',
      v_today_manila + 10, v_today_manila + 12, 'maintenance'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_rls_blocked := true;
  END;
  RESET ROLE;

  IF NOT v_rls_blocked THEN
    RAISE EXCEPTION 'TEST 1 FAILED: Host A was allowed to directly INSERT into calendar_events!';
  END IF;
  RAISE NOTICE 'PASS: TEST 1 - Authenticated host direct INSERT on own room rejected.';

  -- ---------------------------------------------------------------------------
  -- TEST 2: Authenticated host direct UPDATE on own event changes 0 rows / rejected
  -- ---------------------------------------------------------------------------
  v_rows_affected := 0;
  v_rls_blocked := false;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);
  BEGIN
    UPDATE public.calendar_events
    SET title = 'Tampered Title', status = 'cancelled'
    WHERE id = v_event_a_id;
    GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN
    v_rls_blocked := true;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SELECT title INTO v_title_after FROM public.calendar_events WHERE id = v_event_a_id;
  IF (NOT v_rls_blocked AND v_rows_affected <> 0) OR v_title_after = 'Tampered Title' THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Direct UPDATE modified calendar_events (rows=%, title=%)!', v_rows_affected, v_title_after;
  END IF;
  RAISE NOTICE 'PASS: TEST 2 - Authenticated host direct UPDATE changed 0 rows (title intact).';

  -- ---------------------------------------------------------------------------
  -- TEST 3: Authenticated host direct DELETE on own event removes 0 rows / rejected
  -- ---------------------------------------------------------------------------
  v_rows_affected := 0;
  v_rls_blocked := false;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);
  BEGIN
    DELETE FROM public.calendar_events WHERE id = v_event_a_id;
    GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN
    v_rls_blocked := true;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SELECT COUNT(*) INTO v_count FROM public.calendar_events WHERE id = v_event_a_id;
  IF (NOT v_rls_blocked AND v_rows_affected <> 0) OR v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 3 FAILED: Direct DELETE removed calendar_events row (rows=%, remaining=%)!', v_rows_affected, v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 3 - Authenticated host direct DELETE removed 0 rows (row intact).';

  -- ---------------------------------------------------------------------------
  -- TEST 4: Authenticated host can still SELECT their OWN events
  -- ---------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);

  SELECT COUNT(*) INTO v_count
  FROM public.calendar_events
  WHERE id = v_event_a_id;
  RESET ROLE;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'TEST 4 FAILED: Host A could not SELECT their own event (count=%)!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 4 - Authenticated host can still SELECT own events.';

  -- ---------------------------------------------------------------------------
  -- TEST 5: Authenticated host CANNOT SELECT another host's events
  -- ---------------------------------------------------------------------------
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);

  SELECT COUNT(*) INTO v_count
  FROM public.calendar_events
  WHERE id = v_event_b_id;
  RESET ROLE;

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'TEST 5 FAILED: Host A read Host B event (count=%)!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 5 - Authenticated host cannot SELECT another host events.';

  -- ---------------------------------------------------------------------------
  -- TEST 6: anon reads 0 rows
  -- ---------------------------------------------------------------------------
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);

  SELECT COUNT(*) INTO v_count FROM public.calendar_events;
  RESET ROLE;

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'TEST 6 FAILED: anon read % rows from calendar_events!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 6 - anon reads 0 rows from calendar_events.';

  -- ---------------------------------------------------------------------------
  -- TEST 7: Host RPCs (create & cancel) still work as service_role
  -- ---------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'maintenance',
    v_today_manila + 20, v_today_manila + 22,
    'Roof Check', NULL, NULL, NULL, NULL, NULL, NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 7a FAILED: create_host_calendar_event_atomic failed: %', v_res;
  END IF;

  v_res := public.cancel_host_calendar_event_atomic(v_host_a_id, (v_res->>'event_id')::uuid);
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 7b FAILED: cancel_host_calendar_event_atomic failed: %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 7 - create_host_calendar_event_atomic and cancel_host_calendar_event_atomic work as service_role.';

  -- ---------------------------------------------------------------------------
  -- TEST 8: Deleting a room (as service_role) still cascades calendar_events
  -- ---------------------------------------------------------------------------
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_del_id, 'maintenance',
    v_today_manila + 25, v_today_manila + 27,
    'Pre-delete Block', NULL, NULL, NULL, NULL, NULL, NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 8 setup FAILED: could not create event on room to delete: %', v_res;
  END IF;
  v_event_del_id := (v_res->>'event_id')::uuid;

  DELETE FROM public.rooms WHERE id = v_room_del_id;

  SELECT COUNT(*) INTO v_count
  FROM public.calendar_events
  WHERE id = v_event_del_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'TEST 8 FAILED: calendar_events row survived room deletion (count=%)!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 8 - Deleting a room cascades and removes its calendar_events.';

  -- ---------------------------------------------------------------------------
  -- TEST 9: request_booking_atomic_v2 still sees active calendar_events
  -- ---------------------------------------------------------------------------
  -- Overlaps Host A's active walk-in (today + 5 .. today + 7)
  v_res := public.request_booking_atomic_v2(
    v_tourist_id, v_room_a_id,
    v_today_manila + 6, v_today_manila + 8,
    2, 3000, 1000, 30, 240, 2760, 100, 'Overlaps active walk-in after lockdown'
  )::jsonb;
  IF (v_res->>'success')::boolean OR v_res->>'message' <> 'These dates are not available.' THEN
    RAISE EXCEPTION 'TEST 9 FAILED: request_booking_atomic_v2 should reject overlap with active event, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 9 - request_booking_atomic_v2 still sees and enforces active calendar_events.';

  RAISE NOTICE '==============================================================';
  RAISE NOTICE 'ALL 9 LOCKDOWN TESTS PASSED! Rolling back transaction cleanly.';
  RAISE NOTICE '==============================================================';
END $$;

ROLLBACK;
