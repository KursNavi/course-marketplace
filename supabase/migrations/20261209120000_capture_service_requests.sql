-- =====================================================================
-- Kursservice (Kurserfassungs-Service): fehlende Datenbankgrundlage
-- =====================================================================
-- Befund 08.12.2026: api/create-capture-service-checkout.js und api/webhook.js
-- schreiben seit Januar 2026 in die Tabelle capture_service_requests und die
-- Spalte profiles.used_capture_services – beide existierten weder in
-- Produktion noch auf TEST. Fehler wurden still übergangen:
--   - Gratis-Buchungen (Pro/Premium/Enterprise im Kontingent) meldeten
--     "gebucht", wurden aber nirgends gespeichert und lösten keine Mail aus;
--   - das Kontingent sank nie (unbegrenzt gratis);
--   - bezahlte Buchungen kamen nur als Admin-Mail an, ohne gespeicherten Auftrag.
--
-- Diese Migration legt an:
--   1. profiles.used_capture_services (verbrauchte Kontingent-Einheiten)
--   2. capture_service_requests (Aufträge; nur Serverrolle schreibt)
--   3. reserve_capture_service_units: prüft und bucht Gratis-Einheiten atomar
--      (Zeilensperre, alles-oder-nichts) – nach dem Muster aus PR #194
--   4. adjust_capture_service_usage: atomare Korrektur (bezahlte Aufträge im
--      Webhook, Rückgabe bei Speicherfehler); nie unter 0
--   5. Schreibschutz: used_capture_services in private.protect_profile_columns
--      (Migration 20261208120000) aufgenommen – Nutzer können ihren Zähler
--      nicht selbst zurücksetzen.
--
-- Nur neue Objekte bzw. CREATE OR REPLACE; keine DROP-Anweisung.
-- Rückweg: siehe Ende der Datei.
-- =====================================================================

-- 1. Zähler ----------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS used_capture_services integer NOT NULL DEFAULT 0;

-- 2. Aufträge --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.capture_service_requests (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  user_email        text,
  courses           jsonb       NOT NULL,
  total_courses     integer     NOT NULL CHECK (total_courses > 0),
  free_courses      integer     NOT NULL DEFAULT 0 CHECK (free_courses >= 0),
  paid_courses      integer     NOT NULL DEFAULT 0 CHECK (paid_courses >= 0),
  free_units        integer     NOT NULL DEFAULT 0 CHECK (free_units >= 0),
  total_amount      numeric(10,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  status            text        NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'paid', 'cancelled')),
  stripe_session_id text        UNIQUE,
  paid_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.capture_service_requests IS
  'Kursservice-Aufträge (Kurserfassung/Aktualisierung durch KursNavi). Schreiben nur über die Serverrolle.';

CREATE INDEX IF NOT EXISTS capture_service_requests_user_idx
  ON public.capture_service_requests (user_id, created_at DESC);

ALTER TABLE public.capture_service_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.capture_service_requests FROM anon, authenticated;
GRANT SELECT ON public.capture_service_requests TO authenticated;

-- Lesen: eigener Auftrag oder Admin. Schreiben: keine Policy (nur Serverrolle).
CREATE POLICY capture_service_requests_select_own_or_admin
  ON public.capture_service_requests
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id OR private.is_admin());

-- 3. Gratis-Einheiten atomar reservieren (alles oder nichts) -----------------
CREATE OR REPLACE FUNCTION public.reserve_capture_service_units(
  p_user_id uuid,
  p_units integer,
  p_included integer
)
RETURNS TABLE(reserved boolean, used_after integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_used integer;
BEGIN
  IF p_units IS NULL OR p_units <= 0 THEN
    RAISE EXCEPTION 'p_units muss positiv sein';
  END IF;

  SELECT coalesce(p.used_capture_services, 0) INTO v_used
    FROM public.profiles p
   WHERE p.id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil nicht gefunden: %', p_user_id;
  END IF;

  IF v_used + p_units > coalesce(p_included, 0) THEN
    RETURN QUERY SELECT false, v_used;
    RETURN;
  END IF;

  UPDATE public.profiles
     SET used_capture_services = v_used + p_units
   WHERE id = p_user_id;

  RETURN QUERY SELECT true, v_used + p_units;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_capture_service_units(uuid, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_capture_service_units(uuid, integer, integer)
  TO service_role;

-- 4. Atomare Korrektur des Zählers (nie unter 0) ----------------------------
CREATE OR REPLACE FUNCTION public.adjust_capture_service_usage(
  p_user_id uuid,
  p_delta integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_used_after integer;
BEGIN
  UPDATE public.profiles
     SET used_capture_services = greatest(0, coalesce(used_capture_services, 0) + coalesce(p_delta, 0))
   WHERE id = p_user_id
  RETURNING used_capture_services INTO v_used_after;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil nicht gefunden: %', p_user_id;
  END IF;

  RETURN v_used_after;
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_capture_service_usage(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_capture_service_usage(uuid, integer)
  TO service_role;

-- 5. Schreibschutz um den Zähler erweitern ----------------------------------
-- Identisch mit 20261208120000, ergänzt um used_capture_services.
CREATE OR REPLACE FUNCTION private.protect_profile_columns()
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
    IF NEW.role IS DISTINCT FROM 'teacher' THEN
      NEW.role := 'student';
    END IF;
    NEW.is_professional := false;
    NEW.plan_tier := 'basic';
    NEW.package_tier := 'basic';
    NEW.courses_allowed := 3;
    NEW.subscription_status := 'active';
    NEW.subscription_end_date := NULL;
    NEW.stripe_customer_id := NULL;
    NEW.stripe_connect_account_id := NULL;
    NEW.stripe_connect_onboarding_complete := false;
    NEW.package_expires_at := NULL;
    NEW.package_stripe_session_id := NULL;
    NEW.package_reminder_sent := NULL;
    NEW.credit_balance_cents := 0;
    NEW.pending_package_tier := NULL;
    NEW.pending_package_expires_at := NULL;
    NEW.pending_package_stripe_session_id := NULL;
    NEW.package_started_at := NULL;
    NEW.basic_lead_ranking_factor := 1.00;
    NEW.used_capture_services := 0;
    IF NEW.verification_status IS DISTINCT FROM 'pending' THEN
      NEW.verification_status := 'none';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: geschützte Felder behalten ihren bisherigen Wert.
  NEW.role := OLD.role;
  NEW.is_professional := OLD.is_professional;
  NEW.plan_tier := OLD.plan_tier;
  NEW.package_tier := OLD.package_tier;
  NEW.courses_allowed := OLD.courses_allowed;
  NEW.subscription_status := OLD.subscription_status;
  NEW.subscription_end_date := OLD.subscription_end_date;
  NEW.stripe_customer_id := OLD.stripe_customer_id;
  NEW.stripe_connect_account_id := OLD.stripe_connect_account_id;
  NEW.stripe_connect_onboarding_complete := OLD.stripe_connect_onboarding_complete;
  NEW.package_expires_at := OLD.package_expires_at;
  NEW.package_stripe_session_id := OLD.package_stripe_session_id;
  NEW.package_reminder_sent := OLD.package_reminder_sent;
  NEW.credit_balance_cents := OLD.credit_balance_cents;
  NEW.pending_package_tier := OLD.pending_package_tier;
  NEW.pending_package_expires_at := OLD.pending_package_expires_at;
  NEW.pending_package_stripe_session_id := OLD.pending_package_stripe_session_id;
  NEW.package_started_at := OLD.package_started_at;
  NEW.basic_lead_ranking_factor := OLD.basic_lead_ranking_factor;
  NEW.used_capture_services := OLD.used_capture_services;
  -- "Verifizierung beantragen" (Dokument-Upload) bleibt möglich.
  IF NEW.verification_status IS DISTINCT FROM OLD.verification_status
     AND NEW.verification_status IS DISTINCT FROM 'pending' THEN
    NEW.verification_status := OLD.verification_status;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_profile_columns() FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- Rückweg (Daten gehen dabei verloren):
--   private.protect_profile_columns() aus 20261208120000 erneut ausführen;
--   DROP FUNCTION IF EXISTS public.adjust_capture_service_usage(uuid, integer);
--   DROP FUNCTION IF EXISTS public.reserve_capture_service_units(uuid, integer, integer);
--   DROP TABLE IF EXISTS public.capture_service_requests;
--   ALTER TABLE public.profiles DROP COLUMN IF EXISTS used_capture_services;
-- =====================================================================
