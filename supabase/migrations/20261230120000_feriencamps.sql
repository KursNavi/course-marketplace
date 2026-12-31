-- Feriencamps für Kinder (/feriencamps, /feriencamps/{kanton}).
--
-- A) Feriencamp-Finder: zentrale Anfrage ohne Kurs/Anbieter (wie der
--    Teamevent-Concierge, 20261212120000_lead_team_event_concierge.sql).
--      1. lead_intent erlaubt zusätzlich 'camp_finder' (1 Kind / Geschwister)
--         und 'camp_corporate_hr' (Firma / HR, Ferienbetreuung).
--      2. provider_id darf auch bei diesen beiden Werten NULL sein.
--      3. leads.request_details (JSONB) nimmt die strukturierten Angaben auf
--         (Wer fragt an, Region, Ferienzeit, Alter, Format, Interessen,
--         Seite). Name und E-Mail stehen dort NIE — wie bei allen Leads nur
--         als Hash in requester_email_hash.
--
-- B) Feriencamp-Radar: neue Tabelle public.camp_radar_subscriptions.
--      - RLS aktiviert, KEINE Policy, keine Rechte für anon/authenticated:
--        keine einzige E-Mail-Adresse ist öffentlich les- oder schreibbar.
--        Geschrieben wird nur über api/camp-radar.js (Service-Role) mit
--        Honeypot und Rate-Limit.
--      - Eine Anmeldung je Adresse und Kanton (Kleinschreibung erzwungen,
--        dadurch eindeutig auf lower(email), canton). Die API nutzt Upsert,
--        eine Zweitanmeldung erzeugt also keinen Fehler.
--      - ip_hash ist ein gesalzener Hash (nie die rohe IP), nur fürs Rate-Limit.
--
-- Mehrfach ausführbar.

-- A) leads ------------------------------------------------------------------

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS request_details JSONB;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_lead_intent_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_lead_intent_check
  CHECK (lead_intent IS NULL OR lead_intent IN (
    'availability', 'price_details', 'advice', 'team_event', 'single_inquiry',
    'team_event_concierge', 'camp_finder', 'camp_corporate_hr'
  ));

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_provider_required_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_provider_required_check
  CHECK (provider_id IS NOT NULL OR lead_intent IN ('team_event_concierge', 'camp_finder', 'camp_corporate_hr'));

COMMENT ON COLUMN public.leads.lead_intent IS
  'Art der Anfrage. team_event = Firmen-Teamevent / Privatgruppe zu einem Kurs, single_inquiry = Einzelanfrage, team_event_concierge = zentrale Teamevent-Anfrage (/teamevents-kreativ), camp_finder = Feriencamp-Finder für Eltern, camp_corporate_hr = Feriencamp-Finder für Firmen/HR (/feriencamps); ältere Werte: availability, price_details, advice.';
COMMENT ON COLUMN public.leads.request_details IS
  'Strukturierte Angaben zentraler Anfragen ohne Kurs (Feriencamp-Finder: requester_type, region, holiday, child_ages, format, interests, source_path). Enthält nie Name oder E-Mail.';

-- B) camp_radar_subscriptions -------------------------------------------------

CREATE TABLE IF NOT EXISTS public.camp_radar_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  email TEXT NOT NULL,
  canton TEXT NOT NULL,
  child_age_group TEXT NOT NULL,
  holiday_preference TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  unsubscribe_token UUID NOT NULL DEFAULT gen_random_uuid(),
  source_path TEXT,
  consent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unsubscribed_at TIMESTAMPTZ,
  ip_hash TEXT,
  CONSTRAINT camp_radar_email_check CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320 AND email LIKE '%_@_%'),
  CONSTRAINT camp_radar_canton_check CHECK (canton ~ '^[a-z]+(-[a-z]+)*$'),
  CONSTRAINT camp_radar_age_group_check CHECK (child_age_group IN ('5-7', '8-10', '11-13', '14+')),
  CONSTRAINT camp_radar_holiday_check CHECK (holiday_preference IS NULL OR holiday_preference IN ('sport', 'fruehling', 'sommer', 'herbst')),
  CONSTRAINT camp_radar_status_check CHECK (status IN ('active', 'unsubscribed')),
  CONSTRAINT camp_radar_email_canton_key UNIQUE (email, canton)
);

CREATE UNIQUE INDEX IF NOT EXISTS camp_radar_subscriptions_lower_email_canton_idx
  ON public.camp_radar_subscriptions (lower(email), canton);
CREATE UNIQUE INDEX IF NOT EXISTS camp_radar_subscriptions_token_idx
  ON public.camp_radar_subscriptions (unsubscribe_token);
CREATE INDEX IF NOT EXISTS camp_radar_subscriptions_canton_status_idx
  ON public.camp_radar_subscriptions (canton, status);
CREATE INDEX IF NOT EXISTS camp_radar_subscriptions_ip_hash_idx
  ON public.camp_radar_subscriptions (ip_hash, updated_at);

ALTER TABLE public.camp_radar_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.camp_radar_subscriptions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.camp_radar_subscriptions TO service_role;

COMMENT ON TABLE public.camp_radar_subscriptions IS
  'Feriencamp-Radar (/feriencamps): Saison-Alert für Eltern je Kanton. RLS ohne Policy — nur die Service-Role (api/camp-radar.js) liest und schreibt.';
COMMENT ON COLUMN public.camp_radar_subscriptions.ip_hash IS
  'Gesalzener SHA-256-Hash der Absender-IP (nie die rohe IP), nur für das Rate-Limit.';
