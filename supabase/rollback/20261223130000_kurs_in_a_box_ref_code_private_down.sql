-- RÜCKWEG für 20261223130000_kurs_in_a_box_ref_code_private.sql
--
-- ACHTUNG: Macht byos_ref_code wieder für alle (auch nicht angemeldete
-- Besucher) über die Datenbank-Schnittstelle lesbar. Nur verwenden, wenn
-- gleichzeitig der Code-Stand vor PR #233 (Ergänzung) zurückkommt.
-- Liegt bewusst AUSSERHALB von supabase/migrations/.

BEGIN;

DROP FUNCTION IF EXISTS public.get_my_box_course_ref_codes();

GRANT SELECT (byos_ref_code) ON public.box_courses TO anon, authenticated;

COMMENT ON COLUMN public.box_courses.byos_ref_code IS NULL;

COMMIT;
