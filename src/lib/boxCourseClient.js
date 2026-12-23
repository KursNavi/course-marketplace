/**
 * Kurs-in-a-Box: Browser-Helfer für die Kursseite /k/<slug>.
 */
import { readSession, writeSession } from './safeStorage';
import { BOX_REF_STORAGE_PREFIX, normalizeBoxRef } from './boxCoursePublic';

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
