-- RÜCKWEG für 20261223120000_kurs_in_a_box_tutor_photo.sql
--
-- Stellt die Ansicht public_box_tutors wie in 20261218120000 wieder her und
-- entfernt die Spalte photo_url. Liegt bewusst AUSSERHALB von
-- supabase/migrations/, damit kein Werkzeug diese Datei als Migration anwendet.
-- Hochgeladene Fotos im Speicher «course-images» (box-tutors/…) bleiben liegen.

BEGIN;

DROP VIEW IF EXISTS public.public_box_tutors;

CREATE VIEW public.public_box_tutors AS
SELECT
  tp.id,
  tp.display_name,
  tp.headline,
  tp.bio,
  tp.linkedin_url,
  tp.city,
  tp.verification_status
FROM public.tutor_profiles tp
WHERE EXISTS (
  SELECT 1 FROM public.box_courses c
  WHERE c.tutor_id = tp.id AND c.status IN ('gathering', 'confirmed', 'completed')
);

REVOKE ALL ON public.public_box_tutors FROM PUBLIC;
GRANT SELECT ON public.public_box_tutors TO anon, authenticated;

ALTER TABLE public.tutor_profiles DROP COLUMN IF EXISTS photo_url;

COMMIT;
