-- =====================================================================
-- Kurs-in-a-Box: Fundament (rein ergänzend)
-- =====================================================================
-- Neue, vollständig isolierte Tabellen für unabhängige Kursleitende, die in
-- wenigen Minuten einen direkt buchbaren Live-Kurs anlegen:
--
--   tutor_profiles  Kurzprofil der Kursleitenden (1 Zeile pro Login)
--   box_courses     Kurse («Sammelt Teilnehmende» → bestätigt → durchgeführt)
--   box_bookings    Reservationen und Zahlungen der Teilnehmenden
--   box_reviews     Bewertungen nach einer bezahlten Teilnahme
--
-- WICHTIG: Bestehende Tabellen (courses, profiles, leads, bookings, …),
-- bestehende Policies, Trigger und der Stripe-Webhook bleiben UNVERÄNDERT.
-- Diese Migration legt ausschliesslich neue Objekte an.
--
-- Zugriffsregeln (Row-Level-Security), kurz:
--   - Kursleitende sehen und bearbeiten nur ihr eigenes Profil und ihre
--     eigenen Kurse. Gebühren, Referenzcode, Stripe-Felder, Prüfstatus und
--     Auszahlungsart können sie NICHT selbst setzen (Schutz-Trigger, wie in
--     20261208120000_protect_privileged_columns.sql).
--   - Öffentlich lesbar sind nur veröffentlichte Kurse (gathering,
--     confirmed, completed) — und auch dann OHNE meeting_link_hidden. Den
--     Link lesen nur die Kursleitenden selbst (RPC) und der Server.
--   - Buchungen und Bewertungen schreibt ausschliesslich der Server
--     (Service-Rolle). Kursleitende sehen die Buchungen ihrer eigenen Kurse.
--   - Admins (private.is_admin()) dürfen alles.
--
-- Rückweg: supabase/rollback/20261218120000_kurs_in_a_box_foundation_down.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- Hilfsfunktionen
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.box_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.box_touch_updated_at() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. tutor_profiles
-- ---------------------------------------------------------------------

CREATE TABLE public.tutor_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users (id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 2 AND 120),
  headline text CHECK (headline IS NULL OR char_length(headline) <= 160),
  bio text CHECK (bio IS NULL OR char_length(bio) <= 2000),
  linkedin_url text CHECK (
    linkedin_url IS NULL
    OR (char_length(linkedin_url) <= 300 AND linkedin_url ~* '^https://([a-z0-9-]+\.)?linkedin\.com/')
  ),
  cv_file_path text CHECK (cv_file_path IS NULL OR char_length(cv_file_path) <= 300),
  address_line text CHECK (address_line IS NULL OR char_length(address_line) <= 200),
  postal_code text CHECK (postal_code IS NULL OR postal_code ~ '^[0-9]{4}$'),
  city text CHECK (city IS NULL OR char_length(city) <= 100),
  stripe_connect_account_id text UNIQUE,
  stripe_onboarding_complete boolean NOT NULL DEFAULT false,
  verification_status text NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'rejected')),
  legal_self_responsibility_accepted_at timestamptz,
  payout_mode text NOT NULL DEFAULT 'stripe_direct'
    CHECK (payout_mode IN ('stripe_direct', 'payroll_partner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.tutor_profiles IS
  'Kurs-in-a-Box: Kurzprofil unabhängiger Kursleitender. Unabhängig von public.profiles.';

-- Schutz: Kursleitende dürfen Stripe-, Prüf- und Auszahlungsfelder nicht
-- selbst setzen; der Zeitpunkt der Eigenverantwortungs-Bestätigung kommt
-- immer von der Datenbank-Uhr.
CREATE OR REPLACE FUNCTION private.protect_tutor_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.is_end_user_request() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.user_id := auth.uid();
    NEW.stripe_connect_account_id := NULL;
    NEW.stripe_onboarding_complete := false;
    NEW.verification_status := 'pending';
    NEW.payout_mode := 'stripe_direct';
    NEW.created_at := now();
    IF NEW.legal_self_responsibility_accepted_at IS NOT NULL THEN
      NEW.legal_self_responsibility_accepted_at := now();
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  NEW.id := OLD.id;
  NEW.user_id := OLD.user_id;
  NEW.stripe_connect_account_id := OLD.stripe_connect_account_id;
  NEW.stripe_onboarding_complete := OLD.stripe_onboarding_complete;
  NEW.verification_status := OLD.verification_status;
  NEW.payout_mode := OLD.payout_mode;
  NEW.created_at := OLD.created_at;
  IF OLD.legal_self_responsibility_accepted_at IS NOT NULL THEN
    NEW.legal_self_responsibility_accepted_at := OLD.legal_self_responsibility_accepted_at;
  ELSIF NEW.legal_self_responsibility_accepted_at IS NOT NULL THEN
    NEW.legal_self_responsibility_accepted_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_tutor_profile_columns() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER aa_protect_tutor_profile_columns
  BEFORE INSERT OR UPDATE ON public.tutor_profiles
  FOR EACH ROW EXECUTE FUNCTION private.protect_tutor_profile_columns();

CREATE TRIGGER tutor_profiles_touch_updated_at
  BEFORE UPDATE ON public.tutor_profiles
  FOR EACH ROW EXECUTE FUNCTION private.box_touch_updated_at();

ALTER TABLE public.tutor_profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tutor_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.tutor_profiles TO authenticated;

CREATE POLICY "tutor_profiles: eigenes Profil lesen"
  ON public.tutor_profiles FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT private.is_admin()));

CREATE POLICY "tutor_profiles: eigenes Profil anlegen"
  ON public.tutor_profiles FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) OR (SELECT private.is_admin()));

CREATE POLICY "tutor_profiles: eigenes Profil ändern"
  ON public.tutor_profiles FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT private.is_admin()))
  WITH CHECK (user_id = (SELECT auth.uid()) OR (SELECT private.is_admin()));

-- Kein DELETE für Nutzer: Profil verschwindet mit dem Login (ON DELETE CASCADE).

-- Eigene Kursleiter-ID (für Policies, ohne RLS-Rekursion).
CREATE OR REPLACE FUNCTION private.my_tutor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT tp.id FROM public.tutor_profiles tp WHERE tp.user_id = auth.uid();
$$;

REVOKE ALL ON FUNCTION private.my_tutor_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.my_tutor_id() TO authenticated;

-- ---------------------------------------------------------------------
-- 2. box_courses
-- ---------------------------------------------------------------------

CREATE TABLE public.box_courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tutor_id uuid NOT NULL REFERENCES public.tutor_profiles (id) ON DELETE RESTRICT,
  slug text NOT NULL UNIQUE CHECK (char_length(slug) <= 120 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 3 AND 120),
  subtitle text CHECK (subtitle IS NULL OR char_length(subtitle) <= 200),
  description text CHECK (description IS NULL OR char_length(description) <= 5000),
  agenda_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(agenda_json) = 'array'),
  learning_outcomes text[] NOT NULL DEFAULT '{}'::text[],
  topic_area text NOT NULL DEFAULT 'sonstiges' CHECK (topic_area IN (
    'ki_praxis', 'excel_office', 'digital_marketing', 'fotografie', 'sprachen',
    'kreativ_handwerk', 'gesundheit_bewegung', 'finanzen_recht', 'sonstiges'
  )),
  location_mode text NOT NULL DEFAULT 'online' CHECK (location_mode IN ('online', 'own_space', 'need_room')),
  meeting_link_hidden text CHECK (
    meeting_link_hidden IS NULL
    OR (char_length(meeting_link_hidden) <= 500 AND meeting_link_hidden ~* '^https://')
  ),
  location_text text CHECK (location_text IS NULL OR char_length(location_text) <= 300),
  canton text CHECK (canton IS NULL OR canton ~ '^[A-Z]{2}$'),
  start_at timestamptz,
  duration_minutes integer CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 30 AND 1440),
  confirm_deadline timestamptz,
  min_participants integer NOT NULL DEFAULT 4 CHECK (min_participants >= 1),
  max_participants integer NOT NULL DEFAULT 10,
  tutor_price_chf numeric(10, 2) CHECK (tutor_price_chf IS NULL OR tutor_price_chf BETWEEN 0 AND 10000),
  buyer_service_fee_pct numeric(5, 2) NOT NULL DEFAULT 7.0 CHECK (buyer_service_fee_pct BETWEEN 0 AND 100),
  -- Endpreis für Marktplatz-Buchungen (Preisbekanntgabeverordnung):
  -- Kurspreis + Servicegebühr, auf ganze Franken gerundet. Bei 7 %:
  -- ROUND(tutor_price_chf * 1.07). Wird von der Datenbank berechnet.
  display_price_chf numeric(10, 2) GENERATED ALWAYS AS (
    round(tutor_price_chf * (1 + buyer_service_fee_pct / 100))
  ) STORED,
  tutor_fee_pct numeric(5, 2) NOT NULL DEFAULT 8.0 CHECK (tutor_fee_pct BETWEEN 0 AND 100),
  byos_fee_pct numeric(5, 2) NOT NULL DEFAULT 4.0 CHECK (byos_fee_pct BETWEEN 0 AND 100),
  byos_ref_code text NOT NULL UNIQUE
    DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  image_url text CHECK (image_url IS NULL OR (char_length(image_url) <= 1000 AND image_url ~* '^https://')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'gathering', 'confirmed', 'cancelled', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT box_courses_participant_range
    CHECK (max_participants >= min_participants AND max_participants <= 500),
  -- Bestätigungsfrist spätestens 7 Tage vor Kursbeginn.
  CONSTRAINT box_courses_confirm_deadline_before_start
    CHECK (confirm_deadline IS NULL OR start_at IS NULL OR confirm_deadline <= start_at - interval '7 days'),
  -- Veröffentlichte Kurse brauchen Datum, Dauer, Frist und Preis.
  CONSTRAINT box_courses_published_complete
    CHECK (
      status IN ('draft', 'cancelled')
      OR (start_at IS NOT NULL AND duration_minutes IS NOT NULL
          AND confirm_deadline IS NOT NULL AND tutor_price_chf IS NOT NULL)
    )
);

CREATE INDEX box_courses_tutor_id_idx ON public.box_courses (tutor_id);
CREATE INDEX box_courses_public_start_idx ON public.box_courses (start_at)
  WHERE status IN ('gathering', 'confirmed');

COMMENT ON TABLE public.box_courses IS
  'Kurs-in-a-Box: direkt buchbare Live-Kurse unabhängiger Kursleitender. Unabhängig von public.courses.';
COMMENT ON COLUMN public.box_courses.meeting_link_hidden IS
  'Nur für Kursleitende (RPC get_box_course_meeting_link) und Server; nie öffentlich lesbar.';

-- Schutz für Kurse: Gebühren, Referenzcode und Eigentümer sind fix;
-- Statuswechsel durch Kursleitende nur draft → gathering/cancelled und
-- gathering → cancelled. Bestätigen/Abschliessen macht der Server.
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

-- box_bookings wird in der Funktion erst zur Laufzeit gebraucht; die
-- Tabelle wird weiter unten angelegt, der Trigger danach.

CREATE TRIGGER box_courses_touch_updated_at
  BEFORE UPDATE ON public.box_courses
  FOR EACH ROW EXECUTE FUNCTION private.box_touch_updated_at();

ALTER TABLE public.box_courses ENABLE ROW LEVEL SECURITY;

-- Spaltenrechte: meeting_link_hidden ist für anon/authenticated NICHT lesbar.
REVOKE ALL ON public.box_courses FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, tutor_id, slug, title, subtitle, description, agenda_json, learning_outcomes,
  topic_area, location_mode, location_text, canton, start_at, duration_minutes,
  confirm_deadline, min_participants, max_participants, tutor_price_chf,
  buyer_service_fee_pct, display_price_chf, tutor_fee_pct, byos_fee_pct,
  byos_ref_code, image_url, status, created_at, updated_at
) ON public.box_courses TO anon, authenticated;
GRANT INSERT (
  tutor_id, slug, title, subtitle, description, agenda_json, learning_outcomes,
  topic_area, location_mode, meeting_link_hidden, location_text, canton, start_at,
  duration_minutes, confirm_deadline, min_participants, max_participants,
  tutor_price_chf, image_url, status
) ON public.box_courses TO authenticated;
GRANT UPDATE (
  slug, title, subtitle, description, agenda_json, learning_outcomes,
  topic_area, location_mode, meeting_link_hidden, location_text, canton, start_at,
  duration_minutes, confirm_deadline, min_participants, max_participants,
  tutor_price_chf, image_url, status
) ON public.box_courses TO authenticated;
GRANT DELETE ON public.box_courses TO authenticated;

-- Hinweis: byos_ref_code ist öffentlich lesbar. Er ist kein Geheimnis,
-- sondern der Referenzcode im persönlichen Link der Kursleitenden.

CREATE POLICY "box_courses: veröffentlichte Kurse sind öffentlich"
  ON public.box_courses FOR SELECT TO anon, authenticated
  USING (status IN ('gathering', 'confirmed', 'completed'));

CREATE POLICY "box_courses: eigene Kurse lesen"
  ON public.box_courses FOR SELECT TO authenticated
  USING (tutor_id = (SELECT private.my_tutor_id()) OR (SELECT private.is_admin()));

CREATE POLICY "box_courses: eigene Kurse anlegen"
  ON public.box_courses FOR INSERT TO authenticated
  WITH CHECK (tutor_id = (SELECT private.my_tutor_id()) OR (SELECT private.is_admin()));

CREATE POLICY "box_courses: eigene Kurse ändern"
  ON public.box_courses FOR UPDATE TO authenticated
  USING (tutor_id = (SELECT private.my_tutor_id()) OR (SELECT private.is_admin()))
  WITH CHECK (tutor_id = (SELECT private.my_tutor_id()) OR (SELECT private.is_admin()));

CREATE POLICY "box_courses: eigene Entwürfe löschen"
  ON public.box_courses FOR DELETE TO authenticated
  USING (
    (status = 'draft' AND tutor_id = (SELECT private.my_tutor_id()))
    OR (SELECT private.is_admin())
  );

-- Meeting-Link für die eigene Kursleitung (und Admins) lesen.
CREATE OR REPLACE FUNCTION public.get_box_course_meeting_link(p_course_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.meeting_link_hidden
  FROM public.box_courses c
  WHERE c.id = p_course_id
    AND (c.tutor_id = private.my_tutor_id() OR private.is_admin());
$$;

REVOKE ALL ON FUNCTION public.get_box_course_meeting_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_box_course_meeting_link(uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 3. box_bookings (nur Server schreibt)
-- ---------------------------------------------------------------------

CREATE TABLE public.box_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES public.box_courses (id) ON DELETE RESTRICT,
  buyer_name text NOT NULL CHECK (char_length(btrim(buyer_name)) BETWEEN 2 AND 120),
  buyer_email text NOT NULL CHECK (char_length(buyer_email) <= 254 AND buyer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  buyer_phone text CHECK (buyer_phone IS NULL OR char_length(buyer_phone) <= 40),
  company_name text CHECK (company_name IS NULL OR char_length(company_name) <= 160),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN (
    'reserved', 'payment_sent', 'paid', 'expired', 'cancelled', 'refunded', 'waitlist'
  )),
  source_ref text NOT NULL DEFAULT 'marketplace' CHECK (source_ref IN ('marketplace', 'byos')),
  applied_total_chf numeric(10, 2) CHECK (applied_total_chf IS NULL OR applied_total_chf >= 0),
  tutor_payout_chf numeric(10, 2) CHECK (tutor_payout_chf IS NULL OR tutor_payout_chf >= 0),
  platform_fee_chf numeric(10, 2) CHECK (platform_fee_chf IS NULL OR platform_fee_chf >= 0),
  buyer_fee_chf numeric(10, 2) CHECK (buyer_fee_chf IS NULL OR buyer_fee_chf >= 0),
  stripe_checkout_session_id text UNIQUE,
  stripe_payment_intent_id text UNIQUE,
  stripe_transfer_id text UNIQUE,
  payment_link_expires_at timestamptz,
  paid_at timestamptz,
  payout_released_at timestamptz,
  certificate_hash text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX box_bookings_course_id_idx ON public.box_bookings (course_id);
-- Eine aktive Reservation pro E-Mail und Kurs.
CREATE UNIQUE INDEX box_bookings_one_active_per_email
  ON public.box_bookings (course_id, lower(buyer_email))
  WHERE status IN ('reserved', 'payment_sent', 'paid', 'waitlist');

COMMENT ON TABLE public.box_bookings IS
  'Kurs-in-a-Box: Reservationen/Zahlungen. Schreibzugriff nur über den Server (Service-Rolle).';

ALTER TABLE public.box_bookings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.box_bookings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.box_bookings TO authenticated;

CREATE POLICY "box_bookings: Kursleitung sieht Buchungen eigener Kurse"
  ON public.box_bookings FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.box_courses c
      WHERE c.id = box_bookings.course_id
        AND c.tutor_id = (SELECT private.my_tutor_id())
    )
    OR (SELECT private.is_admin())
  );

-- Jetzt, da box_bookings existiert: Schutz-Trigger für Kurse aktivieren.
CREATE TRIGGER aa_protect_box_course_columns
  BEFORE INSERT OR UPDATE ON public.box_courses
  FOR EACH ROW EXECUTE FUNCTION private.protect_box_course_columns();

-- ---------------------------------------------------------------------
-- 4. box_reviews (nur Server schreibt, öffentlich lesbar)
-- ---------------------------------------------------------------------

CREATE TABLE public.box_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES public.box_bookings (id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.box_courses (id) ON DELETE CASCADE,
  tutor_id uuid NOT NULL REFERENCES public.tutor_profiles (id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text CHECK (comment IS NULL OR char_length(comment) <= 2000),
  reviewer_first_name text CHECK (reviewer_first_name IS NULL OR char_length(reviewer_first_name) <= 60),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX box_reviews_course_id_idx ON public.box_reviews (course_id);
CREATE INDEX box_reviews_tutor_id_idx ON public.box_reviews (tutor_id);

-- Bewertung nur zu einer bezahlten Buchung, Kurs und Kursleitung müssen passen.
CREATE OR REPLACE FUNCTION private.check_box_review_consistency()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.box_bookings b
    JOIN public.box_courses c ON c.id = b.course_id
    WHERE b.id = NEW.booking_id
      AND b.status = 'paid'
      AND c.id = NEW.course_id
      AND c.tutor_id = NEW.tutor_id
  ) THEN
    RAISE EXCEPTION 'Bewertung passt nicht zu einer bezahlten Buchung dieses Kurses.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.check_box_review_consistency() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER aa_check_box_review_consistency
  BEFORE INSERT OR UPDATE ON public.box_reviews
  FOR EACH ROW EXECUTE FUNCTION private.check_box_review_consistency();

ALTER TABLE public.box_reviews ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.box_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.box_reviews TO anon, authenticated;

CREATE POLICY "box_reviews: öffentlich lesbar"
  ON public.box_reviews FOR SELECT TO anon, authenticated
  USING (true);

-- Löschen/Ändern (z. B. Moderation) nur Admins.
GRANT UPDATE, DELETE ON public.box_reviews TO authenticated;
CREATE POLICY "box_reviews: Admin moderiert (ändern)"
  ON public.box_reviews FOR UPDATE TO authenticated
  USING ((SELECT private.is_admin())) WITH CHECK ((SELECT private.is_admin()));
CREATE POLICY "box_reviews: Admin moderiert (löschen)"
  ON public.box_reviews FOR DELETE TO authenticated
  USING ((SELECT private.is_admin()));

-- ---------------------------------------------------------------------
-- 5. Öffentliche Kursleiter-Ansicht (ohne Adresse, CV, Stripe)
-- ---------------------------------------------------------------------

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

COMMENT ON VIEW public.public_box_tutors IS
  'Kurs-in-a-Box: öffentliche Kursleiterdaten, nur für Kursleitende mit veröffentlichtem Kurs. Ohne Adresse, Lebenslauf, Stripe.';

-- ---------------------------------------------------------------------
-- 6. Datei-Speicher für Lebensläufe (privat)
-- ---------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('tutor-cvs', 'tutor-cvs', false, 5242880, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Kursleitung laedt eigenen Lebenslauf hoch" ON storage.objects;
CREATE POLICY "Kursleitung laedt eigenen Lebenslauf hoch"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'tutor-cvs' AND name LIKE (SELECT auth.uid())::text || '/%');

DROP POLICY IF EXISTS "Kursleitung liest eigenen Lebenslauf" ON storage.objects;
CREATE POLICY "Kursleitung liest eigenen Lebenslauf"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'tutor-cvs'
    AND (name LIKE (SELECT auth.uid())::text || '/%' OR (SELECT private.is_admin()))
  );

DROP POLICY IF EXISTS "Kursleitung loescht eigenen Lebenslauf" ON storage.objects;
CREATE POLICY "Kursleitung loescht eigenen Lebenslauf"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'tutor-cvs' AND name LIKE (SELECT auth.uid())::text || '/%');
