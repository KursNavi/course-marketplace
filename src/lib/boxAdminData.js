/**
 * Kurs-in-a-Box im Admin-Impersonate-Modus: lädt Kursleitungs-Profil, Live-Kurse
 * (inkl. Empfehlungscode) und Reservierungen der angezeigten Person über
 * /api/admin?action=box-data (Service-Rolle, nur für Admins).
 *
 * Kachel, Kursliste, Teilnehmerliste und Profil-Karte fragen gleichzeitig; ein
 * laufender Abruf wird deshalb geteilt und kurz wiederverwendet.
 *
 * @returns {Promise<{ tutor: object|null, courses: object[], bookings: object[] }>}
 */
import { supabase } from './supabase';

const REUSE_MS = 5000;
const cache = new Map(); // userId -> { at, promise }

async function request(userId) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Nicht angemeldet');
  const params = new URLSearchParams({ action: 'box-data', userId, refresh: String(Date.now()) });
  const res = await fetch(`/api/admin?${params}`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`box-data ${res.status}`);
  const json = await res.json();
  return {
    tutor: json?.tutor || null,
    courses: Array.isArray(json?.courses) ? json.courses : [],
    bookings: Array.isArray(json?.bookings) ? json.bookings : [],
  };
}

export function fetchAdminBoxData(userId, { fresh = false } = {}) {
  const hit = cache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < REUSE_MS) return hit.promise;
  const promise = request(userId);
  cache.set(userId, { at: Date.now(), promise });
  promise.catch(() => { if (cache.get(userId)?.promise === promise) cache.delete(userId); });
  return promise;
}

/** Nur für Tests. */
export function resetAdminBoxDataCache() {
  cache.clear();
}

/** Hinweis an deaktivierten Knöpfen im Admin-Modus. */
export const ADMIN_READ_ONLY_HINT = 'Im Admin-Modus nur Ansicht – ändern kann das die Kursleitung selbst.';
