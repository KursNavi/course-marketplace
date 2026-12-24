-- RÜCKWEG für 20261228120000_kurs_wuenschen.sql
--
-- ACHTUNG: Entfernt alle Kurs-Wünsche und Interessierten samt Inhalt sowie
-- die 1-Klick-Storno-Codes der Reservationen. Bereits angelegte
-- Vorab-Reservationen (box_bookings) bleiben bestehen. Nur verwenden, wenn
-- gleichzeitig der Code-Stand davor zurückkommt. Liegt bewusst AUSSERHALB
-- von supabase/migrations/.

BEGIN;

DROP FUNCTION IF EXISTS public.box_fulfill_course_request(uuid, uuid, numeric, numeric, numeric, numeric, numeric);
DROP VIEW IF EXISTS public.public_box_course_requests;
DROP TABLE IF EXISTS public.box_course_request_supporters;
DROP TABLE IF EXISTS public.box_course_requests;
ALTER TABLE public.box_bookings DROP COLUMN IF EXISTS cancel_token_hash;

COMMIT;
