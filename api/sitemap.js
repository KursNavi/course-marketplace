import { createClient } from '@supabase/supabase-js';
import { BEREICH_LANDING_CONFIG } from '../src/lib/bereichLandingConfig.js';
import { SIMPLE_TOPIC_CONTENT } from '../src/lib/segmentLandingConfig.js';
import { fetchThemeWorldSitemapEntries, escapeXml } from './_lib/sitemap-theme-worlds.js';
import {
  buildActiveThemeWorldTopicKeys,
  topicKeyFromBereichPath,
} from '../src/lib/themeWorldTakeover.js';
import { isThemeWorldDbEnabledServer } from './_lib/theme-world-takeover.js';
// Gemeinsame Quelle der Wahrheit für Kurs-URLs — identisch mit internen Links,
// Canonical, og:url, JSON-LD und der App-Normalisierung. courseUrl.js ist
// bewusst abhängigkeitsfrei und darf deshalb hier importiert werden.
import { buildCanonicalCoursePath, hasStableCanonicalTopic } from '../src/lib/courseUrl.js';
import { attachPrimaryCategories, fetchCourseCategoryRows } from './_lib/course-categories.js';
import { buildCategoryLocationRoutes } from '../src/lib/categoryLocation.js';
import { TOPIC_HUB_PAGES } from '../src/lib/topicHubPages.js';
import { COURSE_WISH_PATH } from '../src/lib/courseWish.js';
import { TEAM_EVENT_LANDING_PATH } from '../src/lib/teamEventLanding.js';
import { FERIENCAMPS_PATH, getCampCantonPath, LEGACY_FERIENCAMPS_THEMA_KEY } from '../src/lib/feriencamps.js';
import { buildFeriencampRouteData, loadCampCourses } from './_lib/feriencamps-prerender.js';
import { isKursInABoxServerEnabled } from './_lib/box-course-assist.js';
// Bewusst NICHT box-course-public.js (zieht pdfkit/qrcode in die Sitemap).
import {
  BOX_LISTED_STATUSES,
  BOX_OVERVIEW_PATH,
  buildBoxCoursePath,
  normalizeBoxSlug,
} from '../src/lib/boxCoursePublic.js';

/** Gleiches Slug-Format wie Prerender und api/provider.js (validate-slug). */
const SAFE_PROVIDER_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default async function handler(req, res) {
  // 1. Supabase Init (Robust Environment Check)
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Environment Variables' });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  try {
    // 2. Nur ausdrücklich veröffentlichte Kurse (status = 'published').
    //    Entwürfe, pausierte Kurse und Datensätze ohne Status gehören nicht in
    //    die Sitemap — die Sitemap ist eine Liste geprüfter, indexierbarer URLs.
    //    user_id wird für die Anbieterregel unten gebraucht.
    const { data: courses, error } = await supabase
      .from('courses')
      .select('id, title, status, user_id, category_type, category_area, category_specialty, category_focus, canton, created_at')
      .eq('status', 'published')
      .order('created_at', { ascending: false });

    if (error) throw error;

    // 2b. Semantische Kategorien nachladen — courses.category_area enthält bei
    // neueren Kursen nur die numerische Taxonomie-ID. Ohne diesen Schritt
    // erzeugte die Sitemap /courses/12/... statt /courses/kunst/...
    const { byCourseId, unresolvedIds } = await fetchCourseCategoryRows(
      supabase,
      (courses || []).map((course) => course.id)
    );
    const coursesWithCategories = attachPrimaryCategories(courses, byCourseId);

    // 2c. Kurse auslassen, deren kanonische Kategorie wir gerade NICHT kennen.
    // Eine geratene URL wäre schlimmer als eine fehlende: sobald die Kategorien
    // wieder auflösbar sind, entstünde eine zweite indexierte Variante. Kurse,
    // deren eigene Felder bereits ein semantisches Thema ergeben, sind davon
    // nicht betroffen und bleiben in der Sitemap.
    const publishableCourses = coursesWithCategories.filter((course) => {
      if (!unresolvedIds.has(course.id) || hasStableCanonicalTopic(course)) return true;
      console.warn(
        `[sitemap] Kurs ${course.id} ausgelassen: Kategorie nicht auflösbar, kanonische URL wäre geraten.`
      );
      return false;
    });

    // 3. Fetch all published blog posts
    // FIX (2026-07-14): Tabelle heisst 'articles', nicht 'blog'.
    // Die Abfrage auf 'blog' schlug seit jeher still fehl und hinterliess
    // Blog-Post-URLs vollständig aus der Sitemap. Quelle: phase-2-architecture.md.
    const { data: blogPosts, error: blogError } = await supabase
      .from('articles')
      .select('id, slug, title, created_at')
      .eq('is_published', true)
      .order('created_at', { ascending: false });

    if (blogError) {
      // Sichtbares Log — nicht still ignorieren (Correction C in phase-2-architecture.md)
      console.error('[sitemap] Blog-Artikel konnten nicht geladen werden:', blogError.message);
      // Sitemap wird ohne Blog-URLs ausgeliefert — kein 500-Fehler wegen fehlender Blog-Daten
    }

    const baseUrl = (process.env.VITE_SITE_URL || 'https://kursnavi.ch').replace(/\/$/, '');

    // 4. Anbieterprofile: JEDES Profil mit gültigem Slug und mindestens einem
    //    veröffentlichten Kurs — auch Basic. Das ist exakt die Sichtbarkeits-
    //    regel von api/provider.js (action=profile) und des Build-Prerenders;
    //    Basic-Profile erscheinen dort nur ohne externe Links.
    //    Früher standen nur Pro+/Premium/Enterprise-Profile hier.
    const providerOwnerIds = [...new Set((courses || []).map((course) => course.user_id).filter(Boolean))];
    let eligibleProviders = [];
    for (let offset = 0; offset < providerOwnerIds.length; offset += 200) {
      const chunk = providerOwnerIds.slice(offset, offset + 200);
      const { data: providerRows, error: providerError } = await supabase
        .from('profiles')
        .select('id, slug')
        .in('id', chunk)
        .not('slug', 'is', null);
      if (providerError) {
        console.warn('[sitemap] Anbieterprofile konnten nicht geladen werden:', providerError.message);
        continue;
      }
      eligibleProviders.push(...(providerRows || []).filter((row) => SAFE_PROVIDER_SLUG.test(String(row.slug || ''))));
    }
    eligibleProviders = [...new Map(eligibleProviders.map((row) => [row.slug, row])).values()];

    // 5. Generate Static Pages XML
    const staticPages = [
      '',
      '/search',
      '/about',
      '/how-it-works',
      '/contact',
      '/private',
      '/professional',
      '/children',
      '/teacher-hub',
      '/blog',
      '/agb',
      '/datenschutz',
      '/impressum',
      '/vertrauen-sicherheit',
      '/widerruf-storno',
      // Themen-Übersichten mit Self-Canonical und die Teamevent-Landingpage.
      ...Object.values(TOPIC_HUB_PAGES).map((hub) => hub.path),
      TEAM_EVENT_LANDING_PATH,
      FERIENCAMPS_PATH
    ].map((page) => {
      const isLegal = ['/vertrauen-sicherheit', '/widerruf-storno'].includes(page);
      return `
      <url>
          <loc>${baseUrl}${page}</loc>
          <changefreq>${isLegal ? 'yearly' : 'weekly'}</changefreq>
          <priority>${page === '' ? '1.0' : isLegal ? '0.5' : '0.8'}</priority>
      </url>`;
    }).join('');

    // 6. Generate Course URLs (Dynamic)
    //    KEIN <lastmod>: courses besitzt derzeit keine verlässliche Quelle für
    //    die letzte wesentliche Änderung der öffentlichen Kursseite.
    //      - created_at ist das Anlagedatum. Kurse sind danach jederzeit über
    //        TeacherForm editierbar (Titel, Beschreibung, Preis, Termine) —
    //        created_at bleibt dabei unverändert und wäre als lastmod gelogen.
    //      - Ein technisches courses.updated_at wird nicht gepflegt: es gibt
    //        keinen BEFORE-UPDATE-Trigger auf courses (set_updated_at() existiert
    //        nur für theme_worlds/theme_world_scenarios, siehe
    //        supabase/migrations/20260714_create_theme_worlds.sql), und keine
    //        Schreibstelle setzt das Feld. Selbst wenn es gepflegt würde, würden
    //        reine Status-/Account-Änderungen (App.jsx: status-Toggle,
    //        AdminPanel.jsx: is_pro für alle Kurse eines Anbieters) es ohne jede
    //        inhaltliche Änderung der öffentlichen Seite bewegen.
    //    Ein fehlendes lastmod ist erlaubt und ehrlicher als ein erfundenes.
    const courseUrls = publishableCourses.map((course) => {
      const path = buildCanonicalCoursePath(course);

      return `
      <url>
          <loc>${baseUrl}${path}</loc>
          <changefreq>daily</changefreq>
          <priority>0.7</priority>
      </url>`;
    }).join('');

    // Nur Thema/Kanton-Kombinationen mit echtem, veröffentlichtem Kursbestand
    // aufnehmen. Dieselbe Aggregation erzeugt das Build-Prerendering.
    const categoryLocationUrls = buildCategoryLocationRoutes(publishableCourses).map((route) => `
      <url>
          <loc>${escapeXml(`${baseUrl}${route.path}`)}</loc>
          <changefreq>daily</changefreq>
          <priority>0.7</priority>
      </url>`).join('');

    // Feriencamp-Kantonsseiten: nur Kantone mit genügend veröffentlichten
    // Camps — dieselbe Regel wie beim Prerender (index vs. noindex). Sind die
    // Camp-Felder nicht ladbar, bleibt es bei /feriencamps.
    const campCourses = await loadCampCourses({ supabase, courses: publishableCourses, logger: console });
    const campCantonUrls = buildFeriencampRouteData(campCourses).indexableCantons.map((canton) => `
      <url>
          <loc>${escapeXml(`${baseUrl}${getCampCantonPath(canton.slug)}`)}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.7</priority>
      </url>`).join('');

    // 6. Generate Blog Post URLs (Dynamic)
    const blogUrls = (blogPosts || []).map((post) => {
      const slug = post.slug || post.id;
      return `
      <url>
          <loc>${baseUrl}/blog/${slug}</loc>
          <lastmod>${new Date(post.created_at).toISOString()}</lastmod>
          <changefreq>monthly</changefreq>
          <priority>0.6</priority>
      </url>`;
    }).join('');

    // 7. Generate Provider URLs (Dynamic)
    //    KEIN <lastmod>: profile_published_at ist ein Publikations-Schalter, kein
    //    Änderungsdatum. Es wird ausschliesslich in api/provider.js
    //    (action 'toggle-publish') gesetzt bzw. auf null zurückgesetzt — jedes
    //    erneute Veröffentlichen schreibt "jetzt", ohne dass sich am Inhalt etwas
    //    geändert haben muss. Umgekehrt ändern Profilbearbeitungen (bio_text,
    //    Logo, Standorte über ProviderProfileEditor) den Wert nie.
    //    Ein profiles.updated_at wird ebenfalls nicht gepflegt (kein Trigger,
    //    keine Schreibstelle) und würde ausserdem durch reine Account-Vorgänge
    //    wie preferred_language oder Admin-Tier-Wechsel bewegt.
    //    Deshalb bleibt <lastmod> hier vollständig weg.
    const providerUrls = (eligibleProviders || []).map((provider) => {
      return `
      <url>
          <loc>${baseUrl}/anbieter/${provider.slug}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.6</priority>
      </url>`;
    }).join('');

    // 8. Generate Ratgeber URLs (Static content structure)
    const ratgeberCategories = ['beruflich', 'privat-hobby', 'kinder'];
    const ratgeberClusters = {
      'beruflich': ['finanzierung', 'karriere', 'future-skills', 'bildungssystem'],
      'privat-hobby': ['inspiration', 'qualitaet', 'lebensphasen', 'kosten-nutzen'],
      'kinder': ['sicherheit', 'interessen', 'finanzen-kinder', 'familienalltag']
    };
    const ratgeberArticles = {
      'beruflich/finanzierung': ['vollkostenrechnung-weiterbildung', 'bundesbeitraege-50-prozent', 'kantonale-stipendien-vergleich', 'weiterbildungsvereinbarungen', 'steuer-hack-weiterbildung', 'alternative-finanzierungswege'],
      'beruflich/karriere': ['berufliche-standortbestimmung', 'spezialisierung-vs-generalisierung', 'linkedin-optimierung', 'gehaltsverhandlung-nach-kurs', 'quereinstieg-40-plus', 'soft-skills-karriere-turbo'],
      'beruflich/future-skills': ['ai-literacy-arbeitsplatz', 'green-skills', 'new-work-hybride-fuehrung', 'micro-credentials', 'digital-literacy-generationen', 'adaptive-skills'],
      'beruflich/bildungssystem': ['schweizer-bildungssystem-ueberblick', 'hoehere-berufsbildung-vs-hochschule', 'professional-bachelor-master', 'qualitaetslabels-eduqua', 'ects-punkte-cas-das-mas', 'anerkennung-auslaendischer-diplome'],
      'privat-hobby/inspiration': ['hobby-finden-selbstanalyse', 'workshop-vs-kurs', 'micro-hobbies', 'zurueck-zum-kindheitstraum', 'hobby-hopping', 'flow-zustand-stressabbau'],
      'privat-hobby/qualitaet': ['qualitaetscheck-kursanbieter', 'red-flags-hobbykurse', 'kursbeschreibungen-richtig-lesen', 'offline-vs-online', 'storno-ruecktritt-rechte', 'bewertungen-kontext'],
      'privat-hobby/lebensphasen': ['hobbys-senioren', 'neu-in-der-stadt', 'hobbykurse-date-idee', 'kurse-alleine-besuchen', 'hobbys-studierende', 'introvertiert-hobbys-alleine'],
      'privat-hobby/kosten-nutzen': ['hobby-vollkosten-modell', 'ausruestung-mieten-statt-kaufen', 'krankenkassenbeitraege-kurse', '50-30-20-freizeitplanung', 'minimum-viable-gear', 'guenstige-alternativen'],
      'kinder/sicherheit': ['aufsichtspflicht-schweiz', 'kinderschutz-safeguarding', 'erste-hilfe-notfallplaene', 'sicherheit-kursraum-checkliste', 'datenschutz-fotos-videos', 'versicherungsschutz-kindersport'],
      'kinder/interessen': ['interessen-check-kind', 'motivation-ohne-zwang', 'hobby-wechsel-aufgeben', 'peer-group-einfluss', 'schnupperstunden-probieren', 'intrinsische-motivation'],
      'kinder/finanzen-kinder': ['kulturlegi-schweiz', 'steuertipp-kinderbetreuungskosten', 'budgetplanung-kinderkurse', 'geschwisterrabatte-paketpreise', 'stiftungen-kantonale-programme', 'ausruestung-mieten-kinder'],
      'kinder/familienalltag': ['zeitmanagement-eltern', 'mental-load-buchungssysteme', 'angst-vor-neuem', 'hausaufgaben-vs-hobby', 'mobbingpraevention-kurse', 'ferienplanung-betreuungsluecken']
    };

    let ratgeberUrls = `
      <url>
          <loc>${baseUrl}/ratgeber</loc>
          <changefreq>weekly</changefreq>
          <priority>0.8</priority>
      </url>`;

    for (const cat of ratgeberCategories) {
      ratgeberUrls += `
      <url>
          <loc>${baseUrl}/ratgeber/${cat}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.7</priority>
      </url>`;
      for (const cluster of (ratgeberClusters[cat] || [])) {
        ratgeberUrls += `
      <url>
          <loc>${baseUrl}/ratgeber/${cat}/${cluster}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.7</priority>
      </url>`;
        for (const article of (ratgeberArticles[`${cat}/${cluster}`] || [])) {
          ratgeberUrls += `
      <url>
          <loc>${baseUrl}/ratgeber/${cat}/${cluster}/${article}</loc>
          <changefreq>monthly</changefreq>
          <priority>0.6</priority>
      </url>`;
        }
      }
    }

    // 9. Generate Bereich Landing + Szenario URLs
    //    Zwei Quellen:
    //      A) Legacy: BEREICH_LANDING_CONFIG (statische Konfiguration)
    //      B) DB: publizierte theme_worlds + publizierte theme_world_scenarios
    //    Die Pfad-Menge wird dedupliziert — eine URL, die in beiden Quellen
    //    existiert (z.B. Yoga während der Migrationsphase), erscheint genau einmal.
    //    Legacy wird zuerst eingefügt und gewinnt bei Kollisionen.
    const bereichEntries = new Map(); // path -> { path, lastmod, changefreq, priority }

    const addBereichEntry = (path, meta) => {
      const existing = bereichEntries.get(path);
      if (existing) {
        // Duplikat: kein zweiter <url>-Eintrag. Nur ein fehlendes lastmod wird ergänzt.
        if (!existing.lastmod && meta.lastmod) existing.lastmod = meta.lastmod;
        return;
      }
      bereichEntries.set(path, { path, lastmod: null, ...meta });
    };

    // A) Legacy-Konfiguration (auto-updates as config grows)
    for (const bereich of Object.values(BEREICH_LANDING_CONFIG)) {
      const bereichPath = `/bereich/${bereich.segment}/${bereich.slug}`;
      addBereichEntry(bereichPath, { changefreq: 'weekly', priority: '0.8' });
      for (const szenario of (bereich.scenarios || [])) {
        addBereichEntry(`${bereichPath}/${szenario.slug}`, { changefreq: 'monthly', priority: '0.7' });
      }
    }

    // B) Datenbank-Themenwelten (publiziert). Ein Fehler hier darf die restliche
    //    Sitemap nicht zerstören — fetchThemeWorldSitemapEntries wirft nie.
    //    Ohne VITE_THEME_WORLD_DB_ENABLED='true' liefert eine reine
    //    DB-Themenwelt öffentlich nichts aus (BereichLandingPage rendert
    //    «Bereich nicht gefunden») und wird auch nicht prerendert — dann darf
    //    sie auch nicht als indexierbare URL in der Sitemap stehen. Gleiche
    //    Semantik wie Takeover und Prerender.
    const themeWorldDbEnabled = isThemeWorldDbEnabledServer();
    const { entries: themeWorldEntries, error: themeWorldError } = themeWorldDbEnabled
      ? await fetchThemeWorldSitemapEntries(supabase)
      : { entries: [], error: null };

    if (themeWorldError) {
      console.error(
        '[sitemap] Themenwelten aus der Datenbank unvollständig geladen — Sitemap wird ohne die fehlenden Themenwelten-URLs ausgeliefert:',
        themeWorldError.message || themeWorldError
      );
    }

    for (const entry of themeWorldEntries) {
      addBereichEntry(entry.path, {
        lastmod: entry.lastmod,
        changefreq: entry.kind === 'scenario' ? 'monthly' : 'weekly',
        priority: entry.kind === 'scenario' ? '0.7' : '0.8',
      });
    }

    const bereichUrls = Array.from(bereichEntries.values()).map((entry) => `
      <url>
          <loc>${escapeXml(`${baseUrl}${entry.path}`)}</loc>${entry.lastmod ? `
          <lastmod>${entry.lastmod}</lastmod>` : ''}
          <changefreq>${entry.changefreq}</changefreq>
          <priority>${entry.priority}</priority>
      </url>`).join('');

    // 10. Generate Thema URLs (Simple Topic Landing Pages — auto-updates as config grows)
    //     Themen, die inzwischen von einer öffentlich aktiven Themenwelt
    //     übernommen wurden, erscheinen NICHT: /thema/{key} leitet dann
    //     dauerhaft auf /bereich/{key} weiter (api/thema-redirect.js) und darf
    //     keine eigene indexierbare URL mehr in der Sitemap haben.
    //     Wird eine Themenwelt wieder deaktiviert, taucht /thema/{key}
    //     automatisch wieder auf — der Fallback-Content bleibt erhalten.
    //     Bei einem DB-Fehler enthält themeWorldEntries keine DB-Themenwelten;
    //     dann bleiben die betroffenen /thema/-URLs bestehen (sicherer Fallback).
    const activeTopicKeys = buildActiveThemeWorldTopicKeys({
      dbEnabled: themeWorldDbEnabled,
      publishedDbWorlds: themeWorldEntries
        .filter((entry) => entry.kind === 'theme-world')
        .map((entry) => {
          const key = topicKeyFromBereichPath(entry.path);
          if (!key) return null;
          const [url_segment, slug] = key.split('/');
          return { url_segment, slug, status: 'published' };
        })
        .filter(Boolean),
    });

    let themaUrls = '';
    for (const key of Object.keys(SIMPLE_TOPIC_CONTENT)) {
      if (activeTopicKeys.has(key)) continue;
      // Leitet per 301 auf /feriencamps weiter (vercel.json).
      if (key === LEGACY_FERIENCAMPS_THEMA_KEY) continue;
      themaUrls += `
      <url>
          <loc>${escapeXml(`${baseUrl}/thema/${key}`)}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.7</priority>
      </url>`;
    }

    // 10b. Kurs-in-a-Box (nur mit ENABLE_KURS_IN_A_BOX=true). Wird ANGEHÄNGT:
    //      keine bestehende URL wird verändert oder entfernt. Nur aktive Kurse
    //      (sammelt / findet statt, Start in der Zukunft) — durchgeführte oder
    //      abgesagte Kurse gehören nicht in die Sitemap. Ein Fehler hier lässt
    //      die restliche Sitemap unberührt.
    let boxUrls = '';
    if (isKursInABoxServerEnabled()) {
      for (const page of ['/kurs-anbieten', '/merkblatt-kursleiter', BOX_OVERVIEW_PATH, COURSE_WISH_PATH]) {
        boxUrls += `
      <url>
          <loc>${baseUrl}${page}</loc>
          <changefreq>weekly</changefreq>
          <priority>0.7</priority>
      </url>`;
      }
      const { data: boxCourses, error: boxError } = await supabase
        .from('box_courses')
        .select('slug')
        .in('status', BOX_LISTED_STATUSES)
        .gt('start_at', new Date().toISOString())
        .order('start_at', { ascending: true })
        .limit(1000)
        .then((result) => result, (thrown) => ({ data: null, error: thrown }));
      if (boxError) {
        console.warn('[sitemap] Kurs-in-a-Box-Kurse konnten nicht geladen werden:', boxError.message || boxError);
      } else {
        for (const row of boxCourses || []) {
          const slug = normalizeBoxSlug(row.slug);
          if (!slug) continue;
          boxUrls += `
      <url>
          <loc>${escapeXml(`${baseUrl}${buildBoxCoursePath(slug)}`)}</loc>
          <changefreq>daily</changefreq>
          <priority>0.6</priority>
      </url>`;
        }
      }
    }

    // 11. Construct Final XML
    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      ${staticPages}
      ${courseUrls}
      ${categoryLocationUrls}
      ${campCantonUrls}
      ${blogUrls}
      ${providerUrls}
      ${ratgeberUrls}
      ${bereichUrls}
      ${themaUrls}
      ${boxUrls}
    </urlset>`;

    // 6. Send Response
    res.setHeader('Content-Type', 'text/xml');
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate');
    res.status(200).send(sitemap);

  } catch (e) {
    console.error("SITEMAP ERROR:", e);
    res.status(500).json({ error: 'Error generating sitemap' });
  }
}
