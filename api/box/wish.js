/**
 * Kurs-in-a-Box: «Kurs wünschen» — /api/box/wish
 *
 * Öffentlich (ohne Login):
 *   GET  ?list=1                 freigegebene Wünsche (ohne E-Mails/Namen/Tokens)
 *   GET  ?handover=<token>       Vorschau des Übergabe-Links (Anzahl, Format, Budget, Entwurf)
 *   POST action=create           neuen Wunsch anlegen (Honeypot «website» + Spam-Limit)
 *   POST action=support          «Möchte ich auch! (+1)»
 *
 * Angemeldet (Bearer-Token):
 *   POST action=fulfill          Wunsch mit dem eben veröffentlichten Kurs erfüllen
 *                                (token, course_id) → Vorab-Reservationen + Mails
 *
 * Nur Admins (profiles.role = 'admin'):
 *   POST action=admin-list | admin-status | admin-handover
 *
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { getBaseUrl } from '../_lib/base-url.js';
import { authenticateBearer, getBoxResend, getBoxServiceClient, parseJsonBody, sendJson } from '../_lib/box-runtime.js';
import {
  adminCreateHandover,
  adminListCourseWishes,
  adminSetCourseWishStatus,
  createCourseWish,
  fulfillCourseWish,
  hashWishIp,
  listPublicCourseWishes,
  loadHandoverPreview,
  supportCourseWish,
} from '../_lib/box-wish.js';

const first = (value) => (Array.isArray(value) ? value[0] : value);

async function isAdminUser(supabase, userId) {
  const { data } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle();
  return data?.role === 'admin';
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
  const supabase = getBoxServiceClient();

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!supabase) return sendJson(res, 200, { wishes: [] });
    try {
      const handover = String(first(req.query?.handover) || '');
      if (handover) {
        const result = await loadHandoverPreview(supabase, handover);
        return sendJson(res, result.status, result.body);
      }
      const wishes = await listPublicCourseWishes(supabase);
      return sendJson(res, 200, { wishes });
    } catch (error) {
      console.warn('[box-wish] GET', error?.code || error?.message || error);
      return sendJson(res, 200, { wishes: [], error: 'unavailable' });
    }
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  if (!supabase) return sendJson(res, 503, { error: 'Kurs-Wünsche sind gerade nicht möglich.' });

  const body = parseJsonBody(req);
  const ctx = { supabase, resend: getBoxResend(), baseUrl: getBaseUrl(req) };

  try {
    if (body.action === 'create' || body.action === 'support') {
      // Honeypot: Bots füllen das unsichtbare Feld aus → still verwerfen.
      if (String(body.website || '').trim()) {
        return sendJson(res, 201, { ok: true, message: 'Danke!' });
      }
      const ipHash = hashWishIp(req);
      const result = body.action === 'create'
        ? await createCourseWish(ctx, body, { ipHash })
        : await supportCourseWish(ctx, body, { ipHash });
      return sendJson(res, result.status, result.body);
    }

    const user = await authenticateBearer(req, supabase);
    if (!user) return sendJson(res, 401, { error: 'Bitte melde dich an.' });

    if (body.action === 'fulfill') {
      const result = await fulfillCourseWish(ctx, { user, token: String(body.token || ''), courseId: String(body.course_id || '') });
      return sendJson(res, result.status, result.body);
    }

    if (String(body.action || '').startsWith('admin-')) {
      if (!(await isAdminUser(supabase, user.id))) return sendJson(res, 403, { error: 'Nur für Admins.' });
      if (body.action === 'admin-list') return sendJson(res, 200, { wishes: await adminListCourseWishes(supabase) });
      if (body.action === 'admin-status') {
        const result = await adminSetCourseWishStatus(supabase, body.request_id, body.status);
        return sendJson(res, result.status, result.body);
      }
      if (body.action === 'admin-handover') {
        const result = await adminCreateHandover(ctx, body.request_id, { regenerateDraft: Boolean(body.regenerate_draft) });
        return sendJson(res, result.status, result.body);
      }
    }

    return sendJson(res, 400, { error: 'Unknown action' });
  } catch (error) {
    console.error('[box-wish] POST', body.action, error?.code || '', error?.message || error);
    return sendJson(res, 500, { error: 'Das hat gerade nicht geklappt. Bitte versuche es in einem Moment erneut.' });
  }
}
