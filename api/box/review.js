/**
 * Kurs-in-a-Box: Bewertung über den persönlichen Link aus der Nachfass-Mail.
 *
 * GET  /api/box/review?token=…   → { course_title, tutor_name, first_name, already_reviewed }
 * POST /api/box/review { token, rating (1–5), comment? }
 *
 * Nur bezahlte Buchungen, genau 1 Bewertung pro Buchung (box_reviews.booking_id
 * ist eindeutig). Angezeigt wird nur der Vorname. Die Bewertung erscheint im
 * Vertrauens-Bereich der Kursleitung auf /k/<slug>.
 * Nur mit ENABLE_KURS_IN_A_BOX=true, sonst 404.
 */
import { isKursInABoxServerEnabled } from '../_lib/box-course-assist.js';
import { hashPaymentToken, isPaymentTokenFormat, loadBoxBookingBy, loadBoxCourseBy, loadTutorContact } from '../_lib/box-booking.js';
import { getBoxServiceClient, parseJsonBody, sendJson } from '../_lib/box-runtime.js';

const MAX_COMMENT = 1000;

export function firstNameOf(fullName) {
  return String(fullName || '').trim().split(/\s+/)[0]?.slice(0, 60) || null;
}

export function validateReview(body = {}) {
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Bitte wähle 1 bis 5 Sterne.' };
  const comment = String(body.comment ?? '').replace(/\s+\n/g, '\n').trim();
  if (comment.length > MAX_COMMENT) return { error: `Der Kommentar darf höchstens ${MAX_COMMENT} Zeichen lang sein.` };
  return { value: { rating, comment: comment || null } };
}

async function resolve(supabase, token) {
  if (!isPaymentTokenFormat(token)) return null;
  const booking = await loadBoxBookingBy(supabase, 'review_token_hash', hashPaymentToken(token));
  if (!booking || booking.status !== 'paid') return null;
  const course = await loadBoxCourseBy(supabase, 'id', booking.course_id);
  if (!course || course.status === 'cancelled') return null;
  return { booking, course };
}

async function existingReview(supabase, bookingId) {
  const { data, error } = await supabase.from('box_reviews').select('id, rating').eq('booking_id', bookingId).maybeSingle();
  if (error) throw error;
  return data || null;
}

export default async function handler(req, res) {
  if (!isKursInABoxServerEnabled()) return sendJson(res, 404, { error: 'not_found' });
  const supabase = getBoxServiceClient();
  if (!supabase) return sendJson(res, 503, { error: 'not_configured' });

  try {
    if (req.method === 'GET') {
      const token = String((Array.isArray(req.query?.token) ? req.query.token[0] : req.query?.token) || '');
      const found = await resolve(supabase, token);
      if (!found) return sendJson(res, 404, { error: 'Dieser Bewertungslink ist ungültig.' });
      const tutor = await loadTutorContact(supabase, found.course.tutor_id).catch(() => null);
      const review = await existingReview(supabase, found.booking.id);
      return sendJson(res, 200, {
        course_title: found.course.title,
        course_slug: found.course.slug,
        start_at: found.course.start_at,
        tutor_name: tutor?.display_name || null,
        first_name: firstNameOf(found.booking.buyer_name),
        already_reviewed: Boolean(review),
      });
    }

    if (req.method === 'POST') {
      const body = parseJsonBody(req);
      const found = await resolve(supabase, String(body.token || ''));
      if (!found) return sendJson(res, 404, { error: 'Dieser Bewertungslink ist ungültig.' });
      const parsed = validateReview(body);
      if (parsed.error) return sendJson(res, 400, { error: parsed.error });
      if (await existingReview(supabase, found.booking.id)) {
        return sendJson(res, 409, { error: 'Du hast diesen Kurs bereits bewertet. Danke!', code: 'already_reviewed' });
      }
      const { error } = await supabase.from('box_reviews').insert({
        booking_id: found.booking.id,
        course_id: found.course.id,
        tutor_id: found.course.tutor_id,
        rating: parsed.value.rating,
        comment: parsed.value.comment,
        reviewer_first_name: firstNameOf(found.booking.buyer_name),
      });
      if (error) {
        if (error.code === '23505') return sendJson(res, 409, { error: 'Du hast diesen Kurs bereits bewertet. Danke!', code: 'already_reviewed' });
        throw error;
      }
      return sendJson(res, 201, { ok: true, message: 'Danke für deine Bewertung! Sie erscheint auf der Kursseite.' });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (error) {
    console.error('[box-review]', error?.code || '', error?.message || error);
    return sendJson(res, 500, { error: 'Die Bewertung hat nicht geklappt. Bitte versuche es später erneut.' });
  }
}
