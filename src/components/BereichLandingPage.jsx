import React, { useEffect, useState } from 'react';
import { Search, ArrowRight, ChevronDown, ChevronRight, BookOpen, Award, HelpCircle, CheckCircle, Shield } from 'lucide-react';
import { getBereichBySlug, getBereichUrl, BEREICH_LANDING_CONFIG } from '../lib/bereichLandingConfig';
import { buildCategoryLocationRoutes, getCategoryLocationCopy } from '../lib/categoryLocation';
import { getSearchAreaSlugs } from '../lib/searchAreaAliases';
import { slugify } from '../lib/courseUrl';
import { SEGMENT_LANDING_CONFIG } from '../lib/segmentLandingConfig';
import { SEGMENT_CONFIG } from '../lib/constants';
import { useTaxonomy } from '../hooks/useTaxonomy';
import { BASE_URL } from '../lib/siteConfig';
import { buildFaqPageJsonLd } from '../lib/seoUtils';
import { shouldHandleClientNavigation } from '../lib/navigation';
import RegionalDiscoverySection from './RegionalDiscoverySection';
import { loadThemeWorldWithFallback, isThemeWorldPilotActive, isThemeWorldDbEnabled } from '../lib/themeWorldFeatureFlag';
import { fetchThemeWorldPage } from '../lib/themeWorldService';
import { adaptToLegacyBereichConfig } from '../lib/themeWorldAdapter';
import { normalizeDeliveryTypeKey } from '../lib/courseMetadata';
import { buildEditorialReviewNotice } from '../lib/editorialReviewDate';
import { matchesCourseTypeFilter } from '../lib/themeWorldCourseFilters';

export default function BereichLandingPage({ segment, slug, courses, lang = 'de', t }) {
  // Legacy-Config (immer geladen als Basiswert + Fallback)
  const legacyConfig = getBereichBySlug(segment, slug);

  // Dynamic config state — wird gesetzt wenn Pilot-Flag aktiv + DB-Antwort erfolgreich
  const [dynamicConfig, setDynamicConfig] = useState(null);
  const [dynamicNotFound, setDynamicNotFound] = useState(false);
  // DB-only mode: kein Legacy-Eintrag vorhanden, aber DB global aktiv → Ladeindikator bis Antwort
  const [dbOnlyLoading, setDbOnlyLoading] = useState(() => !legacyConfig && isThemeWorldDbEnabled());

  // Effektiver Config: DB wenn geladen, sonst Legacy
  const config = dynamicConfig || legacyConfig;

  const { areas: dbAreas } = useTaxonomy();
  const [searchQuery, setSearchQuery] = useState('');
  const [openFaq, setOpenFaq] = useState(null);

  // Bestimme den theme-world-key aus der Legacy-Config oder URL
  const bereichKey = legacyConfig
    ? (Object.entries(BEREICH_LANDING_CONFIG).find(([, v]) => v.slug === slug)?.[0] || null)
    : null;

  // Pilot-Integration: DB-Daten laden wenn Feature-Flag aktiv
  useEffect(() => {
    // DB-only-Modus: Themenwelt existiert nur in der DB, kein Legacy-Eintrag
    // ⅒ direkt laden ohne Pilot-Key-Prüfung (keine Legacy-Einschränkung nötig)
    if (!legacyConfig && isThemeWorldDbEnabled()) {
      let cancelled = false;
      fetchThemeWorldPage(segment, slug)
        .then(data => {
          if (!cancelled) {
            setDynamicConfig(adaptToLegacyBereichConfig(data));
            setDbOnlyLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setDynamicNotFound(true);
            setDbOnlyLoading(false);
          }
        });
      return () => { cancelled = true; };
    }

    // Pilot-Modus: Legacy-Eintrag vorhanden, Pilot-Flag steuert DB-Upgrade
    if (!bereichKey) return;
    if (!isThemeWorldPilotActive(bereichKey)) return;

    let cancelled = false;

    loadThemeWorldWithFallback({
      themeWorldKey: bereichKey,
      dbLoader: async () => {
        const data = await fetchThemeWorldPage(segment, slug);
        return adaptToLegacyBereichConfig(data);
      },
      legacyLoader: () => legacyConfig,
    }).then(({ data, notFound }) => {
      if (cancelled) return;
      if (notFound) {
        setDynamicNotFound(true);
      } else if (data) {
        setDynamicConfig(data);
      }
    });

    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bereichKey, segment, slug]);

  // Segment theme — normalize URL segment (privat-hobby → privat_hobby)
  const segmentKey = segment?.replace(/-/g, '_') || segment;
  const theme = SEGMENT_CONFIG[segmentKey] || SEGMENT_CONFIG.beruflich;

  const goToContact = () => {
    window.scrollTo(0, 0);
    window.history.pushState({ view: 'contact' }, '', '/contact');
    window.dispatchEvent(new Event('locationchange'));
  };

  // SEO Meta Tags
  useEffect(() => {
    if (!config) return;

    // Redaktionelle SEO-Felder (meta_title/meta_description) sind die erste
    // Quelle — identisch zum Server-Prerender (api/_lib/theme-world-prerender.js).
    // Legacy-Konfigurationen haben diese Felder nicht: dort greifen wie bisher
    // der sichtbare Titel und der Subtitle.
    const pageTitle = config.metaTitle || `${config.title[lang] || config.title.de} | KursNavi`;
    document.title = pageTitle;

    const metaDesc = config.metaDescription || config.subtitle[lang] || config.subtitle.de;
    let metaTag = document.querySelector('meta[name="description"]');
    if (!metaTag) {
      metaTag = document.createElement('meta');
      metaTag.name = 'description';
      document.head.appendChild(metaTag);
    }
    metaTag.content = metaDesc;

    // Canonical
    const canonicalUrl = `${BASE_URL}/bereich/${segment}/${slug}`;
    let canonicalTag = document.querySelector('link[rel="canonical"]');
    if (!canonicalTag) {
      canonicalTag = document.createElement('link');
      canonicalTag.rel = 'canonical';
      document.head.appendChild(canonicalTag);
    }
    canonicalTag.href = canonicalUrl;

    // OG Tags
    const ogImageUrl = config.ogImageUrl || `${BASE_URL}/og-default.png`;
    const ogTags = {
      'og:title': pageTitle,
      'og:description': metaDesc,
      'og:url': canonicalUrl,
      'og:image': ogImageUrl,
      'og:type': 'website',
      'og:locale': 'de_CH',
      'og:site_name': 'KursNavi'
    };
    const createdOgTags = [];
    Object.entries(ogTags).forEach(([property, content]) => {
      let tag = document.querySelector(`meta[property="${property}"]`);
      if (!tag) {
        tag = document.createElement('meta');
        tag.setAttribute('property', property);
        document.head.appendChild(tag);
        createdOgTags.push(tag);
      }
      tag.content = content;
    });

    // og:image:alt — nur setzen wenn Alt-Text vorhanden
    const ogAltText = config.ogImageAlt || config.heroImageAlt || '';
    const ogAltProperty = 'og:image:alt';
    let ogAltTag = document.querySelector(`meta[property="${ogAltProperty}"]`);
    if (ogAltText) {
      if (!ogAltTag) {
        ogAltTag = document.createElement('meta');
        ogAltTag.setAttribute('property', ogAltProperty);
        document.head.appendChild(ogAltTag);
        createdOgTags.push(ogAltTag);
      }
      ogAltTag.content = ogAltText;
    } else if (ogAltTag) {
      ogAltTag.remove();
    }

    // BreadcrumbList Schema
    const segmentLabel = theme.label?.[lang] || theme.label?.de || segment;
    const areaLabel = config.title[lang] || config.title.de;

    const breadcrumbData = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": BASE_URL },
        { "@type": "ListItem", "position": 2, "name": segmentLabel, "item": `${BASE_URL}/search?type=${config.typeKey}` },
        { "@type": "ListItem", "position": 3, "name": areaLabel, "item": canonicalUrl }
      ]
    };

    let breadcrumbScript = document.querySelector('script[data-schema="bereich-breadcrumb"]');
    if (!breadcrumbScript) {
      breadcrumbScript = document.createElement('script');
      breadcrumbScript.type = 'application/ld+json';
      breadcrumbScript.setAttribute('data-schema', 'bereich-breadcrumb');
      document.head.appendChild(breadcrumbScript);
    }
    breadcrumbScript.text = JSON.stringify(breadcrumbData);

    // FAQPage Schema (GEO: helps AI engines understand Q&A content)
    let faqScript = null;
    if (config.faqs && config.faqs.length > 0) {
      const faqData = buildFaqPageJsonLd(config.faqs, lang);
      faqScript = document.createElement('script');
      faqScript.type = 'application/ld+json';
      faqScript.setAttribute('data-schema', 'bereich-faq');
      faqScript.text = JSON.stringify(faqData);
      document.head.appendChild(faqScript);
    }

    return () => {
      createdOgTags.forEach(tag => tag.remove());
      const bc = document.querySelector('script[data-schema="bereich-breadcrumb"]');
      if (bc) bc.remove();
      if (faqScript && faqScript.parentNode) faqScript.remove();
    };
  }, [config, segment, slug, lang]);

  // DB-only Ladeindikator — verhindert vorzeitigen 404 während DB-Abfrage läuft
  if (dbOnlyLoading) {
    return (
      <div className="min-h-screen bg-beige flex items-center justify-center">
        <div className="text-center text-muted">Wird geladen…</div>
      </div>
    );
  }

  // 404 guard — auch für DB-Not-found
  if (!config || dynamicNotFound) {
    return (
      <div className="min-h-screen bg-beige flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-dark mb-4">Bereich nicht gefunden</h1>
          <a href="/" className="text-primary hover:underline">Zur Startseite</a>
        </div>
      </div>
    );
  }

  // DB type mapping
  const TYPE_TO_DB = {
    beruflich: 'professionell', privat_hobby: 'privat', kinder_jugend: 'kinder'
  };
  const dbType = TYPE_TO_DB[config.typeKey] || config.typeKey;
  // Kantonsseiten des Bereichsthemas. Historische Area-Slugs (z. B.
  // kunst_kreativ → kunst) werden über dieselben Aliase wie die Suche
  // aufgelöst. Die Kreativ-Themenwelt verlinkt so auf /courses/kunst/{kanton}.
  const cantonTopicArea = config.areaSlug || (slug === 'kreativkurse' ? 'kunst_kreativ' : null);
  const cantonTopicSlugs = new Set(getSearchAreaSlugs(cantonTopicArea).map((value) => slugify(value)));
  const categoryLocationLinks = cantonTopicArea
    ? buildCategoryLocationRoutes(courses)
        .filter((route) => cantonTopicSlugs.has(route.topicSlug))
        .sort((left, right) => right.totalCourses - left.totalCourses || left.locationLabel.localeCompare(right.locationLabel, 'de'))
        .map(({ path, locationLabel, topicSlug }) => ({
          path,
          locationLabel,
          label: getCategoryLocationCopy(topicSlug)?.linkLabel || null,
        }))
    : [];

  // Count courses per specialty (L3)
  const getSpecialtyCounts = () => {
    const counts = {};
    if (!courses) return counts;
    courses.forEach(c => {
      if (c.status !== 'published' && c.status) return;
      (c.all_categories || []).forEach(cat => {
        if (cat.category_type === dbType && (!config.areaSlug || cat.category_area === config.areaSlug) &&
            matchesCourseTypeFilter(c, config.typeKey, config.kursart)) {
          const specLabel = cat.category_specialty_label || cat.category_specialty;
          if (specLabel) {
            counts[specLabel] = (counts[specLabel] || 0) + 1;
          }
        }
      });
    });
    return counts;
  };

  // Get L4 focuses for a given specialty
  const getFocusesForSpecialty = (specLabel) => {
    const focuses = new Set();
    if (!courses) return [];
    courses.forEach(c => {
      if (c.status !== 'published' && c.status) return;
      (c.all_categories || []).forEach(cat => {
        if (cat.category_type === dbType && (!config.areaSlug || cat.category_area === config.areaSlug) &&
            matchesCourseTypeFilter(c, config.typeKey, config.kursart) &&
            (cat.category_specialty_label === specLabel || cat.category_specialty === specLabel) &&
            cat.category_focus_label) {
          focuses.add(cat.category_focus_label);
        }
      });
    });
    return [...focuses].sort((a, b) => a.localeCompare(b, 'de'));
  };

  const specialtyCounts = getSpecialtyCounts();
  const totalCourses = Object.values(specialtyCounts).reduce((sum, n) => sum + n, 0);

  // Navigation helpers
  const navigateToSearch = (extraParams = {}) => {
    const params = new URLSearchParams();
    params.set('type', config.typeKey);
    if (config.areaSlug) params.set('area', config.areaSlug);
    if (config.kursart) params.set('kursart', config.kursart);
    if (searchQuery) params.set('q', searchQuery);
    Object.entries(extraParams).forEach(([k, v]) => {
      if (v) params.set(k, v);
    });
    window.history.pushState({ view: 'search' }, '', '/search?' + params.toString());
    window.scrollTo(0, 0);
  };

  const handleSearchSubmit = (e) => {
    e?.preventDefault();
    navigateToSearch();
  };

  const handleSpecialtyClick = (specLabel) => {
    navigateToSearch({ spec: specLabel });
  };

  const handlePredefinedSearch = (search) => {
    const allParams = { ...search.params, ...(search.extraParams || {}) };
    navigateToSearch(allParams);
  };

  const segmentLabel = theme.label?.[lang] || theme.label?.de || segment;
  const sectionTitles = config.sectionTitles || {};

  // Build a full search URL with base params (type + area) + extra params
  const buildSearchUrl = (extraParams = {}) => {
    const params = new URLSearchParams();
    params.set('type', config.typeKey);
    if (config.areaSlug) params.set('area', config.areaSlug);
    if (config.kursart) params.set('kursart', config.kursart);
    Object.entries(extraParams).forEach(([k, v]) => {
      if (!v) return;
      // Kanonisiere Delivery-Werte beim URL-Aufbau
      if (k === 'delivery') {
        const canonical = normalizeDeliveryTypeKey(v);
        if (canonical) params.set(k, canonical);
      } else {
        params.set(k, v);
      }
    });
    return '/search?' + params.toString();
  };

  return (
    <div className="min-h-screen bg-beige font-sans">

      {/* HERO SECTION */}
      <div className="relative py-20 md:py-28 px-4 text-white overflow-hidden" style={{ backgroundColor: '#2d2d2d' }}>
        <div className="absolute inset-0 z-0">
          <img
            src={config.heroImage}
            alt={config.title[lang] || config.title.de}
            className="w-full h-full object-cover"
            onError={(e) => e.target.style.display = 'none'}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/50 to-black/70"></div>
        </div>

        <div className="relative z-10 max-w-5xl mx-auto">
          {/* Breadcrumbs */}
          <nav className="flex flex-wrap items-center gap-2 text-sm text-white/90 mb-8" aria-label="Breadcrumb">
            <a href="/" onClick={(e) => { e.preventDefault(); window.history.pushState({}, '', '/'); window.scrollTo(0,0); }} className="hover:text-white transition-colors">Home</a>
            <ChevronRight className="w-3 h-3" />
            <a
              href={`/search?type=${config.typeKey}`}
              onClick={(e) => { e.preventDefault(); window.history.pushState({}, '', `/search?type=${config.typeKey}`); window.scrollTo(0,0); }}
              className="hover:text-white transition-colors"
            >
              {segmentLabel}
            </a>
            <ChevronRight className="w-3 h-3" />
            <span className="min-w-0 break-words text-white/90">{config.title[lang] || config.title.de}</span>
          </nav>

          {/* Title */}
          <h1 className="text-3xl md:text-5xl font-heading font-bold mb-4 drop-shadow-md">
            {config.title[lang] || config.title.de}
          </h1>
          <p className="text-lg md:text-xl text-gray-200 mb-8 max-w-3xl font-light">
            {config.subtitle[lang] || config.subtitle.de}
          </p>

          {/* Scenario Tags */}
          {config.scenarios && (
            <div className="flex min-w-0 flex-wrap gap-2 mb-10">
              {config.scenarios.map((scenario, i) => (
                <a
                  key={scenario.slug || i}
                  href={`/bereich/${segment}/${slug}/${scenario.slug}`}
                  onClick={(e) => {
                    if (!shouldHandleClientNavigation(e)) return;
                    e.preventDefault();
                    window.scrollTo(0, 0);
                    window.history.pushState({ view: 'bereich-szenario' }, '', `/bereich/${segment}/${slug}/${scenario.slug}`);
                  }}
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 px-3 py-1.5 bg-white/10 backdrop-blur-sm border border-white/20 rounded-full text-sm text-white/90 hover:bg-white/25 hover:border-white/40 transition-colors"
                  title={scenario.text[lang] || scenario.text.de}
                >
                  <span className="shrink-0">{scenario.icon}</span>
                  <span className="min-w-0 break-words">{scenario.label[lang] || scenario.label.de}</span>
                </a>
              ))}
            </div>
          )}

          {/* Search Bar */}
          <form onSubmit={handleSearchSubmit} className="max-w-2xl">
            <div className="flex flex-col gap-2 sm:relative sm:block">
              <div className="relative min-w-0">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-5 h-5 z-10" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t?.search_placeholder || 'Kurs suchen...'}
                  className="w-full min-w-0 pl-12 pr-4 py-4 rounded-xl text-dark font-sans shadow-lg focus:outline-none focus:ring-2 focus:ring-primary text-lg bg-white sm:pr-32"
                />
              </div>
              <button
                type="submit"
                className="w-full shrink-0 bg-primary hover:bg-orange-600 text-white px-6 py-2 rounded-lg font-bold transition-colors sm:absolute sm:right-2 sm:top-2 sm:w-auto"
              >
                {t?.btn_search || 'Suchen'}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {totalCourses > 0 && (
                <p className="text-sm text-white/80 ml-1">{totalCourses} Kurse in diesem Bereich</p>
              )}
              <button
                type="button"
                onClick={() => navigateToSearch()}
                className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 border border-white/30 text-white font-semibold px-5 py-2 rounded-full transition-colors text-sm"
              >
                Alle Kurse anzeigen <ArrowRight className="w-4 h-4" />
              </button>
            </div>
            <div data-testid="landing-cta-benefits" className="mt-5 flex flex-col gap-2 text-xs text-white/85 sm:flex-row sm:flex-wrap sm:gap-x-5 sm:gap-y-2">
              <span className="inline-flex items-center gap-1.5"><CheckCircle className="h-3.5 w-3.5 text-green-300" aria-hidden="true" /> Anbieter und Angebote vergleichen</span>
              <span className="inline-flex items-center gap-1.5"><Shield className="h-3.5 w-3.5 text-green-300" aria-hidden="true" /> Direkt beim Anbieter anfragen</span>
              <span className="inline-flex items-center gap-1.5"><CheckCircle className="h-3.5 w-3.5 text-green-300" aria-hidden="true" /> Kostenlos und unverbindlich</span>
            </div>
          </form>
        </div>
      </div>

      {/* ZIEL-EINSTIEG — welche Ausbildung passt zum Ziel? (nur falls in der Config vorhanden) */}
      {config.introSection && (
        <div className="max-w-3xl mx-auto px-4 py-14">
          <h2 className="text-xl font-heading font-bold text-dark mb-4">
            {config.introSection.heading[lang] || config.introSection.heading.de}
          </h2>
          <div className="space-y-4 text-gray-600 leading-relaxed mb-6">
            {(config.introSection.paragraphs[lang] || config.introSection.paragraphs.de).map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
          </div>
          {config.introSection.links && config.introSection.links.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {config.introSection.links
                .filter((link) => !link.params?.spec || (specialtyCounts[link.params.spec] || 0) > 0)
                .map((link, i) => {
                  const url = buildSearchUrl(link.params || {});
                  return (
                    <a
                      key={i}
                      href={url}
                      onClick={(e) => {
                        if (!shouldHandleClientNavigation(e)) return;
                        e.preventDefault();
                        navigateToSearch(link.params || {});
                      }}
                      className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-full border-2 ${theme.borderLight} ${theme.text} bg-white hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 font-medium text-sm`}
                    >
                      {link.label[lang] || link.label.de}
                      <ArrowRight className="w-4 h-4" />
                    </a>
                  );
                })}
            </div>
          )}
        </div>
      )}

      {/* SCENARIO DETAIL SECTION */}
      {categoryLocationLinks.length > 0 && (
        <section className="max-w-6xl mx-auto px-4 pt-10" aria-labelledby="courses-by-canton-title">
          <h2 id="courses-by-canton-title" className="text-xl font-heading font-bold text-dark mb-4">
            {config.title[lang] || config.title.de} nach Kanton
          </h2>
          <nav className="flex flex-wrap gap-2" aria-label="Kurse nach Kanton">
            {categoryLocationLinks.map(({ path, locationLabel, label }) => (
              <a
                key={path}
                href={path}
                className="rounded-full border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:border-primary hover:text-primary"
              >
                {label || config.title[lang] || config.title.de} in {locationLabel}
              </a>
            ))}
          </nav>
        </section>
      )}

      {config.scenarios && (
        <div className="max-w-6xl mx-auto px-4 py-16">
          <h2 className="text-2xl font-heading font-bold text-dark mb-2 text-center">
            {sectionTitles.scenarioTitle?.[lang] || sectionTitles.scenarioTitle?.de || 'Wo stehst du?'}
          </h2>
          <p className="text-gray-500 text-center mb-10">
            {sectionTitles.scenarioSubtitle?.[lang] || sectionTitles.scenarioSubtitle?.de || 'Finde den passenden Einstieg - egal ob Anfänger oder Profi'}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {config.scenarios.map((scenario, i) => (
              <a
                key={scenario.slug || i}
                href={`/bereich/${segment}/${slug}/${scenario.slug}`}
                onClick={(e) => {
                  if (!shouldHandleClientNavigation(e)) return;
                  e.preventDefault();
                  window.scrollTo(0, 0);
                  window.history.pushState({ view: 'bereich-szenario' }, '', `/bereich/${segment}/${slug}/${scenario.slug}`);
                }}
                className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl bg-white border border-gray-100 hover:border-gray-200 hover:shadow-xl hover:-translate-y-1 transition-all duration-300 group"
              >
                {/* Titelbild — durchgehendes 16:9-Band am Kartenkopf.
                    Das Band existiert immer und hat immer dieselbe Höhe: mit Bild
                    zeigt es das Bild, ohne Bild (oder bei Ladefehler) einen ruhigen
                    Platzhalter in der Themenfarbe. Dadurch bleiben alle Karten im
                    Raster gleich hoch und es entsteht nie eine leere Bildfläche. */}
                <div
                  data-testid={`scenario-card-media-${scenario.slug || i}`}
                  className={`w-full aspect-video overflow-hidden ${theme.bgLight}`}
                >
                  {scenario.cardImageUrl ? (
                    <>
                      <img
                        data-testid={`scenario-card-image-${scenario.slug || i}`}
                        src={scenario.cardImageUrl}
                        alt={scenario.cardImageAlt || scenario.label[lang] || scenario.label.de || scenario.text[lang] || scenario.text.de || ''}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                          event.currentTarget.nextElementSibling?.removeAttribute('hidden');
                        }}
                      />
                      <div
                        hidden
                        data-testid={`scenario-card-media-fallback-${scenario.slug || i}`}
                        className="w-full h-full flex items-center justify-center"
                        aria-hidden="true"
                      >
                        <BookOpen className={`w-8 h-8 ${theme.text} opacity-40`} />
                      </div>
                    </>
                  ) : (
                    <div
                      data-testid={`scenario-card-media-fallback-${scenario.slug || i}`}
                      className="w-full h-full flex items-center justify-center"
                      aria-hidden="true"
                    >
                      <BookOpen className={`w-8 h-8 ${theme.text} opacity-40`} />
                    </div>
                  )}
                </div>

                {/* Inhalt — vollständig unterhalb des Bildbandes. Das Icon steht
                    als eigene Spalte neben dem Titel, nicht mehr darüber. */}
                <div className="flex min-w-0 flex-1 flex-col p-6">
                  <div className="flex items-center gap-3 mb-2">
                    <span
                      data-testid={`scenario-card-icon-${scenario.slug || i}`}
                      className={`shrink-0 flex h-10 w-10 items-center justify-center rounded-xl ${theme.bgLight} text-2xl leading-none`}
                    >
                      {scenario.icon}
                    </span>

                    {/* Title */}
                    <h3
                      data-testid={`scenario-card-title-${scenario.slug || i}`}
                      className={`min-w-0 flex-1 break-words font-bold text-base ${theme.text} leading-snug`}
                    >
                      {scenario.label[lang] || scenario.label.de}
                    </h3>
                  </div>

                  {/* Description */}
                  <p className="min-w-0 break-words text-sm text-gray-500 leading-relaxed line-clamp-3 mb-4">
                    {scenario.text[lang] || scenario.text.de}
                  </p>

                  {/* Always-visible CTA */}
                  <div className={`mt-auto flex items-center gap-1 text-xs font-semibold ${theme.text} group-hover:gap-2 transition-all duration-200`}>
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Ratgeber lesen</span>
                    <ArrowRight className="w-3.5 h-3.5 ml-0.5" />
                  </div>
                </div>
              </a>
            ))}
          </div>
          <div className="text-center text-sm text-gray-500 mt-6">
            <p>{buildEditorialReviewNotice(config.lastReviewedAt)}</p>
            <p className="mt-2">
              Ist dir in einer Themenwelt ein Fehler oder eine veraltete Information aufgefallen? Gib uns gern kurz Bescheid.{' '}
              <a
                href="/contact"
                onClick={(e) => {
                  if (!shouldHandleClientNavigation(e)) return;
                  e.preventDefault();
                  goToContact();
                }}
                className={`${theme.text} font-medium underline underline-offset-2 hover:opacity-80`}
              >
                Zum Kontaktformular
              </a>
            </p>
          </div>
        </div>
      )}

      {/* KURSARTEN — wie möchtest du lernen? */}
      {(() => {
        const kursarten = SEGMENT_LANDING_CONFIG[segment]?.kursarten || [];
        if (!kursarten.length) return null;
        return (
          <div className="max-w-5xl mx-auto px-4 py-12">
            <h2 className="text-xl font-heading font-bold text-dark mb-1 text-center">Wie möchtest du lernen?</h2>
            <p className="text-gray-500 text-center mb-8">
              Wähle eine Kursart – die Suche öffnet sich mit diesem Thema vorausgewählt.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {kursarten.map((k) => (
                <button
                  key={k.slug}
                  onClick={() => navigateToSearch(k.sauleKey ? { saule: k.sauleKey } : {})}
                  className="bg-white rounded-xl border border-gray-100 shadow-sm p-5 flex flex-col gap-3 hover:shadow-md hover:border-primary/20 transition group text-left"
                >
                  <span className="text-3xl">{k.icon}</span>
                  <div>
                    <div className="font-bold text-dark text-sm mb-0.5">{k.label}</div>
                    <div className="text-xs text-gray-500 leading-relaxed">{k.desc}</div>
                  </div>
                  <div className={`flex items-center gap-1 text-xs font-semibold ${theme.text} mt-auto pt-1`}>
                    Kurse anzeigen <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      {/* SCHNELLEINSTIEG — Vordefinierte Suchen */}
      {config.predefinedSearches && config.predefinedSearches.filter((s) => s.label?.de).length > 0 && (
        <div className="max-w-5xl mx-auto px-4 py-12">
          <h2 className="text-xl font-heading font-bold text-dark mb-1 text-center">
            {sectionTitles.searchesTitle?.[lang] || sectionTitles.searchesTitle?.de || 'Schnelleinstieg'}
          </h2>
          {sectionTitles.searchesSubtitle && (
            <p className="text-gray-500 text-center mb-8">
              {sectionTitles.searchesSubtitle[lang] || sectionTitles.searchesSubtitle.de}
            </p>
          )}
          {!sectionTitles.searchesSubtitle && <div className="mb-8" />}
          <div className="flex flex-wrap gap-3 justify-center">
            {config.predefinedSearches
              .filter((s) => s.label?.de)
              .map((search, i) => {
                const allParams = { ...search.params, ...(search.extraParams || {}) };
                const url = buildSearchUrl(allParams);
                return (
                  <a
                    key={i}
                    href={url}
                    onClick={(e) => {
                      if (!shouldHandleClientNavigation(e)) return;
                      e.preventDefault();
                      handlePredefinedSearch(search);
                    }}
                    className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-full border-2 ${theme.borderLight} ${theme.text} bg-white hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 font-medium text-sm`}
                  >
                    {search.label[lang] || search.label.de}
                    <ArrowRight className="w-4 h-4" />
                  </a>
                );
              })}
          </div>
        </div>
      )}

      {/* AUSBILDUNGSBEREICHE — Directory-Liste */}
      <div className="bg-white py-16">
        <div className="max-w-5xl mx-auto px-4">
          <h2 className="text-2xl font-heading font-bold text-dark mb-2 text-center">{sectionTitles.specialtiesTitle?.[lang] || sectionTitles.specialtiesTitle?.de || 'Ausbildungsbereiche'}</h2>
          <p className="text-gray-500 text-center mb-10">{sectionTitles.specialtiesSubtitle?.[lang] || sectionTitles.specialtiesSubtitle?.de || 'Alle Schwerpunkte auf einen Blick'}</p>

          <div className="divide-y divide-gray-100 border border-gray-100 rounded-2xl overflow-hidden">
            {Object.entries(config.specialtyDescriptions).map(([specLabel, specConfig], i) => {
              const count = specialtyCounts[specLabel] || 0;
              const focuses = getFocusesForSpecialty(specLabel);
              return (
                <button
                  key={specLabel}
                  onClick={() => handleSpecialtyClick(specLabel)}
                  className={`w-full text-left flex items-center gap-5 px-6 py-5 group transition-colors duration-150 ${i % 2 === 0 ? 'bg-white' : 'bg-gray-50/60'} hover:bg-orange-50/50`}
                >
                  {/* Icon */}
                  <span className={`text-2xl w-10 h-10 flex-shrink-0 flex items-center justify-center rounded-xl ${theme.bgLight}`}>
                    {specConfig.icon}
                  </span>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 mb-1">
                      <span className="font-semibold text-dark text-sm group-hover:text-primary transition-colors">{specLabel}</span>
                      {count > 0 && (
                        <span className={`text-xs font-medium ${theme.text} shrink-0`}>{count} {count === 1 ? 'Kurs' : 'Kurse'}</span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 leading-relaxed line-clamp-1 mb-1.5">
                      {specConfig[lang] || specConfig.de}
                    </p>
                    {focuses.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {focuses.slice(0, 4).map(f => (
                          <span key={f} className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                            {f}
                          </span>
                        ))}
                        {focuses.length > 4 && (
                          <span className="text-[10px] text-gray-400">+{focuses.length - 4}</span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Arrow */}
                  <ArrowRight className={`w-4 h-4 flex-shrink-0 text-gray-300 group-hover:${theme.text} group-hover:translate-x-0.5 transition-all duration-150`} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* REGIONAL DISCOVERY SECTION */}
      {config.regionalDiscovery && (
        <RegionalDiscoverySection
          title={config.regionalDiscovery.title?.[lang] || config.regionalDiscovery.title?.de}
          subtitle={config.regionalDiscovery.subtitle?.[lang] || config.regionalDiscovery.subtitle?.de}
          regions={config.regionalDiscovery.regions}
          theme={theme}
          buildSearchUrl={buildSearchUrl}
        />
      )}

      {/* EDITORIAL GUIDANCE SECTIONS */}
      {config.editorialSections && config.editorialSections.length > 0 && (
        <div className="max-w-3xl mx-auto px-4 py-14">
          <div className="space-y-10">
            {config.editorialSections.map((section, i) => (
              <div key={i}>
                <h2 className="text-xl font-heading font-bold text-dark mb-3">
                  {section.heading[lang] || section.heading.de}
                </h2>
                {section.intro && (
                  <p className="text-gray-600 leading-relaxed mb-3">
                    {section.intro[lang] || section.intro.de}
                  </p>
                )}
                {section.items && (
                  section.isOrdered ? (
                    <ol className="list-decimal space-y-1.5 text-gray-600 mb-3 pl-5">
                      {(section.items[lang] || section.items.de).map((item, j) => (
                        <li key={j} className="leading-relaxed">{item}</li>
                      ))}
                    </ol>
                  ) : (
                    <ul className="list-disc space-y-1.5 text-gray-600 mb-3 pl-5">
                      {(section.items[lang] || section.items.de).map((item, j) => (
                        <li key={j} className="leading-relaxed">{item}</li>
                      ))}
                    </ul>
                  )
                )}
                {section.closing && (
                  <p className="text-gray-600 leading-relaxed">
                    {section.closing[lang] || section.closing.de}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* FAQ SECTION */}
      {config.faqs && config.faqs.length > 0 && (
        <div className="max-w-3xl mx-auto px-4 py-16">
          <div className="flex items-center justify-center gap-2 mb-8">
            <HelpCircle className={`w-6 h-6 ${theme.text}`} />
            <h2 className="text-2xl font-heading font-bold text-dark">{sectionTitles.faqTitle?.[lang] || sectionTitles.faqTitle?.de || 'Häufige Fragen'}</h2>
          </div>
          <div className="space-y-3">
            {config.faqs.map((faq, i) => (
              <div key={i} className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                <button
                  id={`bereich-faq-btn-${i}`}
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  aria-expanded={openFaq === i}
                  aria-controls={`bereich-faq-panel-${i}`}
                  className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-gray-50 transition-colors"
                >
                  <span className="font-medium text-dark text-sm pr-4">{faq.q[lang] || faq.q.de}</span>
                  <ChevronDown className={`w-5 h-5 text-gray-400 flex-shrink-0 transition-transform duration-200 ${openFaq === i ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {openFaq === i && (
                  <div id={`bereich-faq-panel-${i}`} role="region" aria-labelledby={`bereich-faq-btn-${i}`} className="px-6 pb-4 text-sm text-gray-600 leading-relaxed border-t border-gray-50 pt-3">
                    {faq.a[lang] || faq.a.de}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TRUST SECTION */}
      {config.trustLogos && config.trustLogos.length > 0 && (
        <div className="bg-white py-16">
          <div className="max-w-4xl mx-auto px-4">
            <div className="flex items-center justify-center gap-2 mb-8">
              <Award className={`w-6 h-6 ${theme.text}`} />
              <h2 className="text-2xl font-heading font-bold text-dark">{sectionTitles.trustTitle?.[lang] || sectionTitles.trustTitle?.de || 'Qualität & Anerkennung'}</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {config.trustLogos.map((logo, i) => (
                <div key={i} className={`text-center p-6 rounded-xl ${theme.bgLight} border ${theme.borderLight}`}>
                  <div className={`w-12 h-12 rounded-full ${theme.bgSolid} text-white flex items-center justify-center mx-auto mb-3`}>
                    <Award className="w-6 h-6" />
                  </div>
                  <h3 className="font-bold text-dark mb-2">{logo.name}</h3>
                  <p className="text-sm text-gray-600">{logo.description[lang] || logo.description.de}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* CTA FOOTER */}
      <div className={`py-12 ${theme.bgLight}`}>
        <div className="max-w-4xl mx-auto px-4 text-center">
          <h2 className="text-xl font-heading font-bold text-dark mb-3">{sectionTitles.ctaTitle?.[lang] || sectionTitles.ctaTitle?.de || 'Bereit für den nächsten Schritt?'}</h2>
          <p className="text-gray-600 mb-6">{sectionTitles.ctaSubtitle?.[lang] || sectionTitles.ctaSubtitle?.de || `Entdecke alle ${totalCourses} Kurse in diesem Bereich.`}</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              onClick={() => navigateToSearch()}
              className={`inline-flex items-center gap-2 px-8 py-3 rounded-full font-bold text-white ${theme.bgSolid} hover:opacity-90 transition-opacity shadow-lg`}
            >
              {sectionTitles.ctaButton?.[lang] || sectionTitles.ctaButton?.de || 'Alle Kurse anzeigen'}
              <ArrowRight className="w-5 h-5" />
            </button>
            {config.ctaLinks && config.ctaLinks.map((link, i) => {
              const url = buildSearchUrl(link.params);
              return (
                <a
                  key={i}
                  href={url}
                  onClick={(e) => {
                    if (!shouldHandleClientNavigation(e)) return;
                    e.preventDefault();
                    navigateToSearch(link.params);
                  }}
                  className={`inline-flex items-center gap-2 px-6 py-3 rounded-full font-semibold border-2 ${theme.borderLight} ${theme.text} bg-white hover:shadow-md hover:-translate-y-0.5 transition-all duration-200`}
                >
                  {link.label[lang] || link.label.de}
                  <ArrowRight className="w-4 h-4" />
                </a>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
