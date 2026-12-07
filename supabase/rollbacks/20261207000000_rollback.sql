-- =============================================================================
-- Rollback: 20261207000000_rollback.sql
-- Reverts: 20261207000000_add_property_verified_flag.sql
-- =============================================================================

DROP TRIGGER IF EXISTS trg_prevent_property_verification_tampering ON public.properties;
DROP FUNCTION IF EXISTS public.prevent_property_verification_tampering();

ALTER TABLE public.properties
  DROP COLUMN IF EXISTS verified_by,
  DROP COLUMN IF EXISTS verified_at,
  DROP COLUMN IF EXISTS is_verified;
