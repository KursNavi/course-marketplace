-- =====================================================================
-- Kurs-in-a-Box: Automatik-Kreislauf (Sprint 3B)
-- =====================================================================
-- Täglicher Job /api/box/cron-lifecycle:
--   - Mindestzahl erreicht (≤ 30 Tage vor Start) → bestätigen, Bezahllinks
--   - Stichtag verpasst → Kurs absagen
--   - abgelaufene Bezahllinks → «expired», Warteliste rückt nach
--   - Erinnerung 24–48h vor Start (mit Meeting-Link) an bezahlte Personen
--   - Auszahlung 2 Tage nach Start per Stripe-Connect-Transfer, danach
--     «completed» + Nachfass-Mail mit Bewertungslink und Teilnahmebestätigung
--
-- Neu:
--   box_bookings: reminder_sent_at, followup_sent_at, review_token_hash
--                 (nur SHA-256 des Bewertungslinks), disputed_at
--   box_courses:  Auszahlungsstatus (payout_status, payout_note,
--                 payout_total_chf, stripe_transfer_id, payout_released_at,
--                 payout_attempted_at, payout_reminder_sent_at)
--   box_bookings.stripe_transfer_id ist nicht mehr eindeutig: EIN Transfer
--   pro Kurs deckt alle bezahlten Buchungen ab.
--
-- Rein ergänzend. Neue Spalten sind für anon/authenticated NICHT lesbar
-- (keine neuen Spaltenrechte) — nur Server (Service-Rolle).
-- Bestehende Tabellen ausserhalb von Kurs-in-a-Box bleiben UNVERÄNDERT.
-- Rückweg: supabase/rollback/20261224120000_kurs_in_a_box_lifecycle_down.sql
-- =====================================================================

ALTER TABLE public.box_bookings
  ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS followup_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_token_hash text UNIQUE
    CHECK (review_token_hash IS NULL OR review_token_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS disputed_at timestamptz;

COMMENT ON COLUMN public.box_bookings.review_token_hash IS
  'SHA-256 (hex) des Bewertungslinks /k/bewertung/<token>. Der Link selbst wird nie gespeichert.';
COMMENT ON COLUMN public.box_bookings.disputed_at IS
  'Offener Streitfall (z. B. Stripe-Chargeback). Solange gesetzt, wird der Kurs nicht ausbezahlt.';

-- Ein Transfer pro Kurs → dieselbe Transfer-ID auf mehreren Buchungen.
ALTER TABLE public.box_bookings DROP CONSTRAINT IF EXISTS box_bookings_stripe_transfer_id_key;
CREATE INDEX IF NOT EXISTS box_bookings_stripe_transfer_id_idx
  ON public.box_bookings (stripe_transfer_id) WHERE stripe_transfer_id IS NOT NULL;

ALTER TABLE public.box_courses
  ADD COLUMN IF NOT EXISTS payout_status text
    CHECK (payout_status IS NULL OR payout_status IN ('released', 'not_needed', 'blocked_no_connect', 'blocked_dispute', 'failed')),
  ADD COLUMN IF NOT EXISTS payout_note text CHECK (payout_note IS NULL OR char_length(payout_note) <= 500),
  ADD COLUMN IF NOT EXISTS payout_total_chf numeric(10, 2) CHECK (payout_total_chf IS NULL OR payout_total_chf >= 0),
  ADD COLUMN IF NOT EXISTS stripe_transfer_id text UNIQUE,
  ADD COLUMN IF NOT EXISTS payout_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_attempted_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_reminder_sent_at timestamptz;

COMMENT ON COLUMN public.box_courses.payout_status IS
  'Kurs-in-a-Box: Stand der Auszahlung 2 Tage nach Kursstart. Nur Server.';

CREATE INDEX IF NOT EXISTS box_courses_status_start_idx
  ON public.box_courses (status, start_at);

-- ---------------------------------------------------------------------
-- Reservation: Warteliste zuerst (gleiche Signatur, nur Statusregel neu)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.box_reserve_booking(
  p_course_id uuid,
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_phone text,
  p_company_name text,
  p_source_ref text,
  p_applied_total_chf numeric,
  p_tutor_payout_chf numeric,
  p_platform_fee_chf numeric,
  p_buyer_fee_chf numeric
)
RETURNS TABLE (
  out_booking_id uuid,
  out_status text,
  out_active_count integer,
  out_course_status text,
  out_duplicate boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_course public.box_courses%ROWTYPE;
  v_email text := lower(btrim(p_buyer_email));
  v_existing_id uuid;
  v_existing_status text;
  v_active integer;
  v_status text;
  v_id uuid;
BEGIN
  SELECT * INTO v_course FROM public.box_courses c WHERE c.id = p_course_id FOR UPDATE;
  IF NOT FOUND OR v_course.status NOT IN ('gathering', 'confirmed') THEN
    RAISE EXCEPTION 'box_course_not_bookable' USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*)::integer INTO v_active
  FROM public.box_bookings b
  WHERE b.course_id = p_course_id AND b.status IN ('reserved', 'payment_sent', 'paid');

  SELECT b.id, b.status INTO v_existing_id, v_existing_status
  FROM public.box_bookings b
  WHERE b.course_id = p_course_id
    AND lower(b.buyer_email) = v_email
    AND b.status IN ('reserved', 'payment_sent', 'paid', 'waitlist')
  LIMIT 1;

  IF v_existing_id IS NOT NULL THEN
    RETURN QUERY SELECT v_existing_id, v_existing_status, v_active, v_course.status, true;
    RETURN;
  END IF;

  -- Fair: Solange jemand auf der Warteliste steht, stellen sich Neue hinten
  -- an (der tägliche Job vergibt frei gewordene Plätze in Anmelde-Reihenfolge).
  v_status := CASE
    WHEN v_active >= v_course.max_participants THEN 'waitlist'
    WHEN EXISTS (
      SELECT 1 FROM public.box_bookings w WHERE w.course_id = p_course_id AND w.status = 'waitlist'
    ) THEN 'waitlist'
    ELSE 'reserved'
  END;

  INSERT INTO public.box_bookings (
    course_id, buyer_name, buyer_email, buyer_phone, company_name, status, source_ref,
    applied_total_chf, tutor_payout_chf, platform_fee_chf, buyer_fee_chf
  ) VALUES (
    p_course_id, btrim(p_buyer_name), v_email, nullif(btrim(p_buyer_phone), ''),
    nullif(btrim(p_company_name), ''), v_status, p_source_ref,
    p_applied_total_chf, p_tutor_payout_chf, p_platform_fee_chf, p_buyer_fee_chf
  )
  RETURNING id INTO v_id;

  IF v_status = 'reserved' THEN
    v_active := v_active + 1;
  END IF;

  RETURN QUERY SELECT v_id, v_status, v_active, v_course.status, false;
END;
$$;

REVOKE ALL ON FUNCTION public.box_reserve_booking(uuid, text, text, text, text, text, numeric, numeric, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.box_reserve_booking(uuid, text, text, text, text, text, numeric, numeric, numeric, numeric)
  TO service_role;
