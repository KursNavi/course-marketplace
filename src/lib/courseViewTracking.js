/**
 * Zählung von Kurs-Aufrufen für die Anbieter-Statistik (Tabelle course_views).
 *
 * Gezählt wird NUR, wenn:
 *   1. die Seite eine echte Kursdetailseite ist (/courses/… oder /course/…),
 *   2. der Besucher kein bekannter Bot/Crawler bzw. kein automatisierter
 *      Browser ist (User-Agent-Prüfung + navigator.webdriver),
 *   3. derselbe Kurs in dieser Browser-Sitzung noch nicht gezählt wurde.
 *
 * Für Punkt 3 wird EIN einziger sessionStorage-Eintrag (kn_cv_seen) mit einer
 * kurzen Liste von Kurs-IDs genutzt — bewusst nicht ein Eintrag pro Kurs
 * (früher det_<id>, vom Cookiebot-Scan bemängelt). Ist sessionStorage nicht
 * verfügbar, greift eine Sperre im Arbeitsspeicher (pro Seitenaufruf).
 */

export const COURSE_VIEW_SESSION_KEY = 'kn_cv_seen';
const MAX_REMEMBERED_COURSES = 300;

// Bekannte Bots, Crawler, Link-Vorschauen, Performance-Tools und
// Headless-Browser. Bewusst grob: lieber ein Bot zu viel herausgefiltert als
// eine aufgeblähte Statistik.
const BOT_USER_AGENT_PATTERN = new RegExp(
  [
    'bot', 'crawl', 'spider', 'slurp', 'mediapartners',
    'bingpreview', 'facebookexternalhit', 'facebookcatalog', 'embedly',
    'quora link preview', 'skypeuripreview', 'vkshare',
    'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium',
    'lighthouse', 'pagespeed', 'gtmetrix', 'pingdom',
    'uptime', 'prerender', 'rendertron', 'screenshot',
    'python-requests', 'python-urllib', 'curl', 'wget', 'httpclient',
    'axios', 'node-fetch', 'go-http-client', 'java/', 'okhttp', 'libwww',
    'scrapy', 'semrush', 'ahrefs', 'mj12', 'dotbot', 'petalbot', 'bytespider',
    'chatgpt', 'anthropic', 'perplexity', 'cohere', 'yandex', 'qwantify',
    'archive.org', 'ia_archiver',
  ].map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|'),
  'i'
);

/** Kursdetailseite? /courses/thema/ort/123-titel oder /course/123 */
export function isCourseDetailPath(pathname) {
  const path = String(pathname || '');
  return /^\/courses?\/[^/]+/.test(path);
}

/** Bekannter Bot, Crawler oder automatisierter Browser? */
export function isLikelyBot(nav = (typeof navigator !== 'undefined' ? navigator : null)) {
  if (!nav) return true;
  try {
    if (nav.webdriver === true) return true;
  } catch {
    // Zugriff kann in exotischen Umgebungen werfen — dann einfach weiter.
  }
  // "Cubot" ist eine Handymarke und kein Bot — vor der Prüfung entfernen.
  const userAgent = String(nav.userAgent || '').replace(/cubot/gi, '');
  if (!userAgent.trim()) return true;
  return BOT_USER_AGENT_PATTERN.test(userAgent);
}

// Rückfall, wenn sessionStorage nicht nutzbar ist (Privatmodus, blockiert).
const countedInMemory = new Set();

function readSeenIds() {
  try {
    const raw = window.sessionStorage.getItem(COURSE_VIEW_SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return null;
  }
}

function writeSeenIds(ids) {
  try {
    window.sessionStorage.setItem(
      COURSE_VIEW_SESSION_KEY,
      JSON.stringify(ids.slice(-MAX_REMEMBERED_COURSES))
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Merkt sich den Kurs für diese Sitzung und gibt true zurück, wenn er
 * JETZT zum ersten Mal gezählt werden darf.
 */
export function markCourseViewedThisSession(courseId) {
  const key = String(courseId);
  if (countedInMemory.has(key)) return false;

  const seen = readSeenIds();
  if (seen && seen.includes(key)) {
    countedInMemory.add(key);
    return false;
  }

  countedInMemory.add(key);
  if (seen) writeSeenIds([...seen, key]);
  return true;
}

/**
 * Darf für diesen Kurs jetzt ein Detail-Aufruf gezählt werden?
 * Prüft Seite, Bot-Status und Sitzungs-Sperre (in dieser Reihenfolge, damit
 * Bots und Nicht-Detailseiten gar nichts im Browser-Speicher anlegen).
 */
export function shouldCountCourseDetailView(courseId, {
  pathname = (typeof window !== 'undefined' ? window.location.pathname : ''),
  nav = (typeof navigator !== 'undefined' ? navigator : null),
} = {}) {
  if (courseId === null || courseId === undefined || courseId === '') return false;
  if (!isCourseDetailPath(pathname)) return false;
  if (isLikelyBot(nav)) return false;
  return markCourseViewedThisSession(courseId);
}

/** Nur für Tests: Arbeitsspeicher-Sperre zurücksetzen. */
export function __resetCourseViewTrackingForTests() {
  countedInMemory.clear();
}
