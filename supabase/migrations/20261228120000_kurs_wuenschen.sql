-- =====================================================================
-- Kurs-in-a-Box: «Kurs wünschen»-Kreislauf (rein ergänzend)
-- =====================================================================
-- Suchende ohne passenden Treffer schlagen ohne Login einen Kurs vor,
-- andere klicken «Möchte ich auch! (+1)». Der Admin erstellt mit KI-Hilfe
-- einen Übergabe-Link (/kurs-erstellen?wunsch=<token>); wer darüber einen
-- Kurs veröffentlicht, erhält für alle Interessierten automatisch eine
-- kostenlose, unverbindliche Vorab-Reservation (CHF 0, keine Abbuchung).
--
-- Neu:
--   1. public.box_course_requests            Kurs-Wünsche
--   2. public.box_course_request_supporters  Interessierte (+1), mit E-Mail
--   3. public.public_box_course_requests     öffentliche Ansicht OHNE
--                                            E-Mails, Namen und Tokens
--   4. box_bookings.cancel_token_hash        1-Klick-Storno ohne Login
--                                            (nur SHA-256, nie der Link)
--   5. public.box_fulfill_course_request()   Übernahme atomar: Wunsch
--                                            «fulfilled» + Vorab-Reservationen
--
-- Zugriffsregeln:
--   - Beide neuen Tabellen: Row-Level-Security an, KEIN Zugriff für anon.
--     Admins (private.is_admin()) dürfen lesen. Geschrieben wird
--     ausschliesslich über den Server (Service-Rolle, api/box/wish.js).
--   - E-Mail-Adressen der Interessierten sind nie öffentlich lesbar und
--     werden Kursleitenden nicht vorab gezeigt; die öffentliche Ansicht
--     liefert nur Thema, Format/Kanton, Budget, Gruppengrösse und Anzahl.
--   - box_bookings.cancel_token_hash ist für Kursleitende NICHT lesbar
--     (bestehende Spaltenrechte aus 20261223150000 bleiben unverändert).
--
-- WICHTIG: Bestehende Tabellen (courses, profiles, leads, bookings, …)
-- bleiben UNVERÄNDERT. Bei box_bookings kommt nur eine neue, leere Spalte
-- dazu. Keine bestehenden Daten werden geändert.
-- Rückweg: supabase/rollback/20261228120000_kurs_wuenschen_down.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Kurs-Wünsche
-- ---------------------------------------------------------------------

CREATE TABLE public.box_course_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_wish text NOT NULL CHECK (char_length(btrim(title_wish)) BETWEEN 3 AND 120),
  details text CHECK (details IS NULL OR char_length(details) <= 600),
  location_mode text NOT NULL DEFAULT 'online' CHECK (location_mode IN ('online', 'in_person')),
  canton text CHECK (canton IS NULL OR canton ~ '^[A-Z]{2}$'),
  budget_band text NOT NULL DEFAULT 'flexible'
    CHECK (budget_band IN ('under_100', '100_250', '250_500', 'flexible')),
  group_size_bucket text NOT NULL DEFAULT '1'
    CHECK (group_size_bucket IN ('1', '2_3', '5_plus')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'handed_over', 'fulfilled', 'rejected')),
  handover_token_hash text UNIQUE
    CHECK (handover_token_hash IS NULL OR handover_token_hash ~ '^[0-9a-f]{64}$'),
  handover_draft_json jsonb
    CHECK (handover_draft_json IS NULL OR jsonb_typeof(handover_draft_json) = 'object'),
  handover_created_at timestamptz,
  fulfilled_course_id uuid REFERENCES public.box_courses (id) ON DELETE SET NULL,
  fulfilled_at timestamptz,
  -- Gesalzener Hash der Absender-IP (nur für das Spam-Limit, nie die IP selbst).
  requester_ip_hash text CHECK (requester_ip_hash IS NULL OR requester_ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX box_course_requests_status_idx ON public.box_course_requests (status, created_at DESC);
CREATE INDEX box_course_requests_ip_idx ON public.box_course_requests (requester_ip_hash, created_at)
  WHERE requester_ip_hash IS NOT NULL;
CREATE INDEX box_course_requests_fulfilled_course_idx ON public.box_course_requests (fulfilled_course_id)
  WHERE fulfilled_course_id IS NOT NULL;

COMMENT ON TABLE public.box_course_requests IS
  'Kurs-in-a-Box: Kurs-Wünsche von Suchenden. Schreibzugriff nur über den Server (Service-Rolle).';
COMMENT ON COLUMN public.box_course_requests.handover_token_hash IS
  'SHA-256 (hex) des Übergabe-Links /kurs-erstellen?wunsch=…. Der Link selbst wird nie gespeichert.';
COMMENT ON COLUMN public.box_course_requests.handover_draft_json IS
  'KI-vorausgefüllter Kursentwurf (title, description, learning_outcomes, topic_area, duration_minutes, session_count, tutor_price_chf).';

CREATE TRIGGER box_course_requests_touch_updated_at
  BEFORE UPDATE ON public.box_course_requests
  FOR EACH ROW EXECUTE FUNCTION private.box_touch_updated_at();

ALTER TABLE public.box_course_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.box_course_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.box_course_requests TO authenticated;

CREATE POLICY "box_course_requests: nur Admins lesen"
  ON public.box_course_requests FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

-- ---------------------------------------------------------------------
-- 2. Interessierte (+1)
-- ---------------------------------------------------------------------

CREATE TABLE public.box_course_request_supporters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.box_course_requests (id) ON DELETE CASCADE,
  supporter_name text NOT NULL CHECK (char_length(btrim(supporter_name)) BETWEEN 2 AND 80),
  supporter_email text NOT NULL
    CHECK (char_length(supporter_email) <= 254 AND supporter_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  is_creator boolean NOT NULL DEFAULT false,
  cancel_token_hash text UNIQUE
    CHECK (cancel_token_hash IS NULL OR cancel_token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'converted', 'cancelled')),
  booking_id uuid REFERENCES public.box_bookings (id) ON DELETE SET NULL,
  requester_ip_hash text CHECK (requester_ip_hash IS NULL OR requester_ip_hash ~ '^[0-9a-f]{64}$'),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX box_course_request_supporters_request_idx
  ON public.box_course_request_supporters (request_id, status);
CREATE INDEX box_course_request_supporters_ip_idx
  ON public.box_course_request_supporters (requester_ip_hash, created_at)
  WHERE requester_ip_hash IS NOT NULL;
-- Kein doppeltes +1 pro E-Mail und Wunsch (aktive bzw. bereits übernommene Einträge).
CREATE UNIQUE INDEX box_course_request_supporters_one_per_email
  ON public.box_course_request_supporters (request_id, lower(supporter_email))
  WHERE status IN ('active', 'converted');

COMMENT ON TABLE public.box_course_request_supporters IS
  'Kurs-in-a-Box: Interessierte eines Kurs-Wunsches. E-Mails sind nie öffentlich; Schreibzugriff nur über den Server.';
COMMENT ON COLUMN public.box_course_request_supporters.cancel_token_hash IS
  'SHA-256 (hex) des 1-Klick-Links «Wunsch zurückziehen» (/api/box/cancel-reservation?token=…).';

ALTER TABLE public.box_course_request_supporters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.box_course_request_supporters FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.box_course_request_supporters TO authenticated;

CREATE POLICY "box_course_request_supporters: nur Admins lesen"
  ON public.box_course_request_supporters FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

-- ---------------------------------------------------------------------
-- 3. Öffentliche Ansicht (ohne E-Mails, Namen, Tokens, IP-Hashes)
-- ---------------------------------------------------------------------
-- Sichtbar sind freigegebene Wünsche – auch nachdem der Admin einen
-- Übergabe-Link erstellt hat (handed_over), damit bis zur Veröffentlichung
-- weitere Interessierte «+1» klicken können.

CREATE VIEW public.public_box_course_requests AS
SELECT
  r.id,
  r.title_wish,
  r.details,
  r.location_mode,
  r.canton,
  r.budget_band,
  r.group_size_bucket,
  (
    SELECT count(*)::integer
    FROM public.box_course_request_supporters s
    WHERE s.request_id = r.id AND s.status = 'active'
  ) AS supporter_count,
  r.created_at
FROM public.box_course_requests r
WHERE r.status IN ('approved', 'handed_over');

REVOKE ALL ON public.public_box_course_requests FROM PUBLIC;
GRANT SELECT ON public.public_box_course_requests TO anon, authenticated;

COMMENT ON VIEW public.public_box_course_requests IS
  'Kurs-in-a-Box: öffentliche Kurs-Wünsche (freigegeben). Ohne E-Mails, Namen, Tokens und IP-Hashes.';

-- ---------------------------------------------------------------------
-- 4. 1-Klick-Storno für unbezahlte Reservationen
-- ---------------------------------------------------------------------

ALTER TABLE public.box_bookings
  ADD COLUMN IF NOT EXISTS cancel_token_hash text UNIQUE
    CHECK (cancel_token_hash IS NULL OR cancel_token_hash ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN public.box_bookings.cancel_token_hash IS
  'SHA-256 (hex) des 1-Klick-Stornolinks /api/box/cancel-reservation?token=…. Nur Server; für Kursleitende nicht lesbar.';

-- ---------------------------------------------------------------------
-- 5. Übernahme atomar: Wunsch erfüllt + Vorab-Reservationen (nur Server)
-- ---------------------------------------------------------------------
-- Der Server prüft vorher Übergabe-Token und Eigentümerschaft des Kurses
-- und rechnet die Preise (wie bei box_reserve_booking). Die Funktion sperrt
-- Wunsch und Kurs, legt für jede aktive interessierte Person eine
-- kostenlose Reservation an (bis max_participants, danach Warteliste),
-- erzeugt pro Reservation einen eigenen 1-Klick-Storno-Code und markiert
-- den Wunsch als erfüllt – alles oder nichts.
--
-- Der rohe Storno-Code wird nur EINMAL an den Server zurückgegeben (für die
-- E-Mail) und nie gespeichert; in der Tabelle steht nur der SHA-256-Hash.
-- Zweiter Aufruf für denselben Kurs: leere Antwort (nichts doppelt).

CREATE OR REPLACE FUNCTION public.box_fulfill_course_request(
  p_request_id uuid,
  p_course_id uuid,
  p_expected_tutor_price_chf numeric,
  p_applied_total_chf numeric,
  p_tutor_payout_chf numeric,
  p_platform_fee_chf numeric,
  p_buyer_fee_chf numeric
)
RETURNS TABLE (
  out_supporter_id uuid,
  out_booking_id uuid,
  out_buyer_name text,
  out_buyer_email text,
  out_status text,
  out_cancel_token text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.box_course_requests%ROWTYPE;
  v_course public.box_courses%ROWTYPE;
  v_supporter record;
  v_active integer;
  v_existing_id uuid;
  v_status text;
  v_token text;
  v_booking_id uuid;
BEGIN
  SELECT * INTO v_request FROM public.box_course_requests r WHERE r.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'box_request_not_found' USING ERRCODE = 'check_violation';
  END IF;

  IF v_request.status = 'fulfilled' THEN
    IF v_request.fulfilled_course_id = p_course_id THEN
      RETURN; -- bereits übernommen: nichts doppelt
    END IF;
    RAISE EXCEPTION 'box_request_already_fulfilled' USING ERRCODE = 'check_violation';
  END IF;
  IF v_request.status NOT IN ('approved', 'handed_over') THEN
    RAISE EXCEPTION 'box_request_not_open' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_course FROM public.box_courses c WHERE c.id = p_course_id FOR UPDATE;
  IF NOT FOUND OR v_course.status <> 'gathering' OR v_course.start_at IS NULL OR v_course.start_at <= now() THEN
    RAISE EXCEPTION 'box_course_not_bookable' USING ERRCODE = 'check_violation';
  END IF;
  IF v_course.tutor_price_chf IS DISTINCT FROM p_expected_tutor_price_chf THEN
    RAISE EXCEPTION 'box_course_price_changed' USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*)::integer INTO v_active
  FROM public.box_bookings b
  WHERE b.course_id = p_course_id AND b.status IN ('reserved', 'payment_sent', 'paid');

  FOR v_supporter IN
    SELECT s.id, s.supporter_name, lower(btrim(s.supporter_email)) AS email
    FROM public.box_course_request_supporters s
    WHERE s.request_id = p_request_id AND s.status = 'active'
    ORDER BY s.is_creator DESC, s.created_at ASC, s.id ASC
  LOOP
    -- Hat die Person schon selbst reserviert? Dann nur verknüpfen.
    SELECT b.id INTO v_existing_id
    FROM public.box_bookings b
    WHERE b.course_id = p_course_id
      AND lower(b.buyer_email) = v_supporter.email
      AND b.status IN ('reserved', 'payment_sent', 'paid', 'waitlist')
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      UPDATE public.box_course_request_supporters
        SET status = 'converted', booking_id = v_existing_id
        WHERE id = v_supporter.id;
      RETURN QUERY SELECT v_supporter.id, v_existing_id, v_supporter.supporter_name::text,
        v_supporter.email::text, 'existing'::text, NULL::text;
      CONTINUE;
    END IF;

    v_status := CASE WHEN v_active >= v_course.max_participants THEN 'waitlist' ELSE 'reserved' END;
    -- 2 × gen_random_uuid() = 244 Zufallsbits → 64 Hex-Zeichen (ohne pgcrypto).
    v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

    INSERT INTO public.box_bookings (
      course_id, buyer_name, buyer_email, status, source_ref,
      applied_total_chf, tutor_payout_chf, platform_fee_chf, buyer_fee_chf, cancel_token_hash
    ) VALUES (
      p_course_id, btrim(v_supporter.supporter_name), v_supporter.email, v_status, 'marketplace',
      p_applied_total_chf, p_tutor_payout_chf, p_platform_fee_chf, p_buyer_fee_chf,
      encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
    )
    RETURNING id INTO v_booking_id;

    IF v_status = 'reserved' THEN
      v_active := v_active + 1;
    END IF;

    UPDATE public.box_course_request_supporters
      SET status = 'converted', booking_id = v_booking_id
      WHERE id = v_supporter.id;

    RETURN QUERY SELECT v_supporter.id, v_booking_id, btrim(v_supporter.supporter_name)::text,
      v_supporter.email::text, v_status, v_token;
  END LOOP;

  UPDATE public.box_course_requests
    SET status = 'fulfilled', fulfilled_course_id = p_course_id, fulfilled_at = now()
    WHERE id = p_request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.box_fulfill_course_request(uuid, uuid, numeric, numeric, numeric, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.box_fulfill_course_request(uuid, uuid, numeric, numeric, numeric, numeric, numeric)
  TO service_role;

COMMENT ON FUNCTION public.box_fulfill_course_request(uuid, uuid, numeric, numeric, numeric, numeric, numeric) IS
  'Kurs-in-a-Box: Kurs-Wunsch atomar erfüllen und kostenlose Vorab-Reservationen anlegen. Nur Server (service_role).';
