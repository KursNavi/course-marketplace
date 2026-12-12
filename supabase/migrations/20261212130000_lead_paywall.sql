-- Lead-Paywall: Paket-Kontingente & 1-Klick-Freischaltung via Stripe.
--
-- Ist das inklusive Anfrage-Kontingent eines Anbieters erschöpft, speichert
-- api/send-lead.js die Anfrage als gesperrt (unlock_status = 'locked'). Der
-- Anbieter erhält eine Vorschau ohne Kontaktdaten und kann per Stripe
-- freischalten (api/lead-unlock.js, api/webhook.js).
--
--   1. leads: Sperr-/Freischaltstatus, Preis, Token und Zahlungsprotokoll.
--      unlock_status NULL = regulär im Kontingent zugestellt (alle Altdaten).
--   2. lead_unlock_contacts: Name, E-Mail, Telefon und Originalnachricht
--      gesperrter Leads, AES-256-GCM-verschlüsselt. Nur Service-Role —
--      RLS aktiv, keine Policies, keine Browser-Grants.
--   3. Indizes für Kontingentzählung, Token-Lookup und Idempotenz
--      (eine Stripe-Session schaltet höchstens einen Lead frei).
--
-- Zahlungen werden NICHT in credit_transactions geschrieben: Das ist das
-- Guthabenkonto der Kursteilnehmenden (Typen cancellation_credit /
-- booking_deduction, mit laufendem Saldo). Eine Freischaltung ist eine
-- Stripe-Zahlung des Anbieters und wird direkt am Lead protokolliert.
--
-- Mehrfach ausführbar. api/send-lead.js funktioniert auch OHNE diese
-- Migration: Dann greift die Paywall nicht und alle Anfragen werden wie
-- bisher vollständig zugestellt.

-- 1. Spalten an leads ---------------------------------------------------------
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS unlock_status TEXT,
  ADD COLUMN IF NOT EXISTS unlock_price_cents INTEGER,
  ADD COLUMN IF NOT EXISTS unlock_token TEXT,
  ADD COLUMN IF NOT EXISTS unlocked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unlock_stripe_session_id TEXT,
  ADD COLUMN IF NOT EXISTS unlock_stripe_payment_intent_id TEXT,
  ADD COLUMN IF NOT EXISTS unlock_amount_paid_cents INTEGER,
  ADD COLUMN IF NOT EXISTS unlock_email_sent_at TIMESTAMPTZ;

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_status_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_status_check
  CHECK (unlock_status IS NULL OR unlock_status IN ('locked', 'unlocked'));

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_price_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_price_check
  CHECK (unlock_price_cents IS NULL OR unlock_price_cents > 0);

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_locked_fields_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_locked_fields_check
  CHECK (
    unlock_status IS NULL
    OR (unlock_price_cents IS NOT NULL AND unlock_token IS NOT NULL)
  );

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unlock_unlocked_fields_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_unlock_unlocked_fields_check
  CHECK (
    unlock_status IS DISTINCT FROM 'unlocked'
    OR (unlocked_at IS NOT NULL AND unlock_stripe_session_id IS NOT NULL)
  );

COMMENT ON COLUMN public.leads.unlock_status IS
  'Lead-Paywall: NULL = im Kontingent regulär zugestellt, locked = Kontingent erschöpft, Kontaktdaten gesperrt, unlocked = per Stripe freigeschaltet.';
COMMENT ON COLUMN public.leads.unlock_price_cents IS
  'Preis der Freischaltung in Rappen (1500 / 3500 / 4900), festgelegt beim Eingang der Anfrage.';
COMMENT ON COLUMN public.leads.unlock_token IS
  'Zufälliges 256-Bit-Token für den 1-Klick-Link in der Vorschau-Mail. Erlaubt nur das Starten der Zahlung, nie das Lesen der Kontaktdaten.';
COMMENT ON COLUMN public.leads.unlock_stripe_session_id IS
  'Stripe-Checkout-Session der Freischaltung (Zahlungsprotokoll, eindeutig).';
COMMENT ON COLUMN public.leads.unlock_email_sent_at IS
  'Zeitpunkt, zu dem die vollständige Anfrage nach der Freischaltung an den Anbieter ging (Genau-einmal-Versand).';

-- 2. Verschlüsselte Kontaktdaten gesperrter Leads -----------------------------
CREATE TABLE IF NOT EXISTS public.lead_unlock_contacts (
  lead_id UUID PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.lead_unlock_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.lead_unlock_contacts FROM anon, authenticated;

COMMENT ON TABLE public.lead_unlock_contacts IS
  'Lead-Paywall: Name, E-Mail, Telefon und Originalnachricht gesperrter Leads, AES-256-GCM-verschlüsselt (LEAD_MESSAGE_ENCRYPTION_KEY). Nur Service-Role. Wird mit dem Lead gelöscht.';

-- 3. Indizes ------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS leads_unlock_token_key
  ON public.leads (unlock_token)
  WHERE unlock_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS leads_unlock_stripe_session_key
  ON public.leads (unlock_stripe_session_id)
  WHERE unlock_stripe_session_id IS NOT NULL;

-- Kontingentzählung: zugestellte, reguläre Anfragen je Anbieter und Zeitraum.
CREATE INDEX IF NOT EXISTS idx_leads_provider_included_quota
  ON public.leads (provider_id, created_at)
  WHERE unlock_status IS NULL AND status <> 'failed';

-- Dashboard: gesperrte / freigeschaltete Anfragen eines Anbieters.
CREATE INDEX IF NOT EXISTS idx_leads_provider_unlock_status
  ON public.leads (provider_id, created_at DESC)
  WHERE unlock_status IS NOT NULL;
