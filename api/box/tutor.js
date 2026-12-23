/**
 * Kurs-in-a-Box: Aktionen der Kursleitung — POST /api/box/tutor (Bearer-Token)
 *
 * action=connect-onboarding  Stripe-Express-Konto anlegen/fortsetzen → { url }
 * action=connect-status      Status bei Stripe abfragen → { connected, onboardingComplete }
 * action=cancel-course       Kurs absagen (course_id): Rückerstattung aller
 *                            bezahlten Buchungen aufs ursprüngliche
 *                            Zahlungsmittel, Absage-Mail an alle.
 *
 * Nur die eigene Kursleitung (oder Admins). Nur mit ENABLE_KURS_IN_A_BOX=true.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import {
  cancelBoxCourse,
  loadBoxCourseBy,
  refreshBoxConnectStatus,
  startBoxConnectOnboarding,
} from '../_lib/box-booking.js';
import {
  authenticateBearer,
  getBoxResend,
  getBoxServiceClient,
  getBoxStripeKeyProblem,
  parseJsonBody,
  sendJson,
} from '../_lib/box-runtime.js';
import { getStripeClient, logStripeError, toStripeClientMessage } from '../_lib/stripe.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadOwnTutor(supabase, userId) {
  const { data, error } = await supabase
    .from('tutor_profiles')
    .select('id, user_id, display_name, stripe_connect_account_id, stripe_onboarding_complete')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function isAdminUser(supabase, userId) {
  const { data } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle();
  return data?.role === 'admin';
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

  const supabase = getBoxServiceClient();
  if (!supabase) return sendJson(res, 503, { error: 'not_configured' });

  try {
    const user = await authenticateBearer(req, supabase);
    if (!user) return sendJson(res, 401, { error: 'Bitte melde dich an.' });
    const body = parseJsonBody(req);
    const keyProblem = getBoxStripeKeyProblem();
    if (keyProblem) {
      console.error('[box-tutor] Stripe-Konfiguration', keyProblem.code, keyProblem.message);
      return sendJson(res, 503, { error: `Stripe ist in dieser Umgebung nicht richtig eingerichtet: ${keyProblem.message}`, code: keyProblem.code });
    }
    const ctx = { supabase, stripe: getStripeClient(), resend: getBoxResend(), baseUrl: getBaseUrl(req) };

    if (body.action === 'connect-onboarding' || body.action === 'connect-status') {
      const tutor = await loadOwnTutor(supabase, user.id);
      if (!tutor) return sendJson(res, 400, { error: 'Bitte lege zuerst dein Kursleiter-Profil an.' });
      if (body.action === 'connect-status') return sendJson(res, 200, await refreshBoxConnectStatus(ctx, { tutor }));
      return sendJson(res, 200, await startBoxConnectOnboarding(ctx, { tutor, email: user.email }));
    }

    if (body.action === 'cancel-course') {
      const courseId = String(body.course_id || '');
      if (!UUID_RE.test(courseId)) return sendJson(res, 400, { error: 'Ungültiger Kurs.' });
      const course = await loadBoxCourseBy(supabase, 'id', courseId);
      if (!course) return sendJson(res, 404, { error: 'Kurs nicht gefunden.' });
      const tutor = await loadOwnTutor(supabase, user.id);
      const isOwner = Boolean(tutor && tutor.id === course.tutor_id);
      if (!isOwner && !(await isAdminUser(supabase, user.id))) {
        return sendJson(res, 403, { error: 'Nur die eigene Kursleitung kann diesen Kurs absagen.' });
      }
      const result = await cancelBoxCourse(ctx, course);
      return sendJson(res, result.status, result.body);
    }

    return sendJson(res, 400, { error: 'Unknown action' });
  } catch (error) {
    logStripeError('[box-tutor]', error);
    const message = error?.type?.startsWith?.('Stripe')
      ? toStripeClientMessage(error, 'Stripe ist gerade nicht erreichbar.')
      : 'Interner Fehler. Bitte später erneut versuchen.';
    return sendJson(res, 500, { error: message });
  }
}
