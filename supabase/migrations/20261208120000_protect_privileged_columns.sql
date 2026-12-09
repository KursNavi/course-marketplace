-- =====================================================================
-- Schreibschutz für privilegierte Felder (Sicherheitsbefund 08.12.2026)
-- =====================================================================
-- Befund: Die RLS-Policies "profiles_update_own", "profiles_insert_own",
-- "Courses: update own"/"insert own" und "Bookings: insert own" erlauben
-- eingeloggten Nutzern, ALLE Spalten ihrer eigenen Zeilen zu setzen – direkt
-- über die Datenbank-API, an der Webseite vorbei. Damit konnte sich jedes
-- Konto selbst
--   - zum Admin machen (profiles.role = 'admin' → private.is_admin()),
--   - ein bezahltes Paket, Ablaufdatum, Guthaben oder "verifiziert" geben,
--   - beliebig viele Kurse hervorheben (courses.is_prio) und das
--     Verifiziert-Abzeichen setzen (courses.is_pro),
--   - Buchungen als "bezahlt" anlegen (bookings.is_paid u. a.).
-- Zusätzlich übernahm die Registrierung das auf der Preisseite gewählte Paket
-- (Pro/Premium) ungeprüft ins Profil – vor jeder Zahlung.
-- Stand Produktion 08.12.2026: keine Anzeichen von Ausnutzung (ein Admin,
-- kein Guthaben, alle bezahlten Pakete mit Ablaufdatum, keine Buchungen).
--
-- Lösung: BEFORE-Trigger, die NUR bei Anfragen normaler Nutzer greifen
-- (JWT-Rolle "authenticated") und NICHT für Admins (private.is_admin()).
-- Serverrolle (api/*, Stripe-Webhook), Datenbank-Jobs und Migrationen
-- haben keine JWT-Rolle "authenticated" und bleiben unberührt.
--
--   profiles  UPDATE: geschützte Felder behalten still ihren alten Wert.
--                     verification_status darf nur auf 'pending' wechseln
--                     ("Verifizierung beantragen").
--             INSERT: geschützte Felder auf sichere Startwerte; Rolle nur
--                     'student' oder 'teacher'.
--   courses   is_pro folgt immer profiles.is_professional des Eigentümers.
--             is_prio: neue Hervorhebung nur innerhalb des Paketlimits
--             (basic 0, pro 5, premium 15, enterprise unbegrenzt; abgelaufene
--             Pakete ausser Enterprise zählen als basic – wie im Dashboard).
--             Über dem Limit: UPDATE → Fehler, INSERT → still nicht hervorgehoben.
--             Bestehende Hervorhebungen bleiben unangetastet.
--   bookings  INSERT: Zahlungs-, Auszahlungs-, Streit- und Kulanzfelder auf
--                     Startwerte; Status immer 'confirmed' (nie bezahlt).
--
-- Stilles Zurücksetzen statt Fehler (profiles/bookings), damit legitime
-- Abläufe, die unveränderte Werte mitsenden (z. B. Upsert beim Login), nicht
-- brechen. Die Trigger heissen "aa_…", damit sie VOR den bestehenden
-- BEFORE-Triggern laufen (PostgreSQL: alphabetische Reihenfolge); diese
-- reagieren nur auf echte Paketwechsel und sehen so bereits die bereinigten Werte.
--
-- Nur neue Funktionen und Trigger; Tabellen, Policies und Daten bleiben
-- unverändert. Rückweg: siehe Ende der Datei.
-- =====================================================================

-- Gemeinsame Prüfung: Anfrage eines normalen eingeloggten Nutzers (kein Admin)?
CREATE OR REPLACE FUNCTION private.is_end_user_request()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           ''
         ) = 'authenticated'
     AND NOT private.is_admin();
$$;

REVOKE EXECUTE ON FUNCTION private.is_end_user_request() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------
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
  -- "Verifizierung beantragen" (Dokument-Upload) bleibt möglich.
  IF NEW.verification_status IS DISTINCT FROM OLD.verification_status
     AND NEW.verification_status IS DISTINCT FROM 'pending' THEN
    NEW.verification_status := OLD.verification_status;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_profile_columns() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER aa_protect_profile_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.protect_profile_columns();

-- ---------------------------------------------------------------------
-- courses
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.protect_course_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_professional boolean;
  v_tier text;
  v_expires timestamptz;
  v_limit integer;
  v_count integer;
BEGIN
  IF NOT private.is_end_user_request() THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(p.is_professional, false),
         lower(coalesce(p.package_tier, 'basic')),
         p.package_expires_at
    INTO v_professional, v_tier, v_expires
    FROM public.profiles p
   WHERE p.id = NEW.user_id;

  -- Verifiziert-Abzeichen kommt ausschliesslich vom Profil.
  NEW.is_pro := coalesce(v_professional, false);

  -- Neue Hervorhebung nur im Rahmen des Pakets.
  IF NEW.is_prio IS TRUE
     AND (TG_OP = 'INSERT' OR OLD.is_prio IS NOT TRUE) THEN
    IF v_tier IS DISTINCT FROM 'enterprise'
       AND v_expires IS NOT NULL AND v_expires < now() THEN
      v_tier := 'basic';
    END IF;
    v_limit := CASE v_tier
                 WHEN 'enterprise' THEN NULL
                 WHEN 'premium' THEN 15
                 WHEN 'pro' THEN 5
                 ELSE 0
               END;
    IF v_limit IS NOT NULL THEN
      SELECT count(*) INTO v_count
        FROM public.courses c
       WHERE c.user_id = NEW.user_id
         AND c.is_prio IS TRUE
         AND (TG_OP = 'INSERT' OR c.id <> NEW.id);
      IF v_count >= v_limit THEN
        IF TG_OP = 'INSERT' THEN
          NEW.is_prio := false;
        ELSE
          RAISE EXCEPTION 'Maximale Anzahl hervorgehobener Kurse für dein Paket erreicht.'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_course_columns() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER aa_protect_course_columns
  BEFORE INSERT OR UPDATE ON public.courses
  FOR EACH ROW EXECUTE FUNCTION private.protect_course_columns();

-- ---------------------------------------------------------------------
-- bookings (Nutzer dürfen nur anlegen, nicht ändern – keine UPDATE-Policy)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.protect_booking_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.is_end_user_request() THEN
    RETURN NEW;
  END IF;

  -- bookings_status_check erlaubt nur 'confirmed' und 'refunded';
  -- "erstattet" setzt ausschliesslich der Server.
  NEW.status := 'confirmed';
  NEW.payment_status := 'pending';
  NEW.is_paid := false;
  NEW.paid_at := NULL;
  NEW.paid_via_credit := false;
  NEW.credit_used_cents := 0;
  NEW.stripe_session_id := NULL;
  NEW.stripe_checkout_session_id := NULL;
  NEW.stripe_payment_intent_id := NULL;
  NEW.auto_refund_until := NULL;
  NEW.payout_eligible_at := NULL;
  NEW.refunded_at := NULL;
  NEW.disputed_at := NULL;
  NEW.dispute_reason := NULL;
  NEW.delivered_at := NULL;
  NEW.delivered_by := NULL;
  NEW.goodwill_requested_at := NULL;
  NEW.goodwill_status := NULL;
  NEW.goodwill_request_message := NULL;
  NEW.goodwill_decided_at := NULL;
  NEW.goodwill_decided_by := NULL;
  NEW.goodwill_decision_message := NULL;
  NEW.goodwill_refund_percent := NULL;
  NEW.goodwill_refund_amount_cents := NULL;
  NEW.goodwill_refunded_at := NULL;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.protect_booking_columns() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER aa_protect_booking_columns
  BEFORE INSERT ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION private.protect_booking_columns();

-- =====================================================================
-- Rückweg (nur bei Störung, öffnet die Lücke wieder):
--   DROP TRIGGER IF EXISTS aa_protect_profile_columns ON public.profiles;
--   DROP TRIGGER IF EXISTS aa_protect_course_columns ON public.courses;
--   DROP TRIGGER IF EXISTS aa_protect_booking_columns ON public.bookings;
--   DROP FUNCTION IF EXISTS private.protect_profile_columns();
--   DROP FUNCTION IF EXISTS private.protect_course_columns();
--   DROP FUNCTION IF EXISTS private.protect_booking_columns();
--   DROP FUNCTION IF EXISTS private.is_end_user_request();
-- =====================================================================
