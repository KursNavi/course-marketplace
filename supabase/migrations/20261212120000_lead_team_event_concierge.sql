-- Zentrale Teamevent-Anfrage von /teamevents-kreativ ("Concierge").
--
-- Die Anfrage gehört zu keinem Kurs und keinem Anbieter — KursNavi sucht
-- selbst passende Ateliers. Bisher verlangte leads.provider_id einen Anbieter
-- (course_id ist seit 20260824_lead_quality_extend_leads.sql schon optional).
--
--   1. lead_intent erlaubt zusätzlich 'team_event_concierge'.
--   2. provider_id darf NULL sein — aber NUR bei 'team_event_concierge'.
--      Jede andere Anfrage braucht weiterhin einen Anbieter.
--   3. group_size_estimate wird abgesichert angelegt, falls
--      20261211120000_lead_team_event_intent.sql noch fehlt.
--
-- Mehrfach ausführbar. RLS-Policies und Grants bleiben unverändert
-- (providers_read_own_leads trifft NULL-Anbieter nie; geschrieben wird nur
-- über die Service-Role in api/send-lead.js).

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS group_size_estimate INTEGER;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_group_size_estimate_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_group_size_estimate_check
  CHECK (group_size_estimate IS NULL OR group_size_estimate BETWEEN 1 AND 1000);

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_lead_intent_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_lead_intent_check
  CHECK (lead_intent IS NULL OR lead_intent IN (
    'availability', 'price_details', 'advice', 'team_event', 'single_inquiry',
    'team_event_concierge'
  ));

ALTER TABLE public.leads
  ALTER COLUMN provider_id DROP NOT NULL;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_provider_required_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_provider_required_check
  CHECK (provider_id IS NOT NULL OR lead_intent = 'team_event_concierge');

COMMENT ON COLUMN public.leads.lead_intent IS
  'Art der Anfrage. team_event = Firmen-Teamevent / Privatgruppe zu einem Kurs, single_inquiry = Einzelanfrage, team_event_concierge = zentrale Teamevent-Anfrage ohne Kurs/Anbieter (/teamevents-kreativ); ältere Werte: availability, price_details, advice.';
COMMENT ON COLUMN public.leads.group_size_estimate IS
  'Ungefähre Gruppengrösse. Bei team_event die freiwillige Zahl, bei team_event_concierge die Untergrenze der gewählten Spanne (5, 10 oder 20).';
