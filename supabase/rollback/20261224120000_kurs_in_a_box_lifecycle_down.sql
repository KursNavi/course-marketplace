-- RÜCKWEG für 20261224120000_kurs_in_a_box_lifecycle.sql
--
-- ACHTUNG: Entfernt Erinnerungs-, Bewertungs- und Auszahlungsstand samt
-- Inhalt. Bewertungslinks funktionieren danach nicht mehr, der Automatik-Job
-- bricht ab. Nur verwenden, wenn gleichzeitig der Code-Stand vor Sprint 3B
-- zurückkommt. Liegt bewusst AUSSERHALB von supabase/migrations/.
-- Der UNIQUE-Schutz auf box_bookings.stripe_transfer_id lässt sich nur
-- wiederherstellen, wenn keine Transfer-ID mehrfach vorkommt.

BEGIN;

DROP INDEX IF EXISTS public.box_courses_status_start_idx;
ALTER TABLE public.box_courses
  DROP COLUMN IF EXISTS payout_status,
  DROP COLUMN IF EXISTS payout_note,
  DROP COLUMN IF EXISTS payout_total_chf,
  DROP COLUMN IF EXISTS stripe_transfer_id,
  DROP COLUMN IF EXISTS payout_released_at,
  DROP COLUMN IF EXISTS payout_attempted_at,
  DROP COLUMN IF EXISTS payout_reminder_sent_at;

DROP INDEX IF EXISTS public.box_bookings_stripe_transfer_id_idx;
ALTER TABLE public.box_bookings
  ADD CONSTRAINT box_bookings_stripe_transfer_id_key UNIQUE (stripe_transfer_id);

ALTER TABLE public.box_bookings
  DROP COLUMN IF EXISTS reminder_sent_at,
  DROP COLUMN IF EXISTS followup_sent_at,
  DROP COLUMN IF EXISTS review_token_hash,
  DROP COLUMN IF EXISTS disputed_at;

-- Reservation wieder ohne Warteliste-zuerst-Regel (Stand 20261223150000)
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

-- Veröffentlichen wieder ohne Adress-Pflicht (Stand 20261218120000)
CREATE OR REPLACE FUNCTION private.protect_box_course_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_accepted timestamptz;
BEGIN
  -- Für alle (auch Server): Veröffentlichen nur mit bestätigter
  -- Eigenverantwortung und einer Bestätigungsfrist in der Zukunft.
  IF NEW.status = 'gathering'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'gathering') THEN
    SELECT tp.legal_self_responsibility_accepted_at INTO v_accepted
    FROM public.tutor_profiles tp WHERE tp.id = NEW.tutor_id;
    IF v_accepted IS NULL THEN
      RAISE EXCEPTION 'Bitte bestätige zuerst die Eigenverantwortung für Steuern und Sozialversicherungen.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.confirm_deadline IS NULL OR NEW.confirm_deadline <= now() THEN
      RAISE EXCEPTION 'Der Kurs muss mindestens 7 Tage in der Zukunft liegen.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NOT private.is_end_user_request() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.tutor_id IS DISTINCT FROM private.my_tutor_id() THEN
      RAISE EXCEPTION 'Kurs gehört nicht zum eigenen Kursleiter-Profil.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status NOT IN ('draft', 'gathering') THEN
      NEW.status := 'draft';
    END IF;
    NEW.buyer_service_fee_pct := 7.0;
    NEW.tutor_fee_pct := 8.0;
    NEW.byos_fee_pct := 4.0;
    NEW.byos_ref_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  -- UPDATE
  NEW.id := OLD.id;
  NEW.tutor_id := OLD.tutor_id;
  NEW.buyer_service_fee_pct := OLD.buyer_service_fee_pct;
  NEW.tutor_fee_pct := OLD.tutor_fee_pct;
  NEW.byos_fee_pct := OLD.byos_fee_pct;
  NEW.byos_ref_code := OLD.byos_ref_code;
  NEW.created_at := OLD.created_at;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status IN ('gathering', 'cancelled'))
    OR (OLD.status = 'gathering' AND NEW.status = 'cancelled')
  ) THEN
    RAISE EXCEPTION 'Dieser Statuswechsel ist nicht erlaubt (% → %).', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- Sobald jemand reserviert hat, bleiben Preis, Datum und Dauer fix.
  IF (NEW.tutor_price_chf IS DISTINCT FROM OLD.tutor_price_chf
      OR NEW.start_at IS DISTINCT FROM OLD.start_at
      OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes)
     AND EXISTS (
       SELECT 1 FROM public.box_bookings b
       WHERE b.course_id = OLD.id AND b.status IN ('reserved', 'payment_sent', 'paid')
     ) THEN
    RAISE EXCEPTION 'Preis und Termin können nach der ersten Reservation nicht mehr geändert werden.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_box_course_columns() FROM PUBLIC, anon, authenticated;

COMMIT;
