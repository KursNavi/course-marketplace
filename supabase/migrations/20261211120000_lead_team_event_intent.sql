-- Anfrageformular: Häkchen "Firmen-Teamevent / Privatgruppe (ab 5 Personen)".
--
-- lead_intent bekommt zwei neue Werte:
--   team_event      – Häkchen gesetzt
--   single_inquiry  – normale Einzelanfrage
-- Die bisherigen Werte bleiben erlaubt, damit ältere Leads gültig bleiben.
--
-- group_size_estimate ist die freiwillige Angabe "Ungefähre Gruppengrösse".
--
-- api/send-lead.js funktioniert auch OHNE diese Migration: Dann wird der Lead
-- ohne lead_intent bzw. ohne Gruppengrösse gespeichert (siehe
-- PENDING_MIGRATION_FALLBACKS). RLS-Policies und Grants bleiben unverändert.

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
    'availability', 'price_details', 'advice', 'team_event', 'single_inquiry'
  ));

COMMENT ON COLUMN public.leads.lead_intent IS
  'Art der Anfrage. team_event = Firmen-Teamevent / Privatgruppe, single_inquiry = Einzelanfrage; ältere Werte: availability, price_details, advice.';
COMMENT ON COLUMN public.leads.group_size_estimate IS
  'Freiwillige Angabe "Ungefähre Gruppengrösse" bei lead_intent = team_event.';
