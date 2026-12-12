-- Öffentliche Anbieter-Ansicht: keine externen Kontaktwege für Basic.
--
-- public_teacher_profiles (20261104120000) lieferte website_url, phone und —
-- bei show_email_publicly — email für JEDEN Anbieter an anonyme Leser aus.
-- api/provider.js und die Seiten blenden diese Felder für Basic zwar aus,
-- über die öffentliche API (anon key) waren sie aber weiterhin abrufbar.
--
-- Neu: website_url, phone, email und show_email_publicly kommen nur für
-- bezahlte Pakete (pro, premium, enterprise). Basic bzw. ein fehlendes Paket
-- bekommt NULL bzw. false. Social-Links, contact_email und
-- public_contact_email sind in der Ansicht weiterhin gar nicht enthalten.
--
-- Spaltenliste und -reihenfolge bleiben wie bisher, damit bestehende
-- Abfragen (select('*'), Prerender, KI-Suche) unverändert funktionieren.
-- DROP ohne CASCADE: Hängt unerwartet ein anderes Objekt an der Ansicht,
-- bricht die Migration laut ab statt es still mitzulöschen.

DROP VIEW IF EXISTS public.public_teacher_profiles;

CREATE VIEW public.public_teacher_profiles AS
SELECT
  p.id,
  p.full_name,
  p.slug,
  p.logo_url,
  p.city,
  p.canton,
  p.additional_locations,
  p.is_professional,
  p.verification_status,
  CASE WHEN paid.is_paid THEN p.website_url ELSE NULL END AS website_url,
  CASE WHEN paid.is_paid THEN p.phone ELSE NULL END AS phone,
  p.bio_text,
  p.certificates,
  p.package_tier,
  p.profile_published_at,
  (paid.is_paid AND COALESCE(p.show_email_publicly, false)) AS show_email_publicly,
  CASE WHEN paid.is_paid AND p.show_email_publicly THEN p.email ELSE NULL END AS email
FROM public.profiles p
CROSS JOIN LATERAL (
  SELECT lower(COALESCE(p.package_tier::text, 'basic')) IN ('pro', 'premium', 'enterprise') AS is_paid
) AS paid
WHERE p.role = 'teacher';

REVOKE ALL ON public.public_teacher_profiles FROM PUBLIC;
GRANT SELECT ON public.public_teacher_profiles TO anon, authenticated;

COMMENT ON VIEW public.public_teacher_profiles IS
  'Öffentliche Anbieterdaten. website_url, phone, email nur für bezahlte Pakete (pro/premium/enterprise); keine Social-Links, keine contact_email/public_contact_email.';
