-- =====================================================================
-- Kurs-in-a-Box: Foto der Kursleitung (rein ergänzend)
-- =====================================================================
-- Die öffentliche Kursseite /k/<slug> zeigt im Vertrauens-Bereich ein Foto
-- der Kursleitung. Dafür:
--   1. neue, optionale Spalte tutor_profiles.photo_url (nur https)
--   2. die öffentliche Ansicht public_box_tutors gibt photo_url zusätzlich aus
--
-- Hochgeladen wird über api/box-course.js (Service-Rolle) in den bestehenden
-- öffentlichen Speicher «course-images» unter box-tutors/<user-id>/.
--
-- Bestehende Tabellen ausserhalb von Kurs-in-a-Box bleiben UNVERÄNDERT.
-- Rückweg: supabase/rollback/20261223120000_kurs_in_a_box_tutor_photo_down.sql
-- =====================================================================

ALTER TABLE public.tutor_profiles
  ADD COLUMN IF NOT EXISTS photo_url text
  CHECK (photo_url IS NULL OR (char_length(photo_url) <= 1000 AND photo_url ~* '^https://'));

COMMENT ON COLUMN public.tutor_profiles.photo_url IS
  'Kurs-in-a-Box: öffentliches Foto der Kursleitung (https). Erscheint auf /k/<slug>.';

-- Gleiche Ansicht wie bisher, photo_url am Ende ergänzt (CREATE OR REPLACE
-- erlaubt nur neue Spalten am Schluss). Weiterhin ohne Adresse, Lebenslauf,
-- Stripe.
CREATE OR REPLACE VIEW public.public_box_tutors AS
SELECT
  tp.id,
  tp.display_name,
  tp.headline,
  tp.bio,
  tp.linkedin_url,
  tp.city,
  tp.verification_status,
  tp.photo_url
FROM public.tutor_profiles tp
WHERE EXISTS (
  SELECT 1 FROM public.box_courses c
  WHERE c.tutor_id = tp.id AND c.status IN ('gathering', 'confirmed', 'completed')
);

REVOKE ALL ON public.public_box_tutors FROM PUBLIC;
GRANT SELECT ON public.public_box_tutors TO anon, authenticated;
