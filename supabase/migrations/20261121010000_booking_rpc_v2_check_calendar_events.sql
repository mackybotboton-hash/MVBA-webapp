-- =============================================================================
-- Migration: 20261121010000_booking_rpc_v2_check_calendar_events.sql
-- Must run AFTER 20261121000000 (needs calendar_events.status).
-- Description:
--   Adds an atomic overlap check against active public.calendar_events rows
--   (walk-ins and room blocks) inside public.request_booking_atomic_v2 while
--   the room row is locked FOR UPDATE. Every other line of the live function
--   remains identical.
-- Safe to re-run (idempotent).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.request_booking_atomic_v2(p_tourist_id uuid, p_room_id uuid, p_check_in date, p_check_out date, p_guest_count integer, p_total_price numeric, p_downpayment_amount numeric, p_downpayment_percent integer, p_commission_amount numeric, p_host_payout_amount numeric, p_convenience_fee numeric, p_notes text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_property_id UUID;
  v_booking_id UUID;
  v_is_active BOOLEAN;
BEGIN
  -- 1. Lock the room row for update to serialize concurrent booking attempts
  SELECT property_id, is_active 
  INTO v_property_id, v_is_active
  FROM rooms
  WHERE id = p_room_id
  FOR UPDATE;

  -- Ensure room exists and is active
  IF NOT FOUND OR NOT v_is_active THEN
    RETURN json_build_object('success', false, 'message', 'Room is currently unavailable or inactive.');
  END IF;

  -- 2. Check for overlapping dates (excluding cancelled/declined bookings)
  IF EXISTS (
    SELECT 1 FROM bookings
    WHERE room_id = p_room_id
      AND status IN ('accepted', 'pending', 'completed')
      AND check_in_date < p_check_out
      AND check_out_date > p_check_in
  ) THEN
    -- If there's an overlap, reject the booking immediately
    RETURN json_build_object('success', false, 'message', 'Dates are no longer available. The room was booked by someone else.');
  END IF;

  -- 2b. Check for overlapping active host walk-ins or room blocks
  IF EXISTS (
    SELECT 1 FROM public.calendar_events
    WHERE room_id = p_room_id
      AND status = 'active'
      AND start_date < p_check_out
      AND end_date > p_check_in
  ) THEN
    RETURN json_build_object('success', false, 'message', 'These dates are not available.');
  END IF;

  -- 3. Insert the new booking
  INSERT INTO bookings (
    tourist_id,
    room_id,
    check_in_date,
    check_out_date,
    guest_count,
    total_price,
    downpayment_amount,
    downpayment_percent,
    commission_amount,
    host_payout_amount,
    convenience_fee,
    payment_status,
    payout_status,
    status,
    notes
  )
  VALUES (
    p_tourist_id,
    p_room_id,
    p_check_in,
    p_check_out,
    p_guest_count,
    p_total_price,
    p_downpayment_amount,
    p_downpayment_percent,
    p_commission_amount,
    p_host_payout_amount,
    p_convenience_fee,
    'awaiting_deposit',
    'pending',
    'pending',
    p_notes
  )
  RETURNING id INTO v_booking_id;

  -- Return success with the new booking ID
  RETURN json_build_object('success', true, 'booking_id', v_booking_id);

EXCEPTION
  WHEN OTHERS THEN
    -- Propagate error so the server action can catch it
    RAISE;
END;
$function$;

REVOKE ALL ON FUNCTION public.request_booking_atomic_v2(uuid, uuid, date, date, integer, numeric, numeric, integer, numeric, numeric, numeric, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.request_booking_atomic_v2(uuid, uuid, date, date, integer, numeric, numeric, integer, numeric, numeric, numeric, text)
  TO service_role;
