-- =============================================================================
-- Verification Tests: Property Verification Flag & Tampering Trigger
-- =============================================================================
-- Run in the Supabase SQL Editor AFTER applying:
--   supabase/migrations/20261207000000_add_property_verified_flag.sql
--
-- Wrapped in BEGIN ... ROLLBACK so no test data persists.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_id          uuid := gen_random_uuid();
  v_unapproved_adm_id uuid := gen_random_uuid();
  v_host_id           uuid := gen_random_uuid();
  v_tourist_id        uuid := gen_random_uuid();

  v_prop_id           uuid;
  v_is_verified       boolean;
  v_verified_at       timestamptz;
  v_verified_by       uuid;
  v_prop_name         text;

  v_error_caught      boolean;
  v_error_message     text;
BEGIN
  -- ---------------------------------------------------------------------------
  -- SETUP: Seed temporary users and profiles (rolled back at end)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  BEGIN
    INSERT INTO auth.users (id, aud, role, email)
    VALUES
      (v_admin_id,          'authenticated', 'authenticated', 'admin_verif_test@panaw.ph'),
      (v_unapproved_adm_id, 'authenticated', 'authenticated', 'unapproved_adm_verif_test@panaw.ph'),
      (v_host_id,           'authenticated', 'authenticated', 'host_verif_test@panaw.ph'),
      (v_tourist_id,        'authenticated', 'authenticated', 'tourist_verif_test@panaw.ph')
    ON CONFLICT (id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  INSERT INTO public.profiles (id, email, full_name, role, is_approved)
  VALUES
    (v_admin_id,          'admin_verif_test@panaw.ph',          'Approved Admin',   'admin',    true),
    (v_unapproved_adm_id, 'unapproved_adm_verif_test@panaw.ph', 'Unapproved Admin', 'admin',    false),
    (v_host_id,           'host_verif_test@panaw.ph',           'Test Host',        'homestay', true),
    (v_tourist_id,        'tourist_verif_test@panaw.ph',        'Test Tourist',     'tourist',  true)
  ON CONFLICT (id) DO UPDATE SET
    role = EXCLUDED.role,
    is_approved = EXCLUDED.is_approved,
    full_name = EXCLUDED.full_name;

  -- ---------------------------------------------------------------------------
  -- TEST 1: Default is_verified = false, verified_at = NULL, verified_by = NULL
  --         (normal host INSERT without verification fields succeeds)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_host_id::text, 'role', 'authenticated')::text, true);

  INSERT INTO public.properties (owner_id, name, type, address, status)
  VALUES (v_host_id, 'Test Unverified Stay', 'homestay', 'Bretania, San Agustin', 'active')
  RETURNING id INTO v_prop_id;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT is_verified, verified_at, verified_by
  INTO v_is_verified, v_verified_at, v_verified_by
  FROM public.properties
  WHERE id = v_prop_id;

  IF v_is_verified IS DISTINCT FROM false OR v_verified_at IS NOT NULL OR v_verified_by IS NOT NULL THEN
    RAISE EXCEPTION 'TEST 1 FAILED: Expected default (false, NULL, NULL), got (%, %, %)',
      v_is_verified, v_verified_at, v_verified_by;
  END IF;
  RAISE NOTICE 'PASS: TEST 1 - New property defaults to is_verified = false, verified_at = NULL, verified_by = NULL.';

  -- ---------------------------------------------------------------------------
  -- TEST 2: Host CANNOT set is_verified = true on own property via UPDATE
  --         (PostgREST-style authenticated session is blocked even when
  --         session_user is postgres in the SQL editor)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_host_id::text, 'role', 'authenticated')::text, true);

  v_error_caught := false;
  v_error_message := '';
  BEGIN
    UPDATE public.properties
    SET is_verified = true, verified_at = now(), verified_by = v_host_id
    WHERE id = v_prop_id;
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := true;
    v_error_message := SQLERRM;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  IF NOT v_error_caught OR v_error_message NOT LIKE '%Access Denied%' THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Expected Access Denied when host updates is_verified, got: %', v_error_message;
  END IF;
  RAISE NOTICE 'PASS: TEST 2 - Host cannot set is_verified on own property via UPDATE (Access Denied).';

  -- ---------------------------------------------------------------------------
  -- TEST 3: Host CAN still update harmless fields on own property
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_host_id::text, 'role', 'authenticated')::text, true);

  UPDATE public.properties
  SET name = 'Test Unverified Stay Renamed'
  WHERE id = v_prop_id;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT name, is_verified INTO v_prop_name, v_is_verified
  FROM public.properties WHERE id = v_prop_id;

  IF v_prop_name IS DISTINCT FROM 'Test Unverified Stay Renamed' OR v_is_verified IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'TEST 3 FAILED: Expected harmless rename with is_verified = false, got (%, %)', v_prop_name, v_is_verified;
  END IF;
  RAISE NOTICE 'PASS: TEST 3 - Host can update non-verification fields on own property.';

  -- ---------------------------------------------------------------------------
  -- TEST 4: Host CANNOT set is_verified = true on INSERT
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_host_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_host_id::text, 'role', 'authenticated')::text, true);

  v_error_caught := false;
  v_error_message := '';
  BEGIN
    INSERT INTO public.properties (owner_id, name, type, address, status, is_verified)
    VALUES (v_host_id, 'Sneaky Pre-Verified Stay', 'homestay', 'Bretania', 'active', true);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := true;
    v_error_message := SQLERRM;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  IF NOT v_error_caught OR v_error_message NOT LIKE '%Access Denied%' THEN
    RAISE EXCEPTION 'TEST 4 FAILED: Expected Access Denied when host inserts with is_verified = true, got: %', v_error_message;
  END IF;
  RAISE NOTICE 'PASS: TEST 4 - Host cannot set is_verified = true on INSERT (Access Denied).';

  -- ---------------------------------------------------------------------------
  -- TEST 5: Tourist CANNOT verify an existing property (RLS) OR insert a verified one (trigger)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_tourist_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_tourist_id::text, 'role', 'authenticated')::text, true);

  -- 5a. Attempt UPDATE on host's property (RLS prevents matching rows)
  UPDATE public.properties SET is_verified = true WHERE id = v_prop_id;

  -- 5b. Attempt INSERT with owner_id = tourist (passes RLS, must be blocked by trigger)
  v_error_caught := false;
  v_error_message := '';
  BEGIN
    INSERT INTO public.properties (owner_id, name, type, address, status, is_verified)
    VALUES (v_tourist_id, 'Tourist Verified Stay', 'homestay', 'Bretania', 'active', true);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := true;
    v_error_message := SQLERRM;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT is_verified INTO v_is_verified FROM public.properties WHERE id = v_prop_id;
  IF v_is_verified IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'TEST 5a FAILED: Tourist was able to flip is_verified on host property.';
  END IF;
  IF NOT v_error_caught OR v_error_message NOT LIKE '%Access Denied%' THEN
    RAISE EXCEPTION 'TEST 5b FAILED: Expected Access Denied when tourist inserts with is_verified = true, got: %', v_error_message;
  END IF;
  RAISE NOTICE 'PASS: TEST 5 - Tourist cannot update or insert is_verified = true.';

  -- ---------------------------------------------------------------------------
  -- TEST 6: Unapproved admin CANNOT modify is_verified
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_unapproved_adm_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_unapproved_adm_id::text, 'role', 'authenticated')::text, true);

  v_error_caught := false;
  v_error_message := '';
  BEGIN
    UPDATE public.properties
    SET is_verified = true, verified_at = now(), verified_by = v_unapproved_adm_id
    WHERE id = v_prop_id;
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := true;
    v_error_message := SQLERRM;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  IF NOT v_error_caught OR v_error_message NOT LIKE '%Access Denied%' THEN
    RAISE EXCEPTION 'TEST 6 FAILED: Expected Access Denied for unapproved admin, got: %', v_error_message;
  END IF;
  RAISE NOTICE 'PASS: TEST 6 - Unapproved admin cannot modify is_verified (Access Denied).';

  -- ---------------------------------------------------------------------------
  -- TEST 7: Approved admin CAN verify a property (verified_at & verified_by set)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  UPDATE public.properties
  SET is_verified = true, verified_at = now(), verified_by = v_admin_id
  WHERE id = v_prop_id;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT is_verified, verified_at, verified_by
  INTO v_is_verified, v_verified_at, v_verified_by
  FROM public.properties
  WHERE id = v_prop_id;

  IF v_is_verified IS DISTINCT FROM true OR v_verified_at IS NULL OR v_verified_by IS DISTINCT FROM v_admin_id THEN
    RAISE EXCEPTION 'TEST 7 FAILED: Expected verified state for approved admin, got (%, %, %)',
      v_is_verified, v_verified_at, v_verified_by;
  END IF;
  RAISE NOTICE 'PASS: TEST 7 - Approved admin can verify property with verified_at and verified_by.';

  -- ---------------------------------------------------------------------------
  -- TEST 8: Approved admin CAN un-verify a property (clearing verified_at & verified_by)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_id::text, 'role', 'authenticated')::text, true);

  UPDATE public.properties
  SET is_verified = false, verified_at = NULL, verified_by = NULL
  WHERE id = v_prop_id;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT is_verified, verified_at, verified_by
  INTO v_is_verified, v_verified_at, v_verified_by
  FROM public.properties
  WHERE id = v_prop_id;

  IF v_is_verified IS DISTINCT FROM false OR v_verified_at IS NOT NULL OR v_verified_by IS NOT NULL THEN
    RAISE EXCEPTION 'TEST 8 FAILED: Expected un-verified state (false, NULL, NULL), got (%, %, %)',
      v_is_verified, v_verified_at, v_verified_by;
  END IF;
  RAISE NOTICE 'PASS: TEST 8 - Approved admin can un-verify property and clear audit columns.';

  -- ---------------------------------------------------------------------------
  -- TEST 9: service_role path works (used by setPropertyVerified server action)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  UPDATE public.properties
  SET is_verified = true, verified_at = now(), verified_by = v_admin_id
  WHERE id = v_prop_id;

  SELECT is_verified, verified_by INTO v_is_verified, v_verified_by
  FROM public.properties WHERE id = v_prop_id;

  IF v_is_verified IS DISTINCT FROM true OR v_verified_by IS DISTINCT FROM v_admin_id THEN
    RAISE EXCEPTION 'TEST 9 FAILED: service_role update did not persist.';
  END IF;
  RAISE NOTICE 'PASS: TEST 9 - service_role path can verify properties.';

  -- ---------------------------------------------------------------------------
  -- TEST 10: Direct SQL editor session (no JWT role claim, postgres/supabase_admin)
  -- ---------------------------------------------------------------------------
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  IF session_user IN ('postgres', 'supabase_admin') THEN
    UPDATE public.properties
    SET is_verified = false, verified_at = NULL, verified_by = NULL
    WHERE id = v_prop_id;

    SELECT is_verified INTO v_is_verified FROM public.properties WHERE id = v_prop_id;
    IF v_is_verified IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'TEST 10 FAILED: Direct SQL editor session could not update is_verified.';
    END IF;
    RAISE NOTICE 'PASS: TEST 10 - Direct SQL editor session (%) works without JWT claim.', session_user;
  ELSE
    RAISE NOTICE 'SKIP: TEST 10 - session_user is %, not postgres/supabase_admin.', session_user;
  END IF;

  RAISE NOTICE 'ALL PROPERTY VERIFIED FLAG TESTS PASSED!';
END $$;

ROLLBACK;
