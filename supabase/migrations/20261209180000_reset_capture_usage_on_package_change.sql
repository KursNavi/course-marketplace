-- =====================================================================
-- Kursservice-Kontingent bei Verlängerung oder Paketwechsel zurücksetzen
-- =====================================================================
-- Entscheid PO 09.12.2026: Die Pakete enthalten "Kursservice für N Kurse
-- pro Jahr". Bei einer Verlängerung bzw. einem Paketwechsel beginnt das
-- Kontingent neu – gemäss dem neuen Paket (inklusive Einheiten aus PLANS).
--
-- Umsetzung als Trigger, damit es auf ALLEN Wegen greift: Stripe-Webhook,
-- api/confirm-package-checkout.js, Aktivierung vorgebuchter Pakete im Cron,
-- Rückfall auf Basic im Cron und Änderungen durch den Admin.
--
-- Neue Paketperiode = package_tier ändert sich ODER package_expires_at wird
-- auf ein späteres Datum gesetzt (Verlängerung). Dann: used_capture_services = 0.
--
-- Der Trigger heisst "ab_…": Er läuft NACH aa_protect_profile_columns
-- (Schreibschutz, alphabetische Reihenfolge). Versucht ein normaler Nutzer,
-- Paket oder Ablaufdatum selbst zu ändern, hat der Schreibschutz die Werte
-- bereits zurückgesetzt – es entsteht keine neue Periode und kein Reset.
--
-- Nur neue Objekte; keine DROP-Anweisung. Rückweg: siehe Ende der Datei.
-- =====================================================================

CREATE OR REPLACE FUNCTION private.reset_capture_usage_on_package_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF lower(coalesce(NEW.package_tier, 'basic')) IS DISTINCT FROM lower(coalesce(OLD.package_tier, 'basic'))
     OR (NEW.package_expires_at IS NOT NULL
         AND (OLD.package_expires_at IS NULL OR NEW.package_expires_at > OLD.package_expires_at)) THEN
    NEW.used_capture_services := 0;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.reset_capture_usage_on_package_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER ab_reset_capture_usage_on_package_change
  BEFORE UPDATE OF package_tier, package_expires_at ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.reset_capture_usage_on_package_change();

-- =====================================================================
-- Rückweg:
--   DROP TRIGGER IF EXISTS ab_reset_capture_usage_on_package_change ON public.profiles;
--   DROP FUNCTION IF EXISTS private.reset_capture_usage_on_package_change();
-- =====================================================================
