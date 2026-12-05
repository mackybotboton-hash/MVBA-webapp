-- =============================================================================
-- Test Script: host_availability_test.sql
-- Tests: 20261121000000_host_availability_and_walkin_protection.sql
-- Execution: Runs inside BEGIN ... ROLLBACK so NO test data persists.
--
-- Covers:
--   PRECONDITION: RPC privileges (anon/authenticated blocked, service_role allowed)
--   TEST 1: Same-day check-out then check-in is allowed
--   TEST 2: Real overlap with an active walk-in is rejected
--   TEST 3: Overlap with pending, accepted, and completed online bookings is rejected
--   TEST 4: Cancelled and declined online bookings do NOT block
--   TEST 5: Cancelled walk-in does NOT block (via cancel_host_calendar_event_atomic)
--   TEST 6: Maintenance / personal block counts as unavailable
--   TEST 7: Invalid dates (start >= end) are rejected
--   TEST 8: Host cannot attach an event to another host's room (RPC + RLS)
--   TEST 9: anon cannot read calendar_events (0 rows / denied)
--   TEST 10: Owner can read their own calendar_events (and NOT another host's)
--   TEST 11: Online booking RPC (request_booking_atomic_v2) vs calendar_events:
--            11a) overlaps active walk-in -> rejected
--            11b) starts on walk-in check-out day -> allowed
--            11c) walk-in cancelled -> online booking allowed
--            11d) overlaps active maintenance block -> rejected
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_today_manila date := (now() AT TIME ZONE 'Asia/Manila')::date;
  v_tourist_id uuid := '11111111-1111-4111-8111-111111111111';
  v_host_a_id  uuid := '22222222-2222-4222-8222-222222222222';
  v_host_b_id  uuid := '33333333-3333-4333-8333-333333333333';
  v_prop_a_id  uuid;
  v_prop_b_id  uuid;
  v_room_a_id  uuid;
  v_room_b_id  uuid;
  v_booking_id uuid;
  v_event_id   uuid;
  v_res        jsonb;
  v_proc_rec   record;
  v_count      int;
  v_rls_blocked boolean;
BEGIN
  -- Run setup as service_role
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  RAISE NOTICE '==============================================================';
  RAISE NOTICE 'Starting Host Availability & Walk-in Protection Test Suite';
  RAISE NOTICE 'Today (Asia/Manila): %', v_today_manila;
  RAISE NOTICE '==============================================================';

  -- ---------------------------------------------------------------------------
  -- PRECONDITION: Verify EXECUTE privileges on host RPCs and request_booking_atomic_v2
  -- ---------------------------------------------------------------------------
  FOR v_proc_rec IN (
    SELECT p.oid AS fn_oid, p.oid::regprocedure::text AS fn_sig
    FROM pg_proc p
    JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'create_host_calendar_event_atomic',
        'cancel_host_calendar_event_atomic',
        'request_booking_atomic_v2'
      )
  ) LOOP
    IF has_function_privilege('anon', v_proc_rec.fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'PRECONDITION FAILED: anon has EXECUTE on %', v_proc_rec.fn_sig;
    END IF;
    IF has_function_privilege('authenticated', v_proc_rec.fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'PRECONDITION FAILED: authenticated has EXECUTE on %', v_proc_rec.fn_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_proc_rec.fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'PRECONDITION FAILED: service_role lacks EXECUTE on %', v_proc_rec.fn_sig;
    END IF;
    RAISE NOTICE 'PRECONDITION PASS: % privileges locked to service_role only', v_proc_rec.fn_sig;
  END LOOP;

  -- ---------------------------------------------------------------------------
  -- SETUP: Create isolated test users, profiles, properties, and rooms
  -- ---------------------------------------------------------------------------
  BEGIN
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
      (v_tourist_id, 'authenticated', 'authenticated', 'avail_test_tourist@panaw.ph'),
      (v_host_a_id,  'authenticated', 'authenticated', 'avail_test_host_a@panaw.ph'),
      (v_host_b_id,  'authenticated', 'authenticated', 'avail_test_host_b@panaw.ph')
    ON CONFLICT (id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  INSERT INTO public.profiles (id, email, full_name, role, is_approved)
  VALUES
    (v_tourist_id, 'avail_test_tourist@panaw.ph', 'Test Tourist', 'tourist', true),
    (v_host_a_id,  'avail_test_host_a@panaw.ph',  'Test Host A',  'homestay', true),
    (v_host_b_id,  'avail_test_host_b@panaw.ph',  'Test Host B',  'resort', true)
  ON CONFLICT (id) DO UPDATE
    SET role = EXCLUDED.role, is_approved = true;

  INSERT INTO public.properties (owner_id, type, name, status)
  VALUES (v_host_a_id, 'homestay', 'Test Homestay A', 'active')
  RETURNING id INTO v_prop_a_id;

  INSERT INTO public.properties (owner_id, type, name, status)
  VALUES (v_host_b_id, 'resort', 'Test Resort B', 'active')
  RETURNING id INTO v_prop_b_id;

  INSERT INTO public.rooms (property_id, name, base_price, max_capacity, is_active)
  VALUES (v_prop_a_id, 'Room A1', 1500, 4, true)
  RETURNING id INTO v_room_a_id;

  INSERT INTO public.rooms (property_id, name, base_price, max_capacity, is_active)
  VALUES (v_prop_b_id, 'Room B1', 2500, 4, true)
  RETURNING id INTO v_room_b_id;

  -- ---------------------------------------------------------------------------
  -- TEST 1: Same-day check-out then check-in is ALLOWED
  -- ---------------------------------------------------------------------------
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila, v_today_manila + 2,
    NULL, 'First guest', 'Maria Santos', '09171112222', 2, 'walk_in', 3000
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 1a FAILED: initial walk-in rejected: %', v_res;
  END IF;
  v_event_id := (v_res->>'event_id')::uuid;

  -- Second guest checks in on exact check-out day (today + 2 -> today + 4)
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 2, v_today_manila + 4,
    NULL, 'Back-to-back guest', 'Jose Reyes', '09182223333', 2, 'facebook', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 1b FAILED: same-day checkout/checkin should succeed: %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 1 - Same-day check-out then check-in allowed.';

  -- ---------------------------------------------------------------------------
  -- TEST 2: Real overlap with an active walk-in is REJECTED
  -- ---------------------------------------------------------------------------
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 1, v_today_manila + 3,
    NULL, NULL, 'Overlap Guest', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'EVENT_CONFLICT' THEN
    RAISE EXCEPTION 'TEST 2 FAILED: expected EVENT_CONFLICT, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 2 - Real overlap with active walk-in rejected.';

  -- ---------------------------------------------------------------------------
  -- TEST 3: Overlap with pending, accepted, and completed online bookings REJECTED
  --   (Note: insert booking first, then UPDATE status so BEFORE INSERT triggers
  --    cannot override the test status.)
  -- ---------------------------------------------------------------------------
  -- 3a. Pending online booking (today + 10 .. today + 12)
  INSERT INTO public.bookings (
    tourist_id, room_id, check_in_date, check_out_date, guest_count, total_price, status
  ) VALUES (
    v_tourist_id, v_room_a_id, v_today_manila + 10, v_today_manila + 12, 2, 3000, 'pending'
  ) RETURNING id INTO v_booking_id;
  UPDATE public.bookings SET status = 'pending' WHERE id = v_booking_id;

  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 11, v_today_manila + 13,
    NULL, NULL, 'Overlaps Pending', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'BOOKING_CONFLICT' THEN
    RAISE EXCEPTION 'TEST 3a FAILED: pending booking should block walk-in, got %', v_res;
  END IF;

  -- 3b. Accepted online booking
  UPDATE public.bookings SET status = 'accepted' WHERE id = v_booking_id;
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 11, v_today_manila + 13,
    NULL, NULL, 'Overlaps Accepted', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'BOOKING_CONFLICT' THEN
    RAISE EXCEPTION 'TEST 3b FAILED: accepted booking should block walk-in, got %', v_res;
  END IF;

  -- 3c. Completed online booking
  UPDATE public.bookings SET status = 'completed' WHERE id = v_booking_id;
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 11, v_today_manila + 13,
    NULL, NULL, 'Overlaps Completed', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'BOOKING_CONFLICT' THEN
    RAISE EXCEPTION 'TEST 3c FAILED: completed booking should block walk-in, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 3 - Pending, accepted, and completed online bookings all block overlap.';

  -- ---------------------------------------------------------------------------
  -- TEST 4: Cancelled and declined online bookings do NOT block
  -- ---------------------------------------------------------------------------
  -- 4a. Cancelled
  UPDATE public.bookings SET status = 'cancelled' WHERE id = v_booking_id;
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 10, v_today_manila + 12,
    NULL, NULL, 'After Cancelled', NULL, 1, 'walk_in', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 4a FAILED: cancelled booking should NOT block, got %', v_res;
  END IF;

  -- 4b. Declined (on fresh dates today + 20 .. today + 22)
  INSERT INTO public.bookings (
    tourist_id, room_id, check_in_date, check_out_date, guest_count, total_price, status
  ) VALUES (
    v_tourist_id, v_room_a_id, v_today_manila + 20, v_today_manila + 22, 2, 3000, 'pending'
  ) RETURNING id INTO v_booking_id;
  UPDATE public.bookings SET status = 'declined' WHERE id = v_booking_id;

  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 20, v_today_manila + 22,
    NULL, NULL, 'After Declined', NULL, 1, 'other', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 4b FAILED: declined booking should NOT block, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 4 - Cancelled and declined online bookings do not block.';

  -- ---------------------------------------------------------------------------
  -- TEST 5: Cancelled walk-in does NOT block
  -- ---------------------------------------------------------------------------
  v_res := public.cancel_host_calendar_event_atomic(v_host_a_id, v_event_id);
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 5a FAILED: cancel walk-in failed: %', v_res;
  END IF;

  -- Re-booking the exact dates of the cancelled walk-in (today .. today + 2) must now succeed
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila, v_today_manila + 2,
    NULL, NULL, 'Replacement Guest', NULL, 1, 'walk_in', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 5b FAILED: cancelled walk-in should not block, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 5 - Cancelled walk-in frees dates for new booking.';

  -- ---------------------------------------------------------------------------
  -- TEST 6: Maintenance / personal block counts as unavailable
  -- ---------------------------------------------------------------------------
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'maintenance',
    v_today_manila + 30, v_today_manila + 32,
    'AC Repair', 'Technician scheduled', NULL, NULL, NULL, NULL, NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 6a FAILED: maintenance block insert failed: %', v_res;
  END IF;

  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 31, v_today_manila + 33,
    NULL, NULL, 'Blocked Guest', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'EVENT_CONFLICT' THEN
    RAISE EXCEPTION 'TEST 6b FAILED: maintenance block should reject overlapping walk-in, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 6 - Maintenance block prevents overlapping booking.';

  -- ---------------------------------------------------------------------------
  -- TEST 7: Invalid dates (start >= end) are REJECTED
  -- ---------------------------------------------------------------------------
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 40, v_today_manila + 40,
    NULL, NULL, 'Same Day Invalid', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'INVALID_DATES' THEN
    RAISE EXCEPTION 'TEST 7a FAILED: start = end should be rejected, got %', v_res;
  END IF;

  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'maintenance',
    v_today_manila + 42, v_today_manila + 40,
    'Reversed Dates', NULL, NULL, NULL, NULL, NULL, NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'INVALID_DATES' THEN
    RAISE EXCEPTION 'TEST 7b FAILED: start > end should be rejected, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 7 - Invalid dates (start >= end) rejected.';

  -- ---------------------------------------------------------------------------
  -- TEST 8: Host CANNOT attach an event to another host's room (RPC + RLS)
  -- ---------------------------------------------------------------------------
  -- 8a. Via RPC: Host A tries to book Host B's room
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_b_id, 'offline_booking',
    v_today_manila + 50, v_today_manila + 52,
    NULL, NULL, 'Cross-Tenant Attempt', NULL, 1, 'walk_in', NULL
  );
  IF (v_res->>'success')::boolean OR v_res->>'error_code' <> 'UNAUTHORIZED_ROOM' THEN
    RAISE EXCEPTION 'TEST 8a FAILED: cross-tenant RPC should return UNAUTHORIZED_ROOM, got %', v_res;
  END IF;

  -- 8b. Via direct RLS INSERT as authenticated Host A into Host B's room
  v_rls_blocked := false;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);
  BEGIN
    INSERT INTO public.calendar_events (
      owner_id, property_id, room_id, title, start_date, end_date, event_type
    ) VALUES (
      v_host_a_id, v_prop_b_id, v_room_b_id, 'Sneaky Insert',
      v_today_manila + 50, v_today_manila + 52, 'maintenance'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_rls_blocked := true;
  END;
  RESET ROLE;

  IF NOT v_rls_blocked THEN
    RAISE EXCEPTION 'TEST 8b FAILED: RLS allowed Host A to insert into Host B room!';
  END IF;
  RAISE NOTICE 'PASS: TEST 8 - Host cannot attach an event to another host room (RPC & RLS).';

  -- ---------------------------------------------------------------------------
  -- TEST 9: anon CANNOT read calendar_events
  -- ---------------------------------------------------------------------------
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);

  SELECT COUNT(*) INTO v_count FROM public.calendar_events;
  RESET ROLE;

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'TEST 9 FAILED: anon was able to read % calendar_events rows!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 9 - anon reads 0 rows from calendar_events.';

  -- ---------------------------------------------------------------------------
  -- TEST 10: Owner CAN read their own events, and NOT another host's events
  -- ---------------------------------------------------------------------------
  -- Create 1 event for Host B as service_role
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_res := public.create_host_calendar_event_atomic(
    v_host_b_id, v_room_b_id, 'offline_booking',
    v_today_manila + 60, v_today_manila + 62,
    NULL, NULL, 'Host B Secret Guest', '09998887777', 2, 'walk_in', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 10 setup FAILED: Host B walk-in failed: %', v_res;
  END IF;

  -- Switch to Host A and verify visibility
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_a_id::text, true);

  SELECT COUNT(*) INTO v_count
  FROM public.calendar_events
  WHERE room_id = v_room_a_id;
  IF v_count < 1 THEN
    RAISE EXCEPTION 'TEST 10a FAILED: Host A could not read their own calendar_events!';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.calendar_events
  WHERE room_id = v_room_b_id;
  RESET ROLE;

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'TEST 10b FAILED: Host A read % rows belonging to Host B!', v_count;
  END IF;
  RAISE NOTICE 'PASS: TEST 10 - Owner reads own events and cannot see other hosts events.';

  -- ---------------------------------------------------------------------------
  -- TEST 11: Online booking RPC (request_booking_atomic_v2) vs calendar_events
  -- ---------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  -- Setup an active walk-in on Room A1 for today + 70 .. today + 72
  v_res := public.create_host_calendar_event_atomic(
    v_host_a_id, v_room_a_id, 'offline_booking',
    v_today_manila + 70, v_today_manila + 72,
    NULL, 'Online conflict test', 'Active Walk-in', '09170001111', 2, 'walk_in', NULL
  );
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 11 setup FAILED: walk-in creation failed: %', v_res;
  END IF;
  v_event_id := (v_res->>'event_id')::uuid;

  -- 11a. Online booking overlapping an active walk-in is REJECTED
  v_res := public.request_booking_atomic_v2(
    v_tourist_id, v_room_a_id,
    v_today_manila + 71, v_today_manila + 73,
    2, 3000, 1000, 30, 240, 2760, 100, 'Overlaps active walk-in'
  )::jsonb;
  IF (v_res->>'success')::boolean OR v_res->>'message' <> 'These dates are not available.' THEN
    RAISE EXCEPTION 'TEST 11a FAILED: online booking overlapping active walk-in should be rejected, got %', v_res;
  END IF;

  -- 11b. Online booking starting on the walk-in check-out day (today + 72 .. today + 74) is ALLOWED
  v_res := public.request_booking_atomic_v2(
    v_tourist_id, v_room_a_id,
    v_today_manila + 72, v_today_manila + 74,
    2, 3000, 1000, 30, 240, 2760, 100, 'Same-day turnaround after walk-in'
  )::jsonb;
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 11b FAILED: online booking starting on walk-in checkout day should succeed, got %', v_res;
  END IF;

  -- 11c. Online booking is ALLOWED once the walk-in is cancelled
  v_res := public.cancel_host_calendar_event_atomic(v_host_a_id, v_event_id);
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 11c setup FAILED: cancelling walk-in failed: %', v_res;
  END IF;

  v_res := public.request_booking_atomic_v2(
    v_tourist_id, v_room_a_id,
    v_today_manila + 70, v_today_manila + 72,
    2, 3000, 1000, 30, 240, 2760, 100, 'Booked after walk-in cancelled'
  )::jsonb;
  IF NOT (v_res->>'success')::boolean THEN
    RAISE EXCEPTION 'TEST 11c FAILED: online booking should succeed after walk-in cancelled, got %', v_res;
  END IF;

  -- 11d. Online booking overlapping an active maintenance block (today + 30 .. today + 32 from TEST 6) is REJECTED
  v_res := public.request_booking_atomic_v2(
    v_tourist_id, v_room_a_id,
    v_today_manila + 31, v_today_manila + 33,
    2, 3000, 1000, 30, 240, 2760, 100, 'Overlaps maintenance block'
  )::jsonb;
  IF (v_res->>'success')::boolean OR v_res->>'message' <> 'These dates are not available.' THEN
    RAISE EXCEPTION 'TEST 11d FAILED: online booking overlapping maintenance block should be rejected, got %', v_res;
  END IF;
  RAISE NOTICE 'PASS: TEST 11 - request_booking_atomic_v2 enforces active walk-ins/blocks and allows checkout-day & cancelled.';

  RAISE NOTICE '==============================================================';
  RAISE NOTICE 'ALL 11 TESTS PASSED! Rolling back transaction cleanly.';
  RAISE NOTICE '==============================================================';
END $$;

ROLLBACK;
