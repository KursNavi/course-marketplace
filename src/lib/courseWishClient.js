/**
 * «Kurs wünschen»: Browser-Helfer für /api/box/wish.
 */
import { supabase } from './supabase';
import { readStored, removeStored, writeStored } from './safeStorage';
import { isWishTokenFormat } from './courseWish';

const NETWORK_ERROR = 'Keine Verbindung. Bitte prüfe dein Internet und versuche es erneut.';

/** Übergabe-Code merken, damit er Login/Registrierung übersteht (7 Tage). */
export const WISH_TOKEN_STORAGE_KEY = 'kursnavi.boxWishToken';
const WISH_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function rememberWishToken(token, now = Date.now()) {
  if (isWishTokenFormat(token)) writeStored(WISH_TOKEN_STORAGE_KEY, JSON.stringify({ token, at: now }));
}

export function forgetWishToken() {
  removeStored(WISH_TOKEN_STORAGE_KEY);
}

/** ?wunsch=<token> aus der Adresse, sonst der gemerkte (nicht abgelaufene) Code. */
export function readWishToken(search = typeof window === 'undefined' ? '' : window.location.search, now = Date.now()) {
  const fromUrl = new URLSearchParams(search).get('wunsch');
  if (isWishTokenFormat(fromUrl)) {
    rememberWishToken(fromUrl, now);
    return fromUrl;
  }
  try {
    const stored = JSON.parse(readStored(WISH_TOKEN_STORAGE_KEY) || 'null');
    if (stored && isWishTokenFormat(stored.token) && now - Number(stored.at) < WISH_TOKEN_MAX_AGE_MS) return stored.token;
  } catch {
    // ungültiger Eintrag → ignorieren
  }
  forgetWishToken();
  return null;
}

async function call(method, body, { auth = false, query = '' } = {}, fetchImpl = window.fetch.bind(window)) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
    }
    const response = await fetchImpl(`/api/box/wish${query}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: NETWORK_ERROR } };
  }
}

export async function fetchPublicWishes(fetchImpl) {
  const result = await call('GET', null, { query: '?list=1' }, fetchImpl);
  return Array.isArray(result.data?.wishes) ? result.data.wishes : [];
}

export const submitCourseWish = (form, fetchImpl) => call('POST', { action: 'create', ...form }, {}, fetchImpl);
export const supportCourseWish = (requestId, form, fetchImpl) => call('POST', { action: 'support', request_id: requestId, ...form }, {}, fetchImpl);
export const fetchHandoverPreview = (token, fetchImpl) => call('GET', null, { query: `?handover=${encodeURIComponent(token)}` }, fetchImpl);
export const fulfillCourseWish = (token, courseId, fetchImpl) => call('POST', { action: 'fulfill', token, course_id: courseId }, { auth: true }, fetchImpl);
export const callWishAdmin = (action, payload = {}, fetchImpl) => call('POST', { action, ...payload }, { auth: true }, fetchImpl);
