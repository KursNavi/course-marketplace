-- =====================================================================
-- Kurs-in-a-Box: Empfehlungscode (byos_ref_code) nicht mehr öffentlich
-- =====================================================================
-- Bisher war byos_ref_code per Spaltenrecht für anon/authenticated lesbar
-- (20261218120000). Wer die Datenbank-Schnittstelle direkt abfragte, konnte so
-- den Code jedes veröffentlichten Kurses auslesen und sich den Direktpreis
-- ohne 7 % Servicegebühr holen — auf Kosten der Kursleitung (4 % statt 8 %
-- wären korrekt nur für Buchungen über deren eigenen Link).
--
-- Neu:
--   1. Spaltenrecht SELECT (byos_ref_code) für anon und authenticated entzogen.
--      Alle übrigen öffentlichen Spalten bleiben unverändert lesbar.
--   2. public.get_my_box_course_ref_codes(): liefert NUR die Codes der Kurse
--      der angemeldeten Kursleitung (für Werbe-Paket / Tracking-Link).
--   3. Server-Routen (Service-Rolle) lesen weiter direkt; die öffentliche
--      Kursseite prüft ?ref= ausschliesslich serverseitig (api/box-course.js).
--
-- Rein ergänzend/einschränkend; keine Daten werden geändert.
-- Rückweg: supabase/rollback/20261223130000_kurs_in_a_box_ref_code_private_down.sql
-- =====================================================================

REVOKE SELECT (byos_ref_code) ON public.box_courses FROM PUBLIC, anon, authenticated;

COMMENT ON COLUMN public.box_courses.byos_ref_code IS
  'Persönlicher Empfehlungscode der Kursleitung. Nicht öffentlich lesbar: nur über get_my_box_course_ref_codes() (eigene Kurse) und den Server.';

CREATE OR REPLACE FUNCTION public.get_my_box_course_ref_codes()
RETURNS TABLE (course_id uuid, byos_ref_code text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.byos_ref_code
  FROM public.box_courses c
  WHERE auth.uid() IS NOT NULL
    AND c.tutor_id = private.my_tutor_id();
$$;

REVOKE ALL ON FUNCTION public.get_my_box_course_ref_codes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_box_course_ref_codes() TO authenticated;

COMMENT ON FUNCTION public.get_my_box_course_ref_codes() IS
  'Kurs-in-a-Box: Empfehlungscodes NUR der eigenen Kurse der angemeldeten Kursleitung.';
