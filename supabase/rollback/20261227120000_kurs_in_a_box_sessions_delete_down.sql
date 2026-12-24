-- RÜCKWEG für 20261227120000_kurs_in_a_box_sessions_delete.sql
--
-- ACHTUNG: Entfernt Anzahl Termine und Rhythmus samt Inhalt. Kursreihen
-- erscheinen danach als einmalige Termine. Nur verwenden, wenn gleichzeitig
-- der Code-Stand davor zurückkommt. Liegt bewusst AUSSERHALB von
-- supabase/migrations/.

BEGIN;

DROP FUNCTION IF EXISTS public.delete_my_box_course(uuid);

-- Schutz-Trigger wieder ohne session_count (Stand 20261224120000), sonst
-- schlägt er nach dem Entfernen der Spalte bei jeder Änderung fehl.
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

ALTER TABLE public.box_courses
  DROP COLUMN IF EXISTS schedule_note,
  DROP COLUMN IF EXISTS session_count;

COMMIT;
