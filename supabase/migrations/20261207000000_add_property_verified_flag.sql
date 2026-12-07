-- =============================================================================
-- Migration: 20261207000000_add_property_verified_flag.sql
-- Purpose:
--   1. Add real verification columns to public.properties:
--        - is_verified boolean NOT NULL DEFAULT false
--        - verified_at timestamptz NULL
--        - verified_by uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL
--      Existing properties default to is_verified = false (never auto-verified).
--   2. Attach a BEFORE INSERT OR UPDATE trigger that blocks any non-admin from
--      setting or modifying is_verified, verified_at, or verified_by.
-- Idempotent & safe to re-run. Does not touch unrelated tables or policies.
-- =============================================================================

-- 1. Add verification columns (idempotent)
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS is_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS verified_by uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL;

-- 2. Trigger function: prevent non-admin tampering with verification fields
CREATE OR REPLACE FUNCTION public.prevent_property_verification_tampering()
RETURNS trigger AS $$
DECLARE
  v_jwt_role text;
  v_caller_role user_role;
  v_caller_approved boolean;
  v_is_privileged boolean := false;
  v_needs_check boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Block non-admins from inserting a pre-verified property or forged audit fields.
    -- Normal host inserts omit these columns (defaulting to false / NULL) and pass through.
    IF (NEW.is_verified IS TRUE)
       OR (NEW.verified_at IS NOT NULL)
       OR (NEW.verified_by IS NOT NULL) THEN
      v_needs_check := true;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Only check when a verification column is actually being changed so normal
    -- host edits (name, description, policies, etc.) remain unaffected.
    IF (OLD.is_verified IS DISTINCT FROM NEW.is_verified)
       OR (OLD.verified_at IS DISTINCT FROM NEW.verified_at)
       OR (OLD.verified_by IS DISTINCT FROM NEW.verified_by) THEN
      v_needs_check := true;
    END IF;
  END IF;

  IF NOT v_needs_check THEN
    RETURN NEW;
  END IF;

  -- NOTE: Do NOT use current_user here. Because this function is SECURITY DEFINER,
  -- current_user is the function owner, not the caller.
  v_jwt_role := coalesce(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(auth.jwt() ->> 'role', '')
  );

  -- 1. Allow service_role (used by trusted server actions via createAdminClient).
  IF v_jwt_role = 'service_role' THEN
    v_is_privileged := true;
  END IF;

  -- 2. Allow direct SQL editor / migration sessions where session_user is
  --    'postgres' or 'supabase_admin' AND no PostgREST JWT role claim is present.
  --    PostgREST always connects as session_user = 'authenticator' and sets a JWT
  --    role claim, so browser/API calls can never hit this branch. Checking that
  --    v_jwt_role IS NULL also ensures SQL-editor tests that simulate PostgREST
  --    via set_config('request.jwt.claim.role', 'authenticated', true) are still
  --    enforced by the admin check below.
  IF NOT v_is_privileged
     AND v_jwt_role IS NULL
     AND session_user IN ('postgres', 'supabase_admin') THEN
    v_is_privileged := true;
  END IF;

  -- 3. Allow approved admins authenticated via Supabase Auth.
  IF NOT v_is_privileged AND auth.uid() IS NOT NULL THEN
    SELECT role, is_approved INTO v_caller_role, v_caller_approved
    FROM public.profiles
    WHERE id = auth.uid();

    IF v_caller_role = 'admin' AND v_caller_approved = true THEN
      v_is_privileged := true;
    END IF;
  END IF;

  IF NOT v_is_privileged THEN
    RAISE EXCEPTION 'Access Denied: Only approved administrators can modify property verification status.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 3. Attach trigger (idempotent)
DROP TRIGGER IF EXISTS trg_prevent_property_verification_tampering ON public.properties;
CREATE TRIGGER trg_prevent_property_verification_tampering
  BEFORE INSERT OR UPDATE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.prevent_property_verification_tampering();
