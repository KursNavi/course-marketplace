-- Anfrage-Qualität + kostenlose Kurzantwort auf gesperrte Leads.
--
--   participants_bucket   optionale 1-Klick-Angabe "Anzahl Personen"
--                         ('1', '2', '3-4', '5+')
--   preferred_timeframe   optionale 1-Klick-Angabe "Wunschzeitraum"
--                         ('asap', 'next_month', 'in_2_3_months', 'flexible')
--   replied_at            Zeitpunkt der kostenlosen Kurzantwort des Anbieters
--                         auf einen gesperrten Lead (höchstens 1× pro Lead,
--                         der Lead bleibt danach freischaltbar)
--
-- Die Werte sind keine Personendaten und liegen deshalb unverschlüsselt am Lead.
-- Mehrfach ausführbar. Ohne diese Migration speichert api/send-lead.js die
-- Anfrage ohne die beiden Angaben (die Mails zeigen sie trotzdem), und nur die
-- Kurzantwort schlägt fehl.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS participants_bucket TEXT,
  ADD COLUMN IF NOT EXISTS preferred_timeframe TEXT,
  ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_participants_bucket_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_participants_bucket_check
  CHECK (participants_bucket IS NULL OR participants_bucket IN ('1', '2', '3-4', '5+'));

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_preferred_timeframe_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_preferred_timeframe_check
  CHECK (preferred_timeframe IS NULL OR preferred_timeframe IN ('asap', 'next_month', 'in_2_3_months', 'flexible'));

-- Eine Kurzantwort gibt es nur auf gesperrte (bzw. danach freigeschaltete
-- oder abgesagte) Leads, nie auf regulär zugestellte.
ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_replied_at_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_replied_at_check
  CHECK (replied_at IS NULL OR unlock_status IS NOT NULL);

COMMENT ON COLUMN public.leads.participants_bucket IS
  'Optionale Angabe im Anfrageformular: Anzahl Personen (1 / 2 / 3-4 / 5+).';
COMMENT ON COLUMN public.leads.preferred_timeframe IS
  'Optionale Angabe im Anfrageformular: Wunschzeitraum (asap / next_month / in_2_3_months / flexible).';
COMMENT ON COLUMN public.leads.replied_at IS
  'Lead-Paywall: Zeitpunkt der kostenlosen Kurzantwort (ohne Kontaktdaten) des Anbieters. Schutz gegen mehrfaches kostenloses Antworten.';
