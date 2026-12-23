-- RÜCKWEG für 20261223150000_kurs_in_a_box_payments.sql
--
-- ACHTUNG: Entfernt die Spalten für Bezahllinks und Rückerstattungen samt
-- Inhalt. Offene 48h-Bezahllinks funktionieren danach nicht mehr. Nur
-- verwenden, wenn gleichzeitig der Code-Stand vor Sprint 3A zurückkommt.
-- Liegt bewusst AUSSERHALB von supabase/migrations/.

BEGIN;

DROP FUNCTION IF EXISTS public.box_reserve_booking(uuid, text, text, text, text, text, numeric, numeric, numeric, numeric);

-- Spaltenrechte wie in 20261218120000 (Kursleitung liest alle Spalten).
REVOKE SELECT ON public.box_bookings FROM authenticated;
GRANT SELECT ON public.box_bookings TO authenticated;

DROP INDEX IF EXISTS public.box_bookings_course_status_idx;

ALTER TABLE public.box_bookings
  DROP COLUMN IF EXISTS payment_token_hash,
  DROP COLUMN IF EXISTS payment_link_sent_at,
  DROP COLUMN IF EXISTS stripe_refund_id,
  DROP COLUMN IF EXISTS refunded_at,
  DROP COLUMN IF EXISTS cancelled_at;

COMMIT;
