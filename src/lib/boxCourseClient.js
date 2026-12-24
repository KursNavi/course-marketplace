/**
 * Kurs-in-a-Box: Browser-Helfer für die Kursseite /k/<slug>.
 */
import { supabase } from './supabase';
import { readSession, writeSession } from './safeStorage';
import { BOX_REF_STORAGE_PREFIX, normalizeBoxRef } from './boxCoursePublic';

/**
 * Empfehlungscodes der EIGENEN Kurse (RPC, nur angemeldete Kursleitung).
 * @returns {Promise<Record<string, string>>} course_id → byos_ref_code
 */
export async function fetchMyBoxRefCodes() {
  const { data, error } = await supabase.rpc('get_my_box_course_ref_codes');
  if (error) throw error;
  return Object.fromEntries((data || []).map((row) => [row.course_id, row.byos_ref_code]));
}

/**
 * Kostenlose Reservation absenden. Preise rechnet der Server; mitgeschickt
 * wird nur der (serverseitig geprüfte) Empfehlungscode.
 * @returns {Promise<{ ok: boolean, status?: string, pay_url?: string|null, message: string }>}
 */
export async function submitBoxReservation({ slug, ref, form }, fetchImpl = window.fetch.bind(window)) {
  try {
    const response = await fetchImpl('/api/box/reserve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug,
        ref: ref || undefined,
        name: form.name,
        email: form.email,
        phone: form.phone || undefined,
        company: form.company || undefined,
        website: form.website || undefined,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ok: false, code: data?.code || null, message: data?.error || 'Die Reservierung hat nicht geklappt. Bitte versuche es erneut.' };
    }
    return { ok: true, status: data.status, pay_url: data.pay_url || null, course_confirmed: Boolean(data.course_confirmed), message: data.message || '' };
  } catch {
    return { ok: false, message: 'Keine Verbindung. Bitte prüfe dein Internet und versuche es erneut.' };
  }
}

/** Hinweise auf der Kursseite nach der Rückkehr von Stripe / dem Bezahllink. */
export const BOX_PAYMENT_NOTICES = Object.freeze({
  erfolgreich: { tone: 'success', text: 'Danke für deine Zahlung! Du bist dabei. Die Bestätigung kommt in wenigen Minuten per E-Mail.' },
  bezahlt: { tone: 'success', text: 'Diese Buchung ist bereits bezahlt – du bist dabei.' },
  abgebrochen: { tone: 'info', text: 'Die Zahlung wurde abgebrochen. Dein Bezahllink aus der E-Mail bleibt bis zum Ablauf gültig.' },
  abgelaufen: { tone: 'warn', text: 'Dieser Bezahllink ist abgelaufen. Bitte reserviere erneut, falls noch Plätze frei sind.' },
  abgesagt: { tone: 'warn', text: 'Dieser Kurs wurde abgesagt. Bereits bezahlte Beträge werden automatisch zurückerstattet.' },
  ungueltig: { tone: 'warn', text: 'Dieser Bezahllink ist nicht (mehr) gültig.' },
});

export function getBoxPaymentNotice(search = window.location.search) {
  const key = new URLSearchParams(search).get('zahlung');
  return key && BOX_PAYMENT_NOTICES[key] ? { key, ...BOX_PAYMENT_NOTICES[key] } : null;
}

/** Slug aus /k/<slug> lesen. */
export function getBoxSlugFromPath(pathname = window.location.pathname) {
  const match = String(pathname).match(/^\/k\/([^/?#]+)\/?$/);
  return match ? decodeURIComponent(match[1]).toLowerCase() : null;
}

/**
 * Empfehlungscode: aus ?ref= übernehmen und für diesen Kurs in der Sitzung
 * merken (damit er nach Navigation/Neuladen nicht verloren geht).
 */
export function resolveBoxRef(slug, search = window.location.search) {
  const fromUrl = normalizeBoxRef(new URLSearchParams(search).get('ref'));
  const key = `${BOX_REF_STORAGE_PREFIX}${slug}`;
  if (fromUrl) {
    writeSession(key, fromUrl);
    return fromUrl;
  }
  return normalizeBoxRef(readSession(key));
}

/**
 * Aktion der Kursleitung an /api/box/tutor (angemeldet).
 * @returns {Promise<{ ok: boolean, status: number, data: object }>}
 */
export async function callBoxTutorAction(action, payload = {}, fetchImpl = window.fetch.bind(window)) {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetchImpl('/api/box/tutor', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Keine Verbindung. Bitte später erneut versuchen.' } };
  }
}

/** Bewertungs-Code aus /k/bewertung/<code> lesen. */
export function getBoxReviewTokenFromPath(pathname = window.location.pathname) {
  const match = String(pathname).match(/^\/k\/bewertung\/([A-Za-z0-9_-]{43})\/?$/);
  return match ? match[1] : null;
}
