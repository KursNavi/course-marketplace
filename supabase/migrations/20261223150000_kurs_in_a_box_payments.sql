-- =====================================================================
-- Kurs-in-a-Box: Reservierung, 48h-Bezahllink, Zahlung, Absage (Sprint 3A)
-- =====================================================================
-- «Erst reservieren, dann zahlen»: Teilnehmende reservieren kostenlos.
-- Sobald die Mindestzahl erreicht ist (und frühestens 30 Tage vor Kursstart),
-- erhält jede Reservation einen 48h gültigen Bezahllink. Erst beim Klick
-- erstellt der Server eine frische Stripe-Checkout-Session (TWINT/Karte),
-- weil eine Checkout-Session höchstens 24h gültig sein darf.
--
-- Neu:
--   1. box_bookings: payment_token_hash (nur der SHA-256-Hash des Links,
--      nie der Link selbst), payment_link_sent_at, stripe_refund_id,
--      refunded_at, cancelled_at.
--   2. Kursleitende sehen die Buchungen ihrer Kurse weiterhin, aber OHNE
--      Token-Hash, Stripe-IDs und Bestätigungs-Hash (Spaltenrechte).
--   3. public.box_reserve_booking(): legt eine Reservation atomar an
--      (Kurszeile gesperrt → keine Überbuchung bei gleichzeitigen Klicks;
--      dieselbe E-Mail pro Kurs nur einmal; volle Kurse → Warteliste).
--      Nur für den Server (service_role).
--
-- Rein ergänzend. Bestehende Tabellen ausserhalb von Kurs-in-a-Box und der
-- Verzeichnis-Stripe-Webhook bleiben UNVERÄNDERT. Keine Daten werden geändert.
-- Rückweg: supabase/rollback/20261223150000_kurs_in_a_box_payments_down.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Neue Spalten
-- ---------------------------------------------------------------------

ALTER TABLE public.box_bookings
  ADD COLUMN IF NOT EXISTS payment_token_hash text UNIQUE
    CHECK (payment_token_hash IS NULL OR payment_token_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS payment_link_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS stripe_refund_id text UNIQUE,
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

COMMENT ON COLUMN public.box_bookings.payment_token_hash IS
  'SHA-256 (hex) des 48h-Bezahllinks /api/box/pay?token=…. Der Link selbst wird nie gespeichert.';
COMMENT ON COLUMN public.box_bookings.payment_link_expires_at IS
  'Bis wann der Bezahllink gilt (48h nach Versand, höchstens bis Kursbeginn).';

CREATE INDEX IF NOT EXISTS box_bookings_course_status_idx
  ON public.box_bookings (course_id, status);

-- ---------------------------------------------------------------------
-- 2. Spaltenrechte: Kursleitende lesen keine Token/Stripe-Interna
-- ---------------------------------------------------------------------
-- Die bestehende Policy «Kursleitung sieht Buchungen eigener Kurse» bleibt;
-- hier wird nur eingeschränkt, WELCHE Spalten lesbar sind.

REVOKE SELECT ON public.box_bookings FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, course_id, buyer_name, buyer_email, buyer_phone, company_name, status,
  source_ref, applied_total_chf, tutor_payout_chf, platform_fee_chf, buyer_fee_chf,
  payment_link_expires_at, payment_link_sent_at, paid_at, payout_released_at,
  refunded_at, cancelled_at, created_at
) ON public.box_bookings TO authenticated;

-- ---------------------------------------------------------------------
-- 3. Reservation atomar anlegen (nur Server)
-- ---------------------------------------------------------------------
-- Preise rechnet der Server (api/_lib/box-booking.js) aus der Kurszeile und
-- dem serverseitig geprüften Empfehlungscode; der Browser liefert keine
-- Preise. Die Funktion sperrt die Kurszeile, damit zwei gleichzeitige
-- Reservationen nicht beide den letzten Platz bekommen.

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

  v_status := CASE WHEN v_active >= v_course.max_participants THEN 'waitlist' ELSE 'reserved' END;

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

COMMENT ON FUNCTION public.box_reserve_booking(uuid, text, text, text, text, text, numeric, numeric, numeric, numeric) IS
  'Kurs-in-a-Box: Reservation atomar anlegen (reserved oder waitlist). Nur Server (service_role).';
