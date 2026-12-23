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
