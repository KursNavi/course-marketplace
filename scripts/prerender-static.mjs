#!/usr/bin/env node
/**
 * prerender-static.mjs
 *
 * Generates static HTML files for all known static routes at build time.
 * Each file is a copy of dist/index.html with route-specific <head> metadata:
 *   - <title>
 *   - <meta name="description">
 *   - <link rel="canonical">
 *   - og:title, og:description, og:url
 *
 * Vercel serves static files before applying the catch-all SPA rewrite, so
 * Google gets correct metadata on first fetch without needing JS rendering.
 *
 * Blog-Posts sind weiterhin NICHT prerendert — sie fallen auf dist/index.html
 * (die SPA) zurück.
 *
 * Themenwelten aus der Datenbank (theme_worlds / theme_world_scenarios) werden
 * ebenfalls prerendert, sobald VITE_THEME_WORLD_DB_ENABLED='true' ist — siehe
 * api/_lib/theme-world-prerender.js.
 *
 * Öffentliche Kursdetailseiten (/courses/…) und Anbieterprofile (/anbieter/…)
 * werden aus der Datenbank prerendert — siehe api/_lib/course-prerender.js.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { BEREICH_LANDING_CONFIG } from '../src/lib/bereichLandingConfig.js';
import { SIMPLE_TOPIC_CONTENT } from '../src/lib/segmentLandingConfig.js';
import { injectHeadMeta } from '../api/_lib/html-head.js';
import { isThemeWorldDbEnabledServer } from '../api/_lib/theme-world-takeover.js';
import {
  loadThemeWorldPrerenderRoutes,
  ThemeWorldPrerenderError,
} from '../api/_lib/theme-world-prerender.js';
import {
  CoursePrerenderError,
  isCoursePrerenderEnabled,
  isVercelBuild,
  loadCourseAndProviderPrerenderRoutes,
  readPublicSupabaseCredentials,
} from '../api/_lib/course-prerender.js';
import { buildActiveThemeWorldTopicKeys } from '../src/lib/themeWorldTakeover.js';
import { CAMPAIGN_LANDING_CONFIG } from '../src/lib/campaignLandingConfig.js';
import { TOPIC_HUB_PAGES } from '../src/lib/topicHubPages.js';
import {
  buildTeamEventLandingStaticHtml,
  TEAM_EVENT_LANDING_PATH,
  TEAM_EVENT_LANDING_SEO,
} from '../src/lib/teamEventLanding.js';
import { loadTeamEventLandingCourseLinks } from '../api/_lib/team-event-prerender.js';
import {
  buildCampCantonSeo,
  buildFeriencampsFaqJsonLd,
  buildFeriencampsStaticHtml,
  FERIENCAMPS_PATH,
  FERIENCAMPS_SEO,
  getCampCantonPath,
  LEGACY_FERIENCAMPS_THEMA_KEY,
} from '../src/lib/feriencamps.js';
import { buildFeriencampRouteData, loadCampCourses } from '../api/_lib/feriencamps-prerender.js';
import {
  KURS_ANBIETEN_SEO,
  buildKursAnbietenFaqJsonLd,
  buildKursAnbietenStaticHtml,
} from '../src/lib/kursAnbietenSeo.js';
import { COURSE_WISH_SEO, buildCourseWishStaticHtml } from '../src/lib/courseWish.js';
import {
  RATGEBER_SEO_CATEGORY_SLUGS,
  getRatgeberCategorySeo,
  getRatgeberRootSeo,
} from '../src/lib/ratgeberSeo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// PRERENDER_DIST_DIR überschreibt das Zielverzeichnis (nur für Tests genutzt).
const distDir = process.env.PRERENDER_DIST_DIR
  ? resolve(process.env.PRERENDER_DIST_DIR)
  : join(__dirname, '..', 'dist');
const BASE_URL = (process.env.VITE_SITE_URL || 'https://kursnavi.ch').replace(/\/$/, '');

// ─── Template ────────────────────────────────────────────────────────────────

let template;
try {
  template = readFileSync(join(distDir, 'index.html'), 'utf-8');
} catch {
  console.error('ERROR: dist/index.html not found. Run `vite build` first.');
  process.exit(1);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function generateHtml(path, title, description, {
  ogTitle,
  ogDescription,
  ogType,
  ogImage,
  ogImageAlt,
  robots,
  jsonLd,
  bodyHtml,
} = {}) {
  const html = injectHeadMeta(template, {
    canonical: `${BASE_URL}${path}`,
    title,
    description,
    robots,
    ogTitle,
    ogDescription,
    ogType,
    ogImage: ogImage || `${BASE_URL}/og-default.png`,
    ogImageAlt,
    jsonLd,
  });
  if (!bodyHtml) return html;
  // Sichtbarer Inhalt im ersten HTML. createRoot() ersetzt ihn beim Start.
  const ROOT = '<div id="root" class="notranslate"></div>';
  if (!html.includes(ROOT)) {
    throw new Error(`prerender: ${ROOT} nicht in dist/index.html gefunden — Seiteninhalt kann nicht eingefügt werden.`);
  }
  return html.replace(ROOT, `<div id="root" class="notranslate">${bodyHtml}</div>`);
}

/**
 * Ein einziger Supabase-Client für alle DB-gestützten Prerender-Quellen.
 *
 * Ausschliesslich das öffentliche Paar, das auch der Browser nutzt
 * (src/lib/supabase.js). Bewusst KEINE Fallback-Kette: URL und Key müssen aus
 * derselben Konfigurationsfamilie stammen, sonst entsteht ein «Invalid API
 * key». Service-Role-Rechte sind nicht nötig und wären schädlich — der
 * Prerender soll exakt die Inhalte sehen, die RLS auch einem anonymen Besucher
 * freigibt.
 */
let supabaseClient;
async function getPublicSupabaseClient(url, key) {
  if (supabaseClient) return supabaseClient;
  const { createClient } = await import('@supabase/supabase-js');
  supabaseClient = createClient(url, key);
  return supabaseClient;
}

/**
 * Lädt beim Build die publizierten DB-Themenwelten inklusive SEO-Feldern.
 *
 * Ist das Themenwelten-DB-System deaktiviert, wird gar nicht abgefragt und der
 * Build verhält sich exakt wie bisher (nur Legacy-Themenwelten).
 *
 * Ist es aktiviert, MUSS die Abfrage gelingen: eine still übersprungene Abfrage
 * würde einen Deploy ohne die statischen DB-Seiten erzeugen und damit den
 * bisher funktionierenden Production-Stand verschlechtern. Deshalb wird hier
 * bewusst geworfen — der Build scheitert, der alte Deploy bleibt online.
 *
 * @returns {Promise<{enabled: boolean, routes: Array, worlds: Array}>}
 */
async function loadDbThemeWorlds() {
  if (!isThemeWorldDbEnabledServer()) {
    return { enabled: false, routes: [], worlds: [] };
  }

  // Genau das öffentliche Paar, das auch der Browser nutzt (src/lib/supabase.js).
  // Bewusst KEINE Fallback-Kette: URL und Key müssen aus derselben
  // Konfigurationsfamilie stammen, sonst entsteht ein «Invalid API key».
  // Service-Role-Rechte sind nicht nötig — RLS gibt anonym genau die
  // publizierten Inhalte frei, die auch ein normaler Besucher sieht.
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_KEY;

  if (!url || !key) {
    const missing = [
      url ? null : 'VITE_SUPABASE_URL',
      key ? null : 'VITE_SUPABASE_KEY',
    ].filter(Boolean).join(' und ');
    throw new ThemeWorldPrerenderError(
      `VITE_THEME_WORLD_DB_ENABLED=true, aber im Build fehlt: ${missing}. ` +
        'Der Build wird abgebrochen, damit kein Deploy ohne die statischen Themenwelt-Seiten entsteht.'
    );
  }

  return loadThemeWorldPrerenderRoutes({
    supabase: await getPublicSupabaseClient(url, key),
    baseUrl: BASE_URL,
  });
}

/**
 * Lädt beim Build die öffentlichen Kurse und Anbieterprofile.
 *
 * FAIL-SAFE-REGELN (bewusst dokumentiert, siehe api/_lib/course-prerender.js):
 *
 *   VITE_COURSE_PRERENDER_ENABLED='false'
 *     → bewusst abgeschaltet. Keine DB-Abfrage, laute Meldung im Build-Log.
 *       Gilt auch auf Vercel: eine explizite Abschaltung ist eine Entscheidung,
 *       kein Konfigurationsunfall.
 *
 *   Genau EINE der beiden Variablen fehlt
 *     → Build-Abbruch, überall. Eine halbe Konfiguration ist immer ein Fehler
 *       und würde hunderte Seiten still ohne SEO-Daten deployen.
 *
 *   Beide öffentlichen Variablen fehlen — auf VERCEL
 *     → Build-Abbruch. Vercel setzt VERCEL/VERCEL_ENV automatisch, es braucht
 *       also keine zusätzliche Projektkonfiguration. Ein Deploy, der alle
 *       Kurs-/Anbieter-URLs wieder als generische SPA-Shell veröffentlicht,
 *       wäre eine stille SEO-Regression gegenüber dem Stand, der bereits
 *       online ist.
 *
 *   Beide öffentlichen Variablen fehlen — LOKAL oder in CI
 *     → übersprungen mit lauter Warnung, damit `npm run build` und die
 *       GitHub-CI ohne Datenbank weiterhin funktionieren. Dort gibt es keine
 *       DB-Inhalte zu verlieren. VITE_COURSE_PRERENDER_REQUIRED='true' bleibt
 *       als manuelles Override für andere Build-Umgebungen erhalten.
 *
 *   Systemischer DB-Fehler (Kurse, Kategorien, Termine, Profile)
 *     → Build-Abbruch. Ein scheinbar erfolgreicher Deploy mit generischer
 *       SPA-Shell für alle Kurs-/Anbieter-URLs wäre schlechter als der bisher
 *       online stehende Stand.
 *
 *   Ein einzelner ungültiger Datensatz (keine ID, kein Titel/Name, kein
 *   gültiger Slug, unerwartetes Pfadformat)
 *     → Warnung, Datensatz wird übersprungen. Es entsteht dann garantiert keine
 *       falsche URL und keine SEO-Seite mit erfundenen Werten.
 *
 * @returns {Promise<{enabled: boolean, courseRoutes: Array, providerRoutes: Array, categoryLocationRoutes: Array}>}
 */
async function loadCourseAndProviderRoutes() {
  const empty = { enabled: false, courseRoutes: [], providerRoutes: [], categoryLocationRoutes: [] };

  if (!isCoursePrerenderEnabled()) {
    console.warn(
      '  ! VITE_COURSE_PRERENDER_ENABLED=false — Kurs- und Anbieterseiten werden NICHT ' +
        'prerendert. Ihr erstes HTML bleibt die generische SPA-Shell.'
    );
    return empty;
  }

  const { url, key, missing } = readPublicSupabaseCredentials();

  if (missing.length === 1) {
    // Nur Variablennamen, nie Werte.
    throw new CoursePrerenderError(
      `Die öffentliche Supabase-Konfiguration ist unvollständig — es fehlt: ${missing[0]}. ` +
        'URL und Key müssen aus derselben Konfigurationsfamilie stammen. Der Build wird ' +
        'abgebrochen, damit keine Kurs-/Anbieterseiten ohne SEO-Daten deployen.'
    );
  }

  if (missing.length === 2) {
    if (isVercelBuild()) {
      throw new CoursePrerenderError(
        'Vercel-Build erkannt, aber im Build fehlen VITE_SUPABASE_URL und VITE_SUPABASE_KEY. ' +
          'Der Build wird abgebrochen, damit kein Deploy entsteht, der alle Kurs- und ' +
          'Anbieter-URLs wieder als generische SPA-Shell ausliefert. ' +
          'Bewusst abschalten lässt sich der Prerender mit VITE_COURSE_PRERENDER_ENABLED=false.'
      );
    }
    if (process.env.VITE_COURSE_PRERENDER_REQUIRED === 'true') {
      throw new CoursePrerenderError(
        'VITE_COURSE_PRERENDER_REQUIRED=true, aber im Build fehlen VITE_SUPABASE_URL und ' +
          'VITE_SUPABASE_KEY. Der Build wird abgebrochen, damit kein Deploy ohne die ' +
          'statischen Kurs- und Anbieterseiten entsteht.'
      );
    }
    console.warn(
      '  ! VITE_SUPABASE_URL und VITE_SUPABASE_KEY fehlen — Kurs- und Anbieterseiten werden ' +
        'NICHT prerendert. Das ist nur für lokale Builds und CI ohne Datenbank gedacht; ein ' +
        'Vercel-Build bricht in dieser Lage ab.'
    );
    return empty;
  }

  return loadCourseAndProviderPrerenderRoutes({
    supabase: await getPublicSupabaseClient(url, key),
    baseUrl: BASE_URL,
  });
}

let count = 0;
const writtenPaths = new Set();

function writeRoute(path, title, description, options) {
  const html = generateHtml(path, title, description, options);
  // e.g. /ratgeber/beruflich/finanzierung → dist/ratgeber/beruflich/finanzierung/index.html
  const segments = path.replace(/^\//, '').split('/').filter(Boolean);
  const outDir = join(distDir, ...segments);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), html, 'utf-8');
  writtenPaths.add(path);
  count++;
  console.log(`  ✓ ${path}`);
}

// ─── Static pages ─────────────────────────────────────────────────────────────

const STATIC_PAGES = [
  {
    path: '/about',
    title: 'Über uns | KursNavi',
    description: 'Erfahre mehr über KursNavi, die schweizweite Plattform für Kurse und Weiterbildungen. Unsere Mission, Werte und das Team dahinter.',
  },
  {
    path: '/how-it-works',
    title: 'So funktioniert KursNavi',
    description: 'Schritt-für-Schritt erklärt: So findest und buchst du Kurse auf KursNavi – oder stellst deine Kurse als Anbieter ein.',
  },
  {
    path: '/contact',
    title: 'Kontakt | KursNavi',
    description: 'Schreib uns – wir helfen dir bei Fragen zu Kursen, Buchungen oder deinem Anbieter-Account auf KursNavi.',
  },
  {
    path: '/search',
    title: 'Kurssuche Schweiz | KursNavi',
    description: 'Finde deinen Kurs in der Schweiz: Weiterbildung, Hobbykurse, Kinderkurse und mehr. Vergleiche Angebote und buche direkt.',
  },
  {
    path: '/blog',
    title: 'KursNavi Magazin – Tipps & Inspiration für Weiterbildung',
    description: 'Ratgeber, Trends und Praxiswissen rund um Kurse und Weiterbildungen in der Schweiz.',
  },
  {
    path: '/anbieter',
    title: 'Kursanbieter in der Schweiz | KursNavi',
    description: 'Entdecke geprüfte Kursanbieter und Bildungsinstitutionen in der Schweiz. Finde den passenden Anbieter für deine Weiterbildung.',
  },
  {
    path: '/teacher-hub',
    title: 'Kurse anbieten auf KursNavi | Für Kursanbieter',
    description: 'Mehr Teilnehmer für Ihre Kurse: kostenlos starten, Anfragen ohne Provision erhalten und Direktbuchung optional aktivieren.',
  },
  {
    path: '/private',
    title: 'Privatkurse und Hobbykurse in der Schweiz finden | KursNavi',
    description: 'Entdecke Kurse für Freizeit und persönliche Interessen: von Yoga und Musik bis zu Kreativkursen. Vergleiche Angebote in deiner Region oder online.',
  },
  {
    path: '/professional',
    title: 'Berufliche Weiterbildung & Kurse Schweiz | KursNavi',
    description: 'Finde Weiterbildungen, Ausbildungen und Zertifikatskurse für deine Karriere in der Schweiz. Vergleiche Angebote von geprüften Anbietern und melde dich an.',
  },
  {
    path: '/children',
    title: 'Kinderkurse, Jugendkurse & schulisches Lernen | KursNavi',
    description: 'Finde Freizeitkurse und Ferienangebote für Kinder und Jugendliche sowie Nachhilfe, Lerncoaching und Prüfungsvorbereitung in der Schweiz.',
  },
  {
    path: '/agb',
    title: 'Allgemeine Geschäftsbedingungen | KursNavi',
    description: 'Allgemeine Geschäftsbedingungen der KursNavi GmbH.',
  },
  {
    path: '/datenschutz',
    title: 'Datenschutzerklärung | KursNavi',
    description: 'Informationen zum Datenschutz und zur Datenverarbeitung bei KursNavi.',
  },
  {
    path: '/impressum',
    title: 'Impressum | KursNavi',
    description: 'Impressum und rechtliche Informationen zu KursNavi.',
  },
  {
    path: '/vertrauen-sicherheit',
    title: 'Vertrauen & Sicherheit | KursNavi',
    description: 'So schützt KursNavi deine Daten und deine Buchungen – Informationen zu Datenschutz, Zahlungssicherheit und vertrauenswürdigen Kursanbietern.',
  },
  {
    path: '/widerruf-storno',
    title: 'Widerruf & Stornierung | KursNavi',
    description: 'Deine Rechte bei Widerruf und Stornierung von Kursbuchungen auf KursNavi – Fristen, Voraussetzungen und das Verfahren im Überblick.',
  },
];

// ─── Ratgeber data ───────────────────────────────────────────────────────────
// Cluster und Artikel sind hier hardcodiert (spiegeln api/sitemap.js +
// ratgeberStructure.js), um lucide-react nicht in einen Node.js-Kontext zu
// ziehen.
//
// Hub-Metadaten (/ratgeber und die drei Kategorieseiten) stehen bewusst NICHT
// hier, sondern in src/lib/ratgeberSeo.js — derselben Quelle, aus der auch
// RatgeberHubView nach der Hydration liest. Zwei getrennt gepflegte Sätze
// waren genau die Ursache der widersprüchlichen Head-Tags.

const RATGEBER_CLUSTERS = {
  beruflich: [
    { slug: 'finanzierung', label: 'Finanzierung & Förderung', description: 'Alles rund um Kosten, Förderungen und Finanzierungsmöglichkeiten für deine Weiterbildung.' },
    { slug: 'karriere', label: 'Karriere & Orientierung', description: 'Standortbestimmung, Spezialisierung und Karriereschritte für Berufsleute in der Schweiz.' },
    { slug: 'future-skills', label: 'Future Skills & Digitalisierung', description: 'AI-Literacy, Green Skills, New Work: Kompetenzen für die Arbeitswelt von morgen.' },
    { slug: 'bildungssystem', label: 'Schweizer Bildungssystem', description: 'Überblick über das Schweizer Bildungssystem, höhere Berufsbildung, CAS/DAS/MAS und mehr.' },
  ],
  'privat-hobby': [
    { slug: 'inspiration', label: 'Inspiration & Ideenfindung', description: 'Hobby finden, Workshop vs. Kurs, Micro-Hobbies: Entdecke neue Leidenschaften.' },
    { slug: 'qualitaet', label: 'Qualität & Sicherheit', description: 'Wie du gute Kursanbieter erkennst, Red Flags vermeidest und deine Rechte kennst.' },
    { slug: 'lebensphasen', label: 'Kurse in jeder Lebensphase', description: 'Hobbykurse für Senioren, Studierende, Neu-in-der-Stadt und mehr.' },
    { slug: 'kosten-nutzen', label: 'Kosten & Nutzen', description: 'Hobby-Vollkosten, Ausrüstung mieten vs. kaufen, günstige Alternativen für dein Freizeitbudget.' },
  ],
  kinder: [
    { slug: 'sicherheit', label: 'Sicherheit & Recht', description: 'Aufsichtspflicht, Kinderschutz, Datenschutz und Versicherung bei Kinderkursen in der Schweiz.' },
    { slug: 'interessen', label: 'Interessen & Motivation', description: 'Wie du die Interessen deines Kindes findest und intrinsische Motivation förderst.' },
    { slug: 'finanzen-kinder', label: 'Kosten & Förderung', description: 'Kulturlegi, Steuertipps, Geschwisterrabatte und Förderprogramme für Kinderkurse.' },
    { slug: 'familienalltag', label: 'Familienalltag & Organisation', description: 'Zeitmanagement, Mental Load, Ferienplanung und Kursorganisation für Eltern.' },
  ],
};

const RATGEBER_ARTICLES = {
  'beruflich/finanzierung': [
    { slug: 'vollkostenrechnung-weiterbildung', title: 'Vollkostenrechnung Weiterbildung: So planst Du Dein Budget', teaser: 'Eine Anleitung zur Erfassung aller Kostenfaktoren einschliesslich Material, Reisekosten und potenziellen Verdienstausfällen.' },
    { slug: 'bundesbeitraege-50-prozent', title: 'Bundesbeiträge für Weiterbildung: bis zu 50% Förderung', teaser: 'Übersicht zu eidgenössischen Fördergeldern für Weiterbildungen – wer anspruchsberechtigt ist und wie man sich bewirbt.' },
    { slug: 'kantonale-stipendien-vergleich', title: 'Kantonale Stipendien in der Schweiz: Schweizweiter Vergleich', teaser: 'Ein Überblick über kantonale Stipendien und Studiendarlehen für Weiterbildungen in der Schweiz.' },
    { slug: 'weiterbildungsvereinbarungen', title: 'Weiterbildungsvereinbarungen mit dem Arbeitgeber', teaser: 'Was du bei Weiterbildungsvereinbarungen mit deinem Arbeitgeber beachten solltest – und wann sie bindend sind.' },
    { slug: 'steuer-hack-weiterbildung', title: 'Weiterbildungskosten von der Steuer abziehen', teaser: 'Welche Weiterbildungskosten in der Schweiz steuerlich absetzbar sind – und worauf du achten musst.' },
    { slug: 'alternative-finanzierungswege', title: 'Alternative Finanzierungswege für Weiterbildung', teaser: 'Crowdfunding, Stipendien von Stiftungen, Bildungskredite: Alle Alternativen zur klassischen Weiterbildungsfinanzierung.' },
  ],
  'beruflich/karriere': [
    { slug: 'berufliche-standortbestimmung', title: 'Berufliche Standortbestimmung: Wo stehst Du?', teaser: 'Eine Anleitung zur persönlichen Standortbestimmung für Berufsleute – Stärken, Werte und Karriereziele definieren.' },
    { slug: 'spezialisierung-vs-generalisierung', title: 'Spezialisierung vs. Generalisierung: Was zahlt sich aus?', teaser: 'Wann es sich lohnt, sich zu spezialisieren, und wann ein breites Profil mehr Chancen bietet.' },
    { slug: 'linkedin-optimierung', title: 'LinkedIn-Profil optimieren für Weiterbildungsabsolventen', teaser: 'Wie du dein LinkedIn-Profil nach einer Weiterbildung optimal aufwertest und neue Chancen nutzt.' },
    { slug: 'gehaltsverhandlung-nach-kurs', title: 'Gehaltsverhandlung nach einer Weiterbildung', teaser: 'Tipps und Strategien für erfolgreiche Gehaltsverhandlungen nach dem Abschluss einer Weiterbildung.' },
    { slug: 'quereinstieg-40-plus', title: 'Quereinstieg mit 40+: Neue Karriere im besten Alter', teaser: 'Wie du auch nach dem 40. Lebensjahr erfolgreich in einen neuen Beruf wechselst.' },
    { slug: 'soft-skills-karriere-turbo', title: 'Soft Skills als Karriere-Turbo', teaser: 'Welche Soft Skills in der Schweizer Arbeitswelt besonders gefragt sind und wie du sie gezielt entwickelst.' },
  ],
  'beruflich/future-skills': [
    { slug: 'ai-literacy-arbeitsplatz', title: 'AI-Literacy am Arbeitsplatz: Was du wissen musst', teaser: 'Grundlagenwissen zu künstlicher Intelligenz für Berufsleute – keine Programmierkenntnisse erforderlich.' },
    { slug: 'green-skills', title: 'Green Skills: Zukunftskompetenzen für die Energiewende', teaser: 'Welche Nachhaltigkeitskompetenzen in der Arbeitswelt zunehmend gefragt sind.' },
    { slug: 'new-work-hybride-fuehrung', title: 'New Work & hybride Führung: Führen auf Distanz', teaser: 'Wie Führungskräfte hybride Teams erfolgreich leiten und motivieren.' },
    { slug: 'micro-credentials', title: 'Micro-Credentials: Kleine Zertifikate, grosse Wirkung', teaser: 'Was Micro-Credentials sind, welche anerkannt werden und wie sie deine Karriere voranbringen.' },
    { slug: 'digital-literacy-generationen', title: 'Digital Literacy für alle Generationen', teaser: 'Digitale Grundkompetenzen für Berufsleute verschiedener Altersgruppen – praxisorientiert erklärt.' },
    { slug: 'adaptive-skills', title: 'Adaptive Skills: Flexibilität als Kernkompetenz', teaser: 'Warum Anpassungsfähigkeit zur wichtigsten beruflichen Kompetenz wird und wie du sie entwickelst.' },
  ],
  'beruflich/bildungssystem': [
    { slug: 'schweizer-bildungssystem-ueberblick', title: 'Das Schweizer Bildungssystem: Ein Überblick', teaser: 'Vom Grundschule bis zur Hochschule: Wie das Schweizer Bildungssystem aufgebaut ist.' },
    { slug: 'hoehere-berufsbildung-vs-hochschule', title: 'Höhere Berufsbildung vs. Hochschule: Was passt zu dir?', teaser: 'Die Unterschiede zwischen höherer Berufsbildung (HF, eidg. FA/BP) und Hochschulstudium in der Schweiz.' },
    { slug: 'professional-bachelor-master', title: 'Professional Bachelor und Master in der Schweiz', teaser: 'Was Professional Bachelor- und Master-Titel bedeuten und wie sie sich von klassischen Hochschultiteln unterscheiden.' },
    { slug: 'qualitaetslabels-eduqua', title: 'Qualitätslabels: eduQua und weitere Zertifizierungen', teaser: 'Welche Qualitätslabels für Bildungsanbieter in der Schweiz relevant sind und was sie bedeuten.' },
    { slug: 'ects-punkte-cas-das-mas', title: 'ECTS-Punkte, CAS, DAS, MAS: Alles erklärt', teaser: 'Was ECTS-Punkte sind und was sich hinter den Abkürzungen CAS, DAS und MAS verbirgt.' },
    { slug: 'anerkennung-auslaendischer-diplome', title: 'Anerkennung ausländischer Diplome in der Schweiz', teaser: 'Wie ausländische Bildungsabschlüsse in der Schweiz anerkannt werden – Ablauf und zuständige Stellen.' },
  ],
  'privat-hobby/inspiration': [
    { slug: 'hobby-finden-selbstanalyse', title: 'Hobby finden: Eine Anleitung zur Selbstanalyse', teaser: 'Wie du durch gezielte Selbstreflexion das richtige Hobby für dich findest.' },
    { slug: 'workshop-vs-kurs', title: 'Workshop vs. Kurs: Was ist der Unterschied?', teaser: 'Wann ein Workshop und wann ein Kurs die bessere Wahl ist – ein klarer Vergleich.' },
    { slug: 'micro-hobbies', title: 'Micro-Hobbies: Grosse Freude auf kleinstem Raum', teaser: 'Hobbys, die wenig Zeit, Platz und Budget brauchen – aber viel Freude machen.' },
    { slug: 'zurueck-zum-kindheitstraum', title: 'Zurück zum Kindheitstraum: Alte Hobbys neu entdecken', teaser: 'Warum es sich lohnt, vergessene Kindheitsleidenschaften neu zu entfachen.' },
    { slug: 'hobby-hopping', title: 'Hobby-Hopping: Fluch oder Segen?', teaser: 'Was es bedeutet, häufig das Hobby zu wechseln – und wann das völlig okay ist.' },
    { slug: 'flow-zustand-stressabbau', title: 'Flow-Zustand und Stressabbau durch Hobbys', teaser: 'Wie Hobbys helfen, in den Flow-Zustand zu kommen und Stress effektiv abzubauen.' },
  ],
  'privat-hobby/qualitaet': [
    { slug: 'qualitaetscheck-kursanbieter', title: 'Qualitätscheck: So erkennst du gute Kursanbieter', teaser: 'Kriterien und Checkliste für die Beurteilung von Kursanbietern und Bildungsinstitutionen.' },
    { slug: 'red-flags-hobbykurse', title: 'Red Flags bei Hobbykursen: Worauf du achten solltest', teaser: 'Warnzeichen, die auf unseriöse Kursanbieter oder schlechte Kursqualität hindeuten.' },
    { slug: 'kursbeschreibungen-richtig-lesen', title: 'Kursbeschreibungen richtig lesen und verstehen', teaser: 'Was du bei Kursbeschreibungen beachten musst – und wie du zwischen Werbetext und echtem Inhalt unterscheidest.' },
    { slug: 'offline-vs-online', title: 'Offline vs. Online-Kurse: Was passt zu dir?', teaser: 'Die Vor- und Nachteile von Online- und Präsenzkursen – und wie du die richtige Wahl triffst.' },
    { slug: 'storno-ruecktritt-rechte', title: 'Storno & Rücktritt: Deine Rechte bei Kursbuchungen', teaser: 'Was bei Stornierungen und Rücktritten von Kursbuchungen in der Schweiz gilt.' },
    { slug: 'bewertungen-kontext', title: 'Kursbewertungen richtig einschätzen', teaser: 'Wie du Online-Bewertungen von Kursen und Anbietern kritisch liest und im Kontext bewertest.' },
  ],
  'privat-hobby/lebensphasen': [
    { slug: 'hobbys-senioren', title: 'Hobbys und Kurse für Senioren in der Schweiz', teaser: 'Aktive Freizeitgestaltung im Alter: Kursangebote und Hobbys speziell für Seniorinnen und Senioren.' },
    { slug: 'neu-in-der-stadt', title: 'Neu in der Stadt: Mit Kursen Anschluss finden', teaser: 'Wie Hobbykurse helfen, nach einem Umzug schnell neue Kontakte zu knüpfen.' },
    { slug: 'hobbykurse-date-idee', title: 'Hobbykurs als Date-Idee: Zusammen Neues entdecken', teaser: 'Warum gemeinsame Kurse die perfekte Alternative zum klassischen Restaurantdate sind.' },
    { slug: 'kurse-alleine-besuchen', title: 'Kurse alleine besuchen: So klappt es entspannt', teaser: 'Tipps für Kursbesuche ohne Begleitung – warum das viel angenehmer ist als gedacht.' },
    { slug: 'hobbys-studierende', title: 'Hobbys für Studierende: Ausgleich neben dem Studium', teaser: 'Wie Studierende trotz knappem Budget und wenig Zeit sinnvolle Hobbys pflegen können.' },
    { slug: 'introvertiert-hobbys-alleine', title: 'Hobbys für Introvertierte: Genuss ohne Trubel', teaser: 'Kurs- und Hobbyempfehlungen für Menschen, die Ruhe und kleine Gruppen bevorzugen.' },
  ],
  'privat-hobby/kosten-nutzen': [
    { slug: 'hobby-vollkosten-modell', title: 'Das Hobby-Vollkosten-Modell: Was dein Hobby wirklich kostet', teaser: 'Wie du alle versteckten Kosten eines Hobbys realistisch berechnest.' },
    { slug: 'ausruestung-mieten-statt-kaufen', title: 'Ausrüstung mieten statt kaufen: Wann es sich lohnt', teaser: 'Wann es günstiger ist, Kursausrüstung zu mieten – und wann du besser kaufst.' },
    { slug: 'krankenkassenbeitraege-kurse', title: 'Krankenkasse zahlt für Kurse: Was wirklich gilt', teaser: 'Welche Kurs- und Bewegungsangebote Krankenkassen in der Schweiz tatsächlich bezuschussen.' },
    { slug: '50-30-20-freizeitplanung', title: '50-30-20 für die Freizeitplanung', teaser: 'Die 50-30-20-Budgetregel auf Hobbys und Freizeitaktivitäten angewendet.' },
    { slug: 'minimum-viable-gear', title: 'Minimum Viable Gear: Mit wenig Equipment starten', teaser: 'Wie du mit minimalem Equipment in ein neues Hobby einsteigst – ohne teure Fehlinvestitionen.' },
    { slug: 'guenstige-alternativen', title: 'Günstige Alternativen für teure Hobbys', teaser: 'Kreative Wege, kostspielige Hobbys günstiger zu gestalten oder gleichwertige Alternativen zu finden.' },
  ],
  'kinder/sicherheit': [
    { slug: 'aufsichtspflicht-schweiz', title: 'Aufsichtspflicht bei Kinderkursen: Was Eltern wissen müssen', teaser: 'Rechtliche Grundlagen zur Aufsichtspflicht bei Kursen und Aktivitäten für Kinder in der Schweiz.' },
    { slug: 'kinderschutz-safeguarding', title: 'Kinderschutz im Kursbereich: Safeguarding erklärt', teaser: 'Was Kinderschutz (Safeguarding) bei Sportvereinen und Kursen bedeutet und was du als Elternteil prüfen solltest.' },
    { slug: 'erste-hilfe-notfallplaene', title: 'Erste Hilfe und Notfallpläne bei Kinderkursen', teaser: 'Welche Erste-Hilfe-Standards und Notfallpläne du von Kursanbietern für Kinder erwarten kannst.' },
    { slug: 'sicherheit-kursraum-checkliste', title: 'Checkliste: Ist der Kursraum kindersicher?', teaser: 'Worauf du bei der Besichtigung von Kursräumen für Kinder achten solltest.' },
    { slug: 'datenschutz-fotos-videos', title: 'Datenschutz: Fotos und Videos von Kindern im Kurs', teaser: 'Was bei der Verwendung von Fotos und Videos von Kindern in Kursen aus datenschutzrechtlicher Sicht gilt.' },
    { slug: 'versicherungsschutz-kindersport', title: 'Versicherungsschutz beim Kindersport', teaser: 'Welche Versicherungen beim Kindersport und bei Kinderkursen wichtig sind.' },
  ],
  'kinder/interessen': [
    { slug: 'interessen-check-kind', title: 'Interessen-Check: Was interessiert mein Kind wirklich?', teaser: 'Methoden und Fragen, um die echten Interessen deines Kindes zu entdecken.' },
    { slug: 'motivation-ohne-zwang', title: 'Kinder für Kurse begeistern ohne Druck', teaser: 'Wie du Kinder für Aktivitäten motivierst, ohne Druck und Zwang auszuüben.' },
    { slug: 'hobby-wechsel-aufgeben', title: 'Wenn Kinder das Hobby wechseln wollen: Wie reagieren?', teaser: 'Wann es sinnvoll ist, ein Kind zum Weitermachen zu ermutigen – und wann Aufhören okay ist.' },
    { slug: 'peer-group-einfluss', title: 'Peer-Group-Einfluss auf Hobbywahl von Kindern', teaser: 'Wie Gleichaltrige die Hobbyentscheidungen von Kindern beeinflussen und wie Eltern damit umgehen.' },
    { slug: 'schnupperstunden-probieren', title: 'Schnupperstunden: Zuerst ausprobieren, dann entscheiden', teaser: 'Warum Schnupperstunden vor der Kursanmeldung so wichtig sind und wie du sie nutzt.' },
    { slug: 'intrinsische-motivation', title: 'Intrinsische Motivation bei Kindern fördern', teaser: 'Wie Eltern intrinsische Motivation bei Kindern im Freizeitbereich stärken können.' },
  ],
  'kinder/finanzen-kinder': [
    { slug: 'kulturlegi-schweiz', title: 'Kulturlegi Schweiz: Vergünstigungen für Familien', teaser: 'Was die Kulturlegi ist, wer sie beantragen kann und welche Vergünstigungen sie bietet.' },
    { slug: 'steuertipp-kinderbetreuungskosten', title: 'Kinderbetreuungskosten von der Steuer abziehen', teaser: 'Welche Kinderbetreuungskosten in der Schweiz steuerlich absetzbar sind.' },
    { slug: 'budgetplanung-kinderkurse', title: 'Budget für Kinderkurse planen', teaser: 'Wie Familien das Kursbudget für Kinder realistisch planen und unnötige Kosten vermeiden.' },
    { slug: 'geschwisterrabatte-paketpreise', title: 'Geschwisterrabatte und Paketpreise bei Kinderkursen', teaser: 'Wie du bei mehreren Kindern von Geschwisterrabatten und Paketangeboten profitierst.' },
    { slug: 'stiftungen-kantonale-programme', title: 'Stiftungen und kantonale Förderprogramme für Kinder', teaser: 'Finanzielle Unterstützung für Kinderkurse: Stiftungen, kantonale Programme und Sozialtarife.' },
    { slug: 'ausruestung-mieten-kinder', title: 'Kinderausrüstung mieten statt kaufen', teaser: 'Warum es bei Kindern oft sinnvoll ist, Kursausrüstung zu mieten statt zu kaufen.' },
  ],
  'kinder/familienalltag': [
    { slug: 'zeitmanagement-eltern', title: 'Zeitmanagement für Eltern: Kinderkurse ohne Stress', teaser: 'Praktische Tipps für Eltern, um Kinderkurse und Freizeitaktivitäten stressfrei zu organisieren.' },
    { slug: 'mental-load-buchungssysteme', title: 'Mental Load und Buchungssysteme: Wer bucht die Kurse?', teaser: 'Wie Familien die Organisation von Kinderkursen gerechter aufteilen können.' },
    { slug: 'angst-vor-neuem', title: 'Wenn Kinder Angst vor neuen Kursen haben', teaser: 'Wie du dein Kind bei Trennungsangst und Schüchternheit vor neuen Aktivitäten begleitest.' },
    { slug: 'hausaufgaben-vs-hobby', title: 'Hausaufgaben vs. Hobby: Die richtige Balance finden', teaser: 'Wie Familien die Balance zwischen schulischen Pflichten und Freizeitaktivitäten finden.' },
    { slug: 'mobbingpraevention-kurse', title: 'Mobbing-Prävention durch Kurs-Aktivitäten', teaser: 'Wie Sportkurse und Gemeinschaftsaktivitäten zur Mobbingprävention bei Kindern beitragen.' },
    { slug: 'ferienplanung-betreuungsluecken', title: 'Ferienplanung: Betreuungslücken mit Kursen schliessen', teaser: 'Wie Eltern die Ferienbetreuung ihrer Kinder mit Ferienkursen und -lagern sinnvoll organisieren.' },
  ],
};

// ─── Main ────────────────────────────────────────────────────────────────────

console.log(`\nPrerendering static routes → ${distDir}\n`);

// Static pages
for (const { path, title, description } of STATIC_PAGES) {
  writeRoute(path, title, description);
}

// Kurs-in-a-Box-Landingpage /kurs-anbieten: nur mit Schalter (ohne Schalter
// ist die Seite eine unbekannte Seite und darf kein eigenes HTML haben).
// Erstes HTML mit Title, Description, Canonical, index/follow, FAQPage und
// sichtbarem Text.
if (String(process.env.VITE_ENABLE_KURS_IN_A_BOX ?? '').trim() === 'true') {
  writeRoute(KURS_ANBIETEN_SEO.path, KURS_ANBIETEN_SEO.title, KURS_ANBIETEN_SEO.description, {
    robots: KURS_ANBIETEN_SEO.robots,
    jsonLd: [buildKursAnbietenFaqJsonLd()],
    bodyHtml: buildKursAnbietenStaticHtml(),
  });
  // «Kurs wünschen»: eigenes erstes HTML (Title, Description, Canonical, index/follow).
  writeRoute(COURSE_WISH_SEO.path, COURSE_WISH_SEO.title, COURSE_WISH_SEO.description, {
    robots: COURSE_WISH_SEO.robots,
    bodyHtml: buildCourseWishStaticHtml(),
  });
}

// Themen-Übersichten /courses/kunst und /courses/kreativitaet: eigenes erstes
// HTML mit Self-Canonical (vorher lieferte Vercel die generische SPA-Shell,
// und die Suche setzte das Canonical auf /search).
for (const hub of Object.values(TOPIC_HUB_PAGES)) {
  writeRoute(hub.path, hub.title, hub.description);
}

// Kampagnenrouten erhalten ein eigenes erstes HTML mit Canonical und noindex.
// Die Kurskarten werden nach der Hydration aus der öffentlichen Kursliste geladen.
for (const [slug, config] of Object.entries(CAMPAIGN_LANDING_CONFIG)) {
  writeRoute(`/kampagne/${slug}`, `${config.title} | KursNavi`, config.subtitle, {
    robots: 'noindex,follow',
  });
}

/**
 * Schreibt eine Ratgeber-Hub-Seite aus der gemeinsamen SEO-Quelle.
 *
 * Alle Felder stammen aus src/lib/ratgeberSeo.js, damit das erste HTML exakt
 * das enthält, was RatgeberHubView nach der Hydration in dieselben Tags
 * schreibt.
 */
function writeRatgeberHubRoute(seo) {
  writeRoute(seo.path, seo.title, seo.description, {
    ogTitle: seo.ogTitle,
    ogDescription: seo.ogDescription,
    ogType: seo.ogType,
    ogImage: seo.ogImage,
  });
}

// Ratgeber hub
writeRatgeberHubRoute(getRatgeberRootSeo(BASE_URL));

// Ratgeber categories → clusters → articles
for (const categorySlug of RATGEBER_SEO_CATEGORY_SLUGS) {
  writeRatgeberHubRoute(getRatgeberCategorySeo(categorySlug, BASE_URL));

  for (const cluster of (RATGEBER_CLUSTERS[categorySlug] || [])) {
    writeRoute(
      `/ratgeber/${categorySlug}/${cluster.slug}`,
      `${cluster.label} – Ratgeber | KursNavi`,
      cluster.description
    );

    for (const article of (RATGEBER_ARTICLES[`${categorySlug}/${cluster.slug}`] || [])) {
      writeRoute(
        `/ratgeber/${categorySlug}/${cluster.slug}/${article.slug}`,
        `${article.title} | KursNavi Ratgeber`,
        article.teaser
      );
    }
  }
}

// ─── Bereich landing pages + szenario articles ───────────────────────────────
// Zwei Quellen:
//   A) DB-Themenwelten (nur wenn VITE_THEME_WORLD_DB_ENABLED='true')
//   B) Legacy-Konfiguration BEREICH_LANDING_CONFIG (flagunabhängig)
//
// Kollisionsregel — identisch zur Laufzeit (themeWorldFeatureFlag.js):
//   - URL existiert nur in der DB          → DB-Daten (bisher fehlte die Datei)
//   - URL existiert in der Legacy-Config   → DB-Daten nur, wenn der Key in
//     VITE_THEME_WORLD_PILOT_KEYS steht (dann liefert auch die hydratisierte
//     Seite DB-Inhalte aus). Sonst gewinnt die Legacy-Config wie bisher.

const legacyBereichPaths = new Set();
for (const bereich of Object.values(BEREICH_LANDING_CONFIG)) {
  const bereichPath = `/bereich/${bereich.segment}/${bereich.slug}`;
  legacyBereichPaths.add(bereichPath);
  for (const szenario of (bereich.scenarios || [])) {
    legacyBereichPaths.add(`${bereichPath}/${szenario.slug}`);
  }
}

const pilotKeys = new Set(
  (process.env.VITE_THEME_WORLD_PILOT_KEYS || '')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
);

const dbThemeWorlds = await loadDbThemeWorlds();

if (dbThemeWorlds.enabled) {
  let dbCount = 0;
  for (const route of dbThemeWorlds.routes) {
    const legacyWins =
      legacyBereichPaths.has(route.path) &&
      !pilotKeys.has(String(route.themeWorldKey || '').toLowerCase());
    if (legacyWins) continue;

    writeRoute(route.path, route.title, route.description, {
      ogImage: route.ogImage,
      ogImageAlt: route.ogImageAlt,
      jsonLd: route.jsonLd,
    });
    dbCount++;
  }
  console.log(`  → ${dbCount} Themenwelt-Seite(n) aus der Datenbank prerendert.`);
}

for (const bereich of Object.values(BEREICH_LANDING_CONFIG)) {
  const bereichPath = `/bereich/${bereich.segment}/${bereich.slug}`;
  if (!writtenPaths.has(bereichPath)) {
    writeRoute(
      bereichPath,
      bereich.metaTitle || `${bereich.title.de} | KursNavi`,
      bereich.metaDescription || bereich.subtitle.de
    );
  }

  for (const szenario of (bereich.scenarios || [])) {
    const szenarioPath = `${bereichPath}/${szenario.slug}`;
    if (writtenPaths.has(szenarioPath)) continue;
    writeRoute(
      szenarioPath,
      `${szenario.label.de} – ${bereich.title.de} | KursNavi`,
      szenario.text.de
    );
  }
}

// ─── Thema landing pages ──────────────────────────────────────────────────────
// Themen, die von einer öffentlich aktiven Themenwelt übernommen wurden, bekommen
// bewusst KEINE statische Datei. Vercel prüft das Dateisystem vor den Rewrites —
// ohne Datei greift der Rewrite auf /api/thema-redirect, der dauerhaft (308) auf
// /bereich/{segment}/{slug} weiterleitet. Alle übrigen /thema/-Seiten bleiben
// unverändert statisch und kosten keinen Funktionsaufruf.
//
// Wird eine Themenwelt wieder deaktiviert, entsteht die statische Datei beim
// nächsten Build automatisch wieder — der Fallback-Content in
// SIMPLE_TOPIC_CONTENT muss nie gelöscht werden.

// Dieselbe Datengrundlage wie oben — keine zweite Abfrage. Ohne aktiviertes
// DB-System bleibt es bei den Legacy-Themenwelten.
const takenOverTopics = buildActiveThemeWorldTopicKeys({
  dbEnabled: dbThemeWorlds.enabled,
  publishedDbWorlds: dbThemeWorlds.worlds,
});

let skipped = 0;
for (const [key, config] of Object.entries(SIMPLE_TOPIC_CONTENT)) {
  if (takenOverTopics.has(key)) {
    skipped++;
    console.log(`  → ${'/thema/' + key} übersprungen (Themenwelt /bereich/${key} aktiv)`);
    continue;
  }
  // 301 auf /feriencamps (vercel.json) — keine eigene Datei.
  if (key === LEGACY_FERIENCAMPS_THEMA_KEY) continue;
  writeRoute(
    `/thema/${key}`,
    `${config.title} | KursNavi`,
    config.subtitle
  );
}

// ─── Öffentliche Kursdetailseiten und Anbieterprofile ─────────────────────────
// Bis hierher entstand für /courses/… und /anbieter/… keine Datei — Vercel
// lieferte über den Catch-all-Rewrite die generische SPA-Shell aus. Die Pfade
// kommen ausschliesslich aus buildCanonicalCoursePath() bzw. dem Anbieter-Slug;
// SEO-Werte und JSON-LD aus denselben reinen Funktionen, die auch DetailView
// und ProviderProfilePage nach der Hydration verwenden.

const courseAndProviders = await loadCourseAndProviderRoutes();

if (courseAndProviders.enabled) {
  const before = count;
  for (const route of [
    ...courseAndProviders.courseRoutes,
    ...courseAndProviders.providerRoutes,
    ...courseAndProviders.categoryLocationRoutes,
  ]) {
    writeRoute(route.path, route.title, route.description, {
      ogTitle: route.ogTitle,
      ogDescription: route.ogDescription,
      ogType: route.ogType,
      ogImage: route.ogImage,
      jsonLd: route.jsonLd,
    });
  }
  console.log(
    `  → ${courseAndProviders.courseRoutes.length} Kursseite(n), ` +
      `${courseAndProviders.providerRoutes.length} Anbieterprofil(e) und ` +
      `${courseAndProviders.categoryLocationRoutes.length} Kategorie-/Kanton-Seite(n) prerendert ` +
      `(${count - before} Dateien).`
  );
}

// ─── Teamevent-Landingpage ────────────────────────────────────────────────────
// Immer geschrieben (Title, Canonical, H1, Einleitung). Die Kursliste im ersten
// HTML kommt dazu, wenn der Kurs-Prerender Daten hat; fehlt sie, lädt die
// Seite die Kurse wie bisher erst nach dem Start.
{
  const courseLinks = courseAndProviders.enabled
    ? await loadTeamEventLandingCourseLinks({ supabase: supabaseClient, courses: courseAndProviders.courses })
    : [];
  writeRoute(TEAM_EVENT_LANDING_PATH, TEAM_EVENT_LANDING_SEO.title, TEAM_EVENT_LANDING_SEO.description, {
    bodyHtml: buildTeamEventLandingStaticHtml(courseLinks),
  });
  console.log(`  → Teamevent-Landingpage mit ${courseLinks.length} Kurslink(s) im ersten HTML.`);
}

// ─── Feriencamps ──────────────────────────────────────────────────────────────
// Hauptseite und JEDE Kantonsseite bekommen eine Datei (vercel.json schickt
// /feriencamps/{unbekannt} auf den 404). Indexierbar ist eine Kantonsseite nur
// mit genügend Camps; bei unbekanntem Bestand bleibt sie vorsichtshalber noindex.
{
  const campCourses = courseAndProviders.enabled
    ? await loadCampCourses({ supabase: supabaseClient, courses: courseAndProviders.courses })
    : null;
  const routeData = buildFeriencampRouteData(campCourses);
  const faqJsonLd = [buildFeriencampsFaqJsonLd()];
  writeRoute(FERIENCAMPS_PATH, FERIENCAMPS_SEO.title, FERIENCAMPS_SEO.description, {
    jsonLd: faqJsonLd,
    bodyHtml: buildFeriencampsStaticHtml({ courseLinks: routeData.main.courseLinks, cantonLinks: routeData.indexableCantons }),
  });
  for (const entry of routeData.cantons) {
    const seo = buildCampCantonSeo(entry.canton);
    writeRoute(getCampCantonPath(entry.canton.slug), seo.title, seo.description, {
      robots: entry.indexable ? undefined : 'noindex,follow',
      jsonLd: faqJsonLd,
      bodyHtml: buildFeriencampsStaticHtml({ canton: entry.canton, courseLinks: entry.courseLinks, cantonLinks: routeData.indexableCantons }),
    });
  }
  console.log(
    `  → Feriencamps: ${routeData.main.courseLinks.length} Camp(s), ` +
      `${routeData.indexableCantons.length} indexierbare Kantonsseite(n)${routeData.known ? '' : ' (Bestand unbekannt)'}.`
  );
}

console.log(`\n✓ ${count} static HTML files generated${skipped ? ` (${skipped} /thema/-Seiten von Themenwelten übernommen)` : ''}.\n`);
