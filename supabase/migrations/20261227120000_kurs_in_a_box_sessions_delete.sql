-- =====================================================================
-- Kurs-in-a-Box: Kursreihen (mehrere Termine) und Löschen buchungsfreier Kurse
-- =====================================================================
-- Aus dem Praxis-Test nach dem Live-Gang:
--   1. box_courses.session_count (1–20, Standard 1 = einmaliger Workshop)
--      und box_courses.schedule_note (z. B. «Jeden Donnerstag, 18:00–20:00
--      Uhr»). duration_minutes bleibt die Dauer EINES Termins.
--   2. Schutz-Trigger: Nach der ersten Reservation bleibt neben Preis, Datum
--      und Dauer auch die Anzahl Termine fix (sonst unverändert gegenüber
--      20261224120000).
--   3. public.delete_my_box_course(): Kursleitende löschen eigene Kurse
--      endgültig, aber NUR Entwürfe, sammelnde Kurse ohne Buchungen und
--      abgesagte Kurse ohne bezahlte Buchungen. Alles in einem Schritt
--      (Kurszeile gesperrt), Prüfung in der Datenbank — nicht im Browser.
--
-- Rein ergänzend. Bestehende Tabellen ausserhalb von Kurs-in-a-Box (courses,
-- bookings, profiles, …) bleiben UNVERÄNDERT. Keine Daten werden geändert:
-- bestehende Kurse erhalten session_count = 1 (wie bisher ein Termin).
-- Rückweg: supabase/rollback/20261227120000_kurs_in_a_box_sessions_delete_down.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Anzahl Termine und Rhythmus
-- ---------------------------------------------------------------------

ALTER TABLE public.box_courses
  ADD COLUMN IF NOT EXISTS session_count integer NOT NULL DEFAULT 1
    CHECK (session_count BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS schedule_note text
    CHECK (schedule_note IS NULL OR char_length(schedule_note) <= 160);

COMMENT ON COLUMN public.box_courses.session_count IS
  'Kurs-in-a-Box: Anzahl Termine (1 = einmaliger Workshop). duration_minutes gilt pro Termin.';
COMMENT ON COLUMN public.box_courses.schedule_note IS
  'Kurs-in-a-Box: Rhythmus / weitere Termine in Worten, z. B. «Jeden Donnerstag, 18:00–20:00 Uhr».';

-- Öffentlich lesbar wie Datum und Dauer; Kursleitende dürfen beides setzen.
GRANT SELECT (session_count, schedule_note) ON public.box_courses TO anon, authenticated;
GRANT INSERT (session_count, schedule_note), UPDATE (session_count, schedule_note)
  ON public.box_courses TO authenticated;

-- ---------------------------------------------------------------------
-- 2. Schutz-Trigger: Anzahl Termine nach der ersten Reservation fix
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.protect_box_course_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_accepted timestamptz;
  v_address_ok boolean;
BEGIN
  -- Für alle (auch Server): Veröffentlichen nur mit bestätigter
  -- Eigenverantwortung und einer Bestätigungsfrist in der Zukunft.
  IF NEW.status = 'gathering'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'gathering') THEN
    SELECT tp.legal_self_responsibility_accepted_at,
           (coalesce(btrim(tp.address_line), '') <> ''
            AND coalesce(tp.postal_code, '') ~ '^[0-9]{4}$'
            AND coalesce(btrim(tp.city), '') <> '')
      INTO v_accepted, v_address_ok
    FROM public.tutor_profiles tp WHERE tp.id = NEW.tutor_id;
    IF v_accepted IS NULL THEN
      RAISE EXCEPTION 'Bitte bestätige zuerst die Eigenverantwortung für Steuern und Sozialversicherungen.'
        USING ERRCODE = 'check_violation';
    END IF;
    -- Sprint 3B: Ohne vollständige Adresse keine vollständige Quittung.
    IF NOT coalesce(v_address_ok, false) THEN
      RAISE EXCEPTION 'Bitte ergänze in deinem Kursleiter-Profil Strasse, PLZ und Ort – sie stehen auf der Quittung der Teilnehmenden.'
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

  -- Sobald jemand reserviert hat, bleiben Preis, Datum, Dauer und
  -- Anzahl Termine fix.
  IF (NEW.tutor_price_chf IS DISTINCT FROM OLD.tutor_price_chf
      OR NEW.start_at IS DISTINCT FROM OLD.start_at
      OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes
      OR NEW.session_count IS DISTINCT FROM OLD.session_count)
     AND EXISTS (
       SELECT 1 FROM public.box_bookings b
       WHERE b.course_id = OLD.id AND b.status IN ('reserved', 'payment_sent', 'paid')
     ) THEN
    RAISE EXCEPTION 'Preis, Termine und Dauer können nach der ersten Reservation nicht mehr geändert werden.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_box_course_columns() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Buchungsfreie Kurse endgültig löschen (nur eigene)
-- ---------------------------------------------------------------------
-- Erlaubt:   Entwurf; «Sammelt Teilnehmende» ohne Reservation/Warteliste;
--            «Abgesagt» ohne bezahlte Buchung.
-- Verboten:  bestätigte/durchgeführte Kurse; jede Buchung, die einen Platz
--            belegt, auf der Warteliste steht, bezahlt, erstattet oder
--            strittig ist (dort bleibt «Kurs absagen» mit Rückerstattung).
-- Stornierte/abgelaufene Reservationen ohne Zahlung werden mitgelöscht
-- (box_bookings.course_id ist ON DELETE RESTRICT).

CREATE OR REPLACE FUNCTION public.delete_my_box_course(p_course_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_course public.box_courses%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'box_delete_not_allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_course FROM public.box_courses c WHERE c.id = p_course_id FOR UPDATE;
  IF NOT FOUND OR v_course.tutor_id IS DISTINCT FROM private.my_tutor_id() THEN
    RAISE EXCEPTION 'box_delete_not_allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_course.status NOT IN ('draft', 'gathering', 'cancelled') THEN
    RAISE EXCEPTION 'box_delete_has_bookings' USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.box_bookings b
    WHERE b.course_id = p_course_id
      AND (
        b.status IN ('reserved', 'payment_sent', 'paid', 'waitlist', 'refunded')
        OR b.paid_at IS NOT NULL
        OR b.refunded_at IS NOT NULL
        OR b.stripe_payment_intent_id IS NOT NULL
        OR b.disputed_at IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'box_delete_has_bookings' USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.box_bookings b WHERE b.course_id = p_course_id;
  DELETE FROM public.box_courses c WHERE c.id = p_course_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_box_course(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_box_course(uuid) TO authenticated;

COMMENT ON FUNCTION public.delete_my_box_course(uuid) IS
  'Kurs-in-a-Box: eigenen Kurs endgültig löschen – nur Entwurf, sammelnd ohne Buchungen oder abgesagt ohne Zahlung.';
