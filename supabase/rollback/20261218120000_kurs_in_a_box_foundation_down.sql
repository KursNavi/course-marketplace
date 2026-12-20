-- RÜCKWEG für 20261218120000_kurs_in_a_box_foundation.sql
--
-- Entfernt ausschliesslich die Kurs-in-a-Box-Objekte. Bestehende Tabellen
-- (courses, profiles, leads, bookings, …) werden nicht berührt.
-- Liegt bewusst AUSSERHALB von supabase/migrations/, damit kein Werkzeug
-- diese Datei als Migration anwendet.
--
-- ACHTUNG: Löscht alle Kurs-in-a-Box-Daten (Profile, Kurse, Buchungen,
-- Bewertungen). Dateien im Speicher «tutor-cvs» werden NICHT gelöscht;
-- den Speicher bei Bedarf im Supabase-Dashboard leeren und entfernen.

BEGIN;

DROP POLICY IF EXISTS "Kursleitung laedt eigenen Lebenslauf hoch" ON storage.objects;
DROP POLICY IF EXISTS "Kursleitung liest eigenen Lebenslauf" ON storage.objects;
DROP POLICY IF EXISTS "Kursleitung loescht eigenen Lebenslauf" ON storage.objects;

DROP VIEW IF EXISTS public.public_box_tutors;
DROP FUNCTION IF EXISTS public.get_box_course_meeting_link(uuid);

DROP TABLE IF EXISTS public.box_reviews;
DROP TABLE IF EXISTS public.box_bookings;
DROP TABLE IF EXISTS public.box_courses;
DROP TABLE IF EXISTS public.tutor_profiles;

DROP FUNCTION IF EXISTS private.check_box_review_consistency();
DROP FUNCTION IF EXISTS private.protect_box_course_columns();
DROP FUNCTION IF EXISTS private.my_tutor_id();
DROP FUNCTION IF EXISTS private.protect_tutor_profile_columns();
DROP FUNCTION IF EXISTS private.box_touch_updated_at();

COMMIT;
