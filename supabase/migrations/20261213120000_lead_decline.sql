-- Lead-Paywall: Gesperrte Anfrage kostenlos absagen.
--
-- Ein Anbieter, der eine gesperrte Anfrage nicht freischalten will, kann sie
-- über den Link in der Vorschau-Mail bzw. im Dashboard kostenlos absagen
-- (api/lead-unlock.js, action=decline). Die anfragende Person bekommt dann
-- automatisch eine neutrale Absage von KursNavi, und die verschlüsselten
-- Kontaktdaten in public.lead_unlock_contacts werden direkt nach dem Versand
-- gelöscht. Ein abgesagter Lead kann nicht mehr freigeschaltet werden.
--
--   unlock_status = 'declined'
--   declined_at            Zeitpunkt der Absage
--   decline_reason         optionaler Grund (date_mismatch / not_a_fit / fully_booked)
--   decline_email_sent_at  Absage-Mail an die anfragende Person ist raus
--                          (Genau-einmal-Versand)
--
-- Mehrfach ausführbar. Ohne diese Migration schlägt nur das Absagen fehl
-- (Constraint kennt 'declined' nicht); alles andere läuft unverändert.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS decline_reason TEXT,
  ADD COLUMN IF NOT EXISTS decline_email_sent_at TIMESTAMPTZ;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_status_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_status_check
  CHECK (unlock_status IS NULL OR unlock_status IN ('locked', 'unlocked', 'declined'));

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_decline_reason_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_decline_reason_check
  CHECK (decline_reason IS NULL OR decline_reason IN ('date_mismatch', 'not_a_fit', 'fully_booked'));

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_declined_fields_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_declined_fields_check
  CHECK (unlock_status IS DISTINCT FROM 'declined' OR declined_at IS NOT NULL);

COMMENT ON COLUMN public.leads.unlock_status IS
  'Lead-Paywall: NULL = im Kontingent regulär zugestellt, locked = Kontingent erschöpft, Kontaktdaten gesperrt, unlocked = per Stripe freigeschaltet, declined = vom Anbieter kostenlos abgesagt (Kontaktdaten gelöscht).';
COMMENT ON COLUMN public.leads.unlock_price_cents IS
  'Preis der Freischaltung in Rappen (500 / 1000 / 1500 / 2500 / 3500 / 4900), festgelegt beim Eingang der Anfrage.';
COMMENT ON COLUMN public.leads.declined_at IS
  'Zeitpunkt, zu dem der Anbieter die gesperrte Anfrage kostenlos abgesagt hat.';
COMMENT ON COLUMN public.leads.decline_reason IS
  'Optionaler Absagegrund des Anbieters (date_mismatch, not_a_fit, fully_booked). Wird der anfragenden Person nicht mitgeteilt.';
COMMENT ON COLUMN public.leads.decline_email_sent_at IS
  'Zeitpunkt, zu dem die neutrale Absage-Mail an die anfragende Person ging (Genau-einmal-Versand).';
