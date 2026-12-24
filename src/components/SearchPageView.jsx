import React, { useEffect, useMemo, useRef, useCallback, Suspense } from 'react';
import { Award, Building2, Search, ChevronRight, ChevronDown, Filter, User, X, Shield, MapPin, CheckCircle, Loader, Bell, ArrowDown, Sparkles, Bookmark, BookmarkCheck, CreditCard, Info, EyeOff, Briefcase, Palette, Smile, BookOpen, Compass, SearchX, AlertTriangle, RotateCcw, Mail, Map as MapIcon, List as ListIcon } from 'lucide-react';
import { LocationDropdown, LanguageDropdown, DeliveryTypeFilter, SaeulenFilter, KursartFilter } from './Filters';
import { PRIVAT_KURSART_ICONS, KINDER_KURSART_ICONS } from '../lib/kursartIcons';
import { Globe } from 'lucide-react';
import { CANTON_ABBR, CATEGORY_TYPES, AGE_GROUPS, COURSE_LEVELS, DELIVERY_TYPES, SEGMENT_CONFIG, TYPE_DISPLAY_LABELS, NEW_TAXONOMY } from '../lib/constants';
import { PRIVAT_KURSART_GROUPS, KINDER_KURSART_GROUPS, getKursartFilterLabel } from '../lib/kursartGroups';
import { formatPriceCHF, getPriceLabel } from '../lib/formatPrice';
import { useTaxonomy } from '../hooks/useTaxonomy';
import { BASE_URL, buildCoursePath } from '../lib/siteConfig';
import { getBereichByAreaSlug, getBereichUrl } from '../lib/bereichLandingConfig';
import { SEARCH_STRINGS } from '../lib/searchStrings';
import { getNormalizedDeliveryTypes } from '../lib/courseMetadata';
import { fetchPublishedThemeWorldAreaLabels } from '../lib/themeWorldService';
import { trackCourseCardCta, trackSearch } from '../lib/analytics';
import { trackContentsquareSearchFilterApplied } from '../lib/contentsquare';
import { getSearchHeader } from '../lib/searchHeaderConfig';
import { getSearchAreaSlugs } from '../lib/searchAreaAliases';
import { getTopicHubPageForSearchState } from '../lib/topicHubPages';
import TeamEventBanner from './TeamEventBanner';
import BoxCourseCard from './BoxCourseCard';
import { filterBoxCardsForUnifiedSearch, toBoxSearchItem } from '../lib/boxCoursePublic';
import { useBoxCourseCards } from '../lib/useBoxCourseCards';
import { isKursInABoxEnabled } from '../lib/kursInABox';
import CourseWishPrompt from './CourseWishPrompt';
import { wishPromptVariant } from '../lib/courseWish';
import { sortCoursesByRelevance, stableSeed } from '../lib/searchRelevance';
import { SectionMarker } from './SectionMarker';
import { SEGMENT_VISUALS, SEG_BORDER_60 } from '../lib/segmentVisuals';
import RadiusSearchPanel from './RadiusSearchPanel';
import MapErrorBoundary from './MapErrorBoundary';
import { buildMapMarkers, countGeoStatuses } from '../lib/courseGeo';

// --- SCHRITTWEISES LADEN DER TREFFERLISTE ---
// Gefiltert, sortiert und gezählt wird weiterhin über ALLE passenden Kurse
// (Umkreis, Relevanz-Sortierung, Filteroptionen und Karte brauchen die ganze
// Treffermenge). Nur das Rendering der Kurskarten ist auf 24 begrenzt, damit
// die Seite auf dem Handy nicht hunderte Karten gleichzeitig aufbauen muss.
const SEARCH_PAGE_SIZE = 24;

// Merkt sich (nur im Arbeitsspeicher dieses Tabs) wie viele Karten für welche
// Suche sichtbar waren. Wer von Karte 40 in einen Kurs und wieder zurück geht,
// landet so wieder in derselben Liste statt nur bei den ersten 24.
let rememberedResultsPage = null;

// Die Kartenbibliothek wird erst geladen, wenn die Kartenansicht geöffnet wird.
// Besucher, die nur die Liste nutzen, laden kein Kartenpaket.
const CourseMap = React.lazy(() => import('./CourseMap'));

import { DEFAULT_COURSE_IMAGE } from '../lib/imageUtils';
const fallbackImage = DEFAULT_COURSE_IMAGE;

// Map URL slugs to database slugs (URL uses legacy slugs, DB uses new consolidated slugs)
const URL_TO_DB_TYPE = {
    'beruflich': 'professionell',
    'privat_hobby': 'privat',
    'kinder_jugend': 'kinder',
    // Also support direct mapping if already using new slugs
    'professionell': 'professionell',
    'privat': 'privat',
    'kinder': 'kinder'
};

// Inverse von URL_TO_DB_TYPE: DB-Typ eines Kurses -> Segment-Key fuer SEGMENT_VISUALS
// (dezente linke Bereichslinie auf Ergebnis-Karten + Legende bei gemischten Treffern).
const DB_TYPE_TO_SEGMENT = {
    professionell: 'beruflich',
    privat: 'privat_hobby',
    kinder: 'kinder_jugend',
};

// ---------------------------------------------------------------------------
// Segment context metadata (used by the auto-type hint bar)
// ---------------------------------------------------------------------------
const SEGMENT_META = {
    beruflich:     { title: 'Beruf & Karriere', subtitle: 'Finde Weiterbildungen, Zertifikate und Ausbildungen für deine Karriere.', landingUrl: '/professional', landingLabel: 'Übersicht Beruf & Karriere' },
    professionell: { title: 'Beruf & Karriere', subtitle: 'Finde Weiterbildungen, Zertifikate und Ausbildungen für deine Karriere.', landingUrl: '/professional', landingLabel: 'Übersicht Beruf & Karriere' },
    privat_hobby:  { title: 'Privat & Hobby',  subtitle: 'Entdecke Kurse – vom Schnupperabend bis zum Wochenkurs.',                landingUrl: '/private',       landingLabel: 'Übersicht Privat & Hobby' },
    privat:        { title: 'Privat & Hobby',  subtitle: 'Entdecke Kurse – vom Schnupperabend bis zum Wochenkurs.',                landingUrl: '/private',       landingLabel: 'Übersicht Privat & Hobby' },
    kinder_jugend: { title: 'Kinder & Jugend', subtitle: 'Betreute Kurse und Camps, passend zum Alter deines Kindes.',            landingUrl: '/children',      landingLabel: 'Übersicht Kinder & Jugend' },
    kinder:        { title: 'Kinder & Jugend', subtitle: 'Betreute Kurse und Camps, passend zum Alter deines Kindes.',            landingUrl: '/children',      landingLabel: 'Übersicht Kinder & Jugend' },
};
// Canonical URL key for each type slug
const CANONICAL_SEGMENT = {
    beruflich: 'beruflich', professionell: 'beruflich',
    privat_hobby: 'privat_hobby', privat: 'privat_hobby',
    kinder_jugend: 'kinder_jugend', kinder: 'kinder_jugend',
};
const OTHER_SEGMENTS = [
    { key: 'beruflich',    label: 'Beruf & Karriere' },
    { key: 'privat_hobby', label: 'Privat & Hobby' },
    { key: 'kinder_jugend', label: 'Kinder & Jugend' },
];

// Sehr kurze, einzeilige Kurzbeschreibung fuer die kompakten Bereichs-Karten in der
// Suchuebersicht-Sidebar (bewusst kuerzer als die Home-Card-Saetze in constants.js).
const SEGMENT_SHORT_DESC = {
    beruflich: 'Kurse & Weiterbildung',
    privat_hobby: 'Hobby & Freizeit',
    kinder_jugend: 'Kurse & Camps',
};

// ---------------------------------------------------------------------------

/** Bezahlte Verzeichnis-Pakete → Abzeichen «KursNavi-Partner». */
const PAID_PROVIDER_TIERS = new Set(['pro', 'premium', 'enterprise']);

const SearchPageView = ({
    courses,
    filteredCoursesPreCategory,
    searchQuery, setSearchQuery,
    searchType, setSearchType,
    searchArea, setSearchArea,
    searchSpecialty, setSearchSpecialty,
    searchFocus, setSearchFocus,
    selectedLocations, setSelectedLocations, locMenuOpen, setLocMenuOpen, locMenuRef,
    loading, filteredCourses: directoryFilteredCourses, setSelectedCourse, setView,
    t, filterDateFrom, setFilterDateFrom, filterDateTo, setFilterDateTo, filterPriceMax, setFilterPriceMax, filterLevel, setFilterLevel, filterPro, setFilterPro, filterDirectBooking, setFilterDirectBooking,
    selectedLanguages, setSelectedLanguages, langMenuOpen, setLangMenuOpen, langMenuRef,
    selectedDeliveryTypes, setSelectedDeliveryTypes, deliveryMenuOpen, setDeliveryMenuOpen, deliveryMenuRef,
    savedCourseIds, onToggleSaveCourse,
    user,
    selectedSaule, setSelectedSaule,
    selectedKursart, setSelectedKursart,
    fetchError, onRetry,
    setSelectedCatPath,
    autoType, setAutoType,
    // --- Umkreissuche und Kartenansicht ---
    radiusOrigin, setRadiusOrigin, radiusKm, setRadiusKm, radiusActive, radiusCantons, onResetRadius,
    placesIndex, placesLoading, placesError, placesReady, onEnsurePlaces, resolveCourseGeo,
    coursesBeforeRadius,
    mapView, setMapView,
}) => {

    // --- EINE gemeinsame Trefferliste (Kurs-in-a-Box nur mit Schalter) ---
    // Aktive Kurs-in-a-Box-Kurse werden mit denselben Filtern geprüft und
    // gleichwertig in die Liste gemischt. Sie haben keinen Hervorhebungs-Bonus:
    // bezahlte Partner (is_prio) bleiben innerhalb einer Relevanzstufe vorne.
    // Ab hier meint «filteredCourses» diese gemeinsame Liste.
    const { cards: boxCards } = useBoxCourseCards();
    const boxSearchItems = useMemo(() => {
        if (!boxCards.length) return [];
        const locations = (selectedLocations || []).map((loc) => (
            loc === 'Online' || loc === 'Ausland' ? loc : (CANTON_ABBR[loc] || loc)
        ));
        return filterBoxCardsForUnifiedSearch(boxCards, {
            query: searchQuery,
            type: searchType,
            areaSlugs: getSearchAreaSlugs(searchArea),
            narrowCategory: Boolean(searchSpecialty || searchFocus || selectedSaule || selectedKursart),
            locations,
            deliveryTypes: selectedDeliveryTypes,
            dateFrom: filterDateFrom,
            dateTo: filterDateTo,
            priceMax: filterPriceMax,
            levelSet: Boolean(filterLevel && filterLevel !== 'All'),
            proOnly: Boolean(filterPro),
            languages: selectedLanguages,
            radiusActive: Boolean(radiusActive),
        }).map(toBoxSearchItem);
    }, [boxCards, searchQuery, searchType, searchArea, searchSpecialty, searchFocus, selectedSaule, selectedKursart,
        selectedLocations, selectedDeliveryTypes, filterDateFrom, filterDateTo, filterPriceMax, filterLevel, filterPro,
        selectedLanguages, radiusActive]);
    const filteredCourses = useMemo(
        () => (boxSearchItems.length ? [...(directoryFilteredCourses || []), ...boxSearchItems] : (directoryFilteredCourses || [])),
        [directoryFilteredCourses, boxSearchItems],
    );
    const showProviderBadges = isKursInABoxEnabled();
    // «Kurs wünschen» gehört zu Kurs-in-a-Box (Übergabe in den Kurs-Assistenten).
    const showWishPrompt = showProviderBadges;

    // Ref used as the scroll-margin anchor for the results column (no auto-scroll-into-view
    // happens anymore — users stay put while refining filters and scroll down themselves once
    // they're done).
    const resultsRef = useRef(null);
    // Price validation error state
    const [priceError, setPriceError] = React.useState(false);

    // "Weitere Filter" expand/collapse — auto-open if any secondary filter is active via URL on load
    const [showMoreFilters, setShowMoreFilters] = React.useState(() => {
        if (typeof window === 'undefined') return false;
        const p = new URLSearchParams(window.location.search);
        return !!(p.get('lang') || p.get('price') || (p.get('level') && p.get('level') !== 'All') || p.get('pro') || p.get('booking') || p.get('delivery') || p.get('from') || p.get('to') || p.get('saule') || p.get('kursart'));
    });

    // autoType: Homepage sent user here with an auto-detected segment — show a switch hint.
    // Driven by App.jsx state (via prop) so it works correctly on SPA navigation without remount.
    const [isAutoType, setIsAutoType] = React.useState(autoType ?? false);
    React.useEffect(() => { setIsAutoType(autoType ?? false); }, [autoType]);

    // Auto-open "Weitere Filter" when secondary filters become active via in-app navigation.
    // The lazy init above handles direct page loads; this effect handles subsequent prop changes
    // (e.g. user navigates from /search to /search?price=200&pro=1 within the SPA).
    React.useEffect(() => {
        if (filterPriceMax || filterPro || filterDirectBooking || selectedLanguages.length > 0 || (filterLevel && filterLevel !== 'All') || selectedDeliveryTypes.length > 0 || filterDateFrom || filterDateTo || selectedSaule || selectedKursart) {
            setShowMoreFilters(true);
        }
    }, [filterPriceMax, filterPro, filterDirectBooking, selectedLanguages, filterLevel, selectedDeliveryTypes, filterDateFrom, filterDateTo, selectedSaule, selectedKursart]);

    // Load taxonomy from DB
    const { areas: dbAreas } = useTaxonomy();

    // Published dynamic theme world labels: area_slug → readable label (loaded once on mount)
    const [themeWorldLabels, setThemeWorldLabels] = React.useState(null);
    React.useEffect(() => {
        fetchPublishedThemeWorldAreaLabels().then(setThemeWorldLabels).catch(() => {});
    }, []);

    // Helper to get area label from DB taxonomy
    // Fallback-Reihenfolge (Phase 8.11):
    //   1. DB-Taxonomie (taxonomy_level2)
    //   2. Statische Taxonomie-Konstanten (NEW_TAXONOMY)
    //   3. Legacy-Bereichskonfiguration (bereichLandingConfig)
    //   4. Publizierte dynamische Themenwelt: search_config.area_label_de
    //   5. title_de der Themenwelt als letzter dynamischer Fallback
    //   6. Technischer area_slug als Notfall-Fallback
    const getAreaLabelFromDB = (areaSlug) => {
        if (!areaSlug) return '';
        // 1. Try exact match on slug (DB mode) or string id (fallback mode has no slug field)
        let area = dbAreas.find(a => a.slug === areaSlug || String(a.id) === areaSlug);
        // Try safe partial match (guard against undefined slug in fallback mode)
        if (!area) {
            area = dbAreas.find(a => {
                const s = a.slug || (typeof a.id === 'string' ? a.id : '');
                return s && (s.startsWith(areaSlug) || areaSlug.startsWith(s));
            });
        }
        if (area?.label_de) return area.label_de;
        // 2. Fallback: hardcoded taxonomy constants (always available, no DB needed)
        for (const typeData of Object.values(NEW_TAXONOMY)) {
            if (typeData[areaSlug]?.label?.de) return typeData[areaSlug].label.de;
        }
        // 3. Fallback: legacy bereich config (covers static theme world area slugs)
        const bereichEntry = getBereichByAreaSlug(areaSlug);
        if (bereichEntry?.title?.de) return bereichEntry.title.de.split(' - ')[0];
        // 4+5. Fallback: published dynamic theme world label (area_label_de or title_de)
        if (themeWorldLabels) {
            const twLabel = themeWorldLabels.get(areaSlug);
            if (twLabel) return twLabel;
        }
        // 6. Last resort: technical area slug
        return areaSlug;
    };

    // Themen-Übersicht (/courses/kunst, /courses/kreativitaet): genau deren
    // Bereich, sonst kein Filter → eigene Adresse als Canonical statt /search.
    const topicHub = getTopicHubPageForSearchState({
        searchType, searchArea, searchQuery, searchSpecialty, searchFocus, selectedLocations,
        filterDateFrom, filterDateTo, filterPriceMax, filterLevel, filterPro, filterDirectBooking,
        selectedLanguages, selectedDeliveryTypes, selectedSaule, selectedKursart, radiusActive,
    });

    // --- SEO LOGIC: Zero-Result Rule + Dynamic Meta Tags ---
    useEffect(() => {
        if (loading) return; // Wait for data

        // Build dynamic title and description
        const typeLabel = searchType ? (CATEGORY_TYPES?.[searchType]?.de || searchType) : 'Alle Kurse';

        // Use DB taxonomy for area label
        const areaLabel = searchArea ? getAreaLabelFromDB(searchArea) : '';

        const locationLabel = selectedLocations.length > 0 ? selectedLocations[0] : 'Schweiz';

        const pageTitle = topicHub
            ? topicHub.title
            : searchQuery
            ? `${searchQuery} - Kurssuche | KursNavi`
            : areaLabel
                ? `${areaLabel} in ${locationLabel} | KursNavi`
                : `${typeLabel} in ${locationLabel} | KursNavi`;

        const pageDescription = topicHub
            ? topicHub.description
            : filteredCourses.length > 0
            ? `${filteredCourses.length} ${areaLabel || typeLabel} in ${locationLabel} finden. Angebote vergleichen und unverbindlich anfragen auf KursNavi.`
            : `Finde Kurse in ${locationLabel} - Der Schweizer Kursmarktplatz für Weiterbildung, Freizeit und Kinderkurse.`;

        document.title = pageTitle;

        // Meta Description
        let metaDescTag = document.querySelector('meta[name="description"]');
        if (!metaDescTag) {
            metaDescTag = document.createElement('meta');
            metaDescTag.name = 'description';
            document.head.appendChild(metaDescTag);
        }
        metaDescTag.content = pageDescription;

        // OG Tags
        const ogTags = {
            'og:title': pageTitle,
            'og:description': pageDescription,
            'og:url': topicHub ? `${BASE_URL}${topicHub.path}` : window.location.href,
            'og:type': 'website',
            'og:image': `${BASE_URL}/og-default.png`,
            'og:locale': 'de_CH',
            'og:site_name': 'KursNavi',
            'twitter:card': 'summary',
            'twitter:title': pageTitle,
            'twitter:description': pageDescription
        };

        const createdTags = [];
        Object.entries(ogTags).forEach(([property, content]) => {
            let tag = document.querySelector(`meta[property="${property}"]`) || document.querySelector(`meta[name="${property}"]`);
            if (!tag) {
                tag = document.createElement('meta');
                if (property.startsWith('twitter:')) {
                    tag.name = property;
                } else {
                    tag.setAttribute('property', property);
                }
                document.head.appendChild(tag);
                createdTags.push(tag);
            }
            tag.content = content;
        });

        // Robots meta tag (Zero-Result Rule)
        let robotsMeta = document.querySelector('meta[name="robots"]');
        let createdRobotsMeta = false;
        if (!robotsMeta) {
            robotsMeta = document.createElement('meta');
            robotsMeta.name = "robots";
            document.head.appendChild(robotsMeta);
            createdRobotsMeta = true;
        }

        // Während des initialen Ladens ist eine leere Ergebnisliste kein echter
        // Nulltreffer. Die statische /search-Seite ist indexierbar; ein
        // vorübergehendes noindex würde Google je nach Render-Zeitpunkt ein
        // falsches Signal geben.
        if (!loading && filteredCourses.length === 0) {
            // 3.1 Empty Category/Search -> NOINDEX
            robotsMeta.content = "noindex,follow";
        } else {
            // Has Results -> INDEX
            robotsMeta.content = "index,follow";
        }

        // Canonical URL (strip filter params to avoid duplicate content)
        let canonicalTag = document.querySelector('link[rel="canonical"]');
        let createdCanonical = false;
        if (!canonicalTag) {
            canonicalTag = document.createElement('link');
            canonicalTag.rel = 'canonical';
            document.head.appendChild(canonicalTag);
            createdCanonical = true;
        }
        canonicalTag.href = `${BASE_URL}${topicHub ? topicHub.path : '/search'}`;

        // Clean up stale hreflang tags
        document.querySelectorAll('link[rel="alternate"][hreflang]').forEach(tag => tag.remove());

        // Cleanup: Remove created tags and reset robots on unmount
        return () => {
            createdTags.forEach(tag => tag.remove());
            if (createdCanonical && canonicalTag) canonicalTag.remove();
            if (createdRobotsMeta && robotsMeta) {
                robotsMeta.remove();
            } else if (robotsMeta) {
                robotsMeta.content = "index,follow";
            }
        };
    }, [filteredCourses.length, loading, searchQuery, searchType, searchArea, selectedLocations, topicHub]);

    // GA4: Track search when results are loaded
    useEffect(() => {
        if (loading) return;
        trackSearch(searchQuery, filteredCourses.length);
    }, [filteredCourses.length, loading, searchQuery]);

    // Contentsquare filter signal. Values stay local and are never sent with the event.
    const filterStateSignature = JSON.stringify([
        searchType || '', searchArea || '', searchSpecialty || '', searchFocus || '',
        selectedLocations || [], Boolean(searchQuery?.trim()),
        filterDateFrom || '', filterDateTo || '', filterPriceMax || '', filterLevel || 'All',
        Boolean(filterPro), Boolean(filterDirectBooking), selectedLanguages || [],
        selectedDeliveryTypes || [], selectedSaule || '', selectedKursart || '',
    ]);
    const previousFilterStateRef = useRef(null);
    useEffect(() => {
        if (loading) return;
        if (previousFilterStateRef.current !== null && previousFilterStateRef.current !== filterStateSignature) {
            trackContentsquareSearchFilterApplied();
        }
        previousFilterStateRef.current = filterStateSignature;
    }, [filterStateSignature, loading]);

    // Hinweis: Hier wurden früher für JEDE angezeigte Kurskarte Zeilen in
    // course_views geschrieben ("impression"). Das erzeugte pro Suchaufruf
    // Dutzende bis Hunderte Zeilen (auch von Bots) und ist abgeschaltet.
    // Gezählt wird nur noch auf der Kursdetailseite (DetailView).

    // Helper: Build label lookup map from all_categories (before filter logic)
    const labelMap = React.useMemo(() => {
        const map = { types: {}, areas: {} };
        courses.forEach(c => {
            if (Array.isArray(c.all_categories)) {
                c.all_categories.forEach(cat => {
                    if (cat.category_type && cat.category_type_label) {
                        map.types[cat.category_type] = cat.category_type_label;
                    }
                    if (cat.category_area && cat.category_area_label) {
                        map.areas[cat.category_area] = cat.category_area_label;
                    }
                });
            }
        });
        return map;
    }, [courses]);

    // --- DYNAMIC FILTER LOGIC (Hide empty categories) ---
    // Use filteredCoursesPreCategory (text search + non-category filters already applied)
    // so that category dropdowns only show options that exist in the current search results.
    // Fallback to published courses if prop not available (e.g. other pages).
    const baseCourses = filteredCoursesPreCategory || courses.filter(c => c.status === 'published');

    // Fixed order for Level 1 (Types): Professionell, Privat, Kinder
    const typeOrder = ['professionell', 'privat', 'kinder'];
    const availableTypes = [...new Set(
        baseCourses.flatMap(c => {
            if (Array.isArray(c.all_categories) && c.all_categories.length > 0) {
                return c.all_categories.map(cat => cat.category_type).filter(Boolean);
            }
            return [];
        })
    )].sort((a, b) => {
        const aIdx = typeOrder.indexOf(a);
        const bIdx = typeOrder.indexOf(b);
        if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
        if (aIdx !== -1) return -1;
        if (bIdx !== -1) return 1;
        return a.localeCompare(b, 'de');
    });

    // Map URL slug to DB slug for filtering
    const dbSearchType = searchType ? (URL_TO_DB_TYPE[searchType] || searchType) : '';
    const searchAreaSlugs = getSearchAreaSlugs(searchArea);

    // Level 2-4: Alphabetically sorted by label
    // Only include area slugs that exist in the DB taxonomy (prevents stale/old slugs from appearing)
    const dbAreaSlugSet = new Set(dbAreas.map(a => a.slug).filter(Boolean));
    const availableAreas = [...new Set(
        baseCourses.flatMap(c => {
            const areas = [];
            if (Array.isArray(c.all_categories) && c.all_categories.length > 0) {
                c.all_categories.forEach(cat => {
                    if ((!dbSearchType || cat.category_type === dbSearchType) && cat.category_area) {
                        areas.push(cat.category_area);
                    }
                });
            }
            // Fallback for courses using top-level fields (old schema / migration)
            if (areas.length === 0 && c.category_area) {
                const topDbType = URL_TO_DB_TYPE[c.category_type] || c.category_type;
                if (!dbSearchType || topDbType === dbSearchType || c.category_type === dbSearchType) {
                    areas.push(c.category_area);
                }
            }
            return areas;
        })
    )].filter(slug => dbAreaSlugSet.size === 0 || dbAreaSlugSet.has(slug)).sort((a, b) => {
        // Sort by label (German alphabetical)
        const labelA = labelMap.areas[a] || a;
        const labelB = labelMap.areas[b] || b;
        return labelA.localeCompare(labelB, 'de');
    });

    const availableSpecialties = [...new Set(
        baseCourses.flatMap(c => {
            const specialties = [];
            if (Array.isArray(c.all_categories) && c.all_categories.length > 0) {
                c.all_categories.forEach(cat => {
                    const typeMatch = !dbSearchType || cat.category_type === dbSearchType;
                    const areaMatch = !searchArea || searchAreaSlugs.includes(cat.category_area);
                    if (typeMatch && areaMatch && (cat.category_specialty || cat.category_specialty_label)) {
                        specialties.push(cat.category_specialty_label || cat.category_specialty);
                    }
                });
            }
            return specialties;
        })
    )].sort((a, b) => a.localeCompare(b, 'de'));

    const availableFocuses = [...new Set(
        baseCourses.flatMap(c => {
            const focuses = [];
            if (Array.isArray(c.all_categories) && c.all_categories.length > 0) {
                c.all_categories.forEach(cat => {
                    const typeMatch = !dbSearchType || cat.category_type === dbSearchType;
                    const areaMatch = !searchArea || searchAreaSlugs.includes(cat.category_area);
                    const specMatch = !searchSpecialty ||
                        cat.category_specialty_label === searchSpecialty ||
                        cat.category_specialty === searchSpecialty;
                    if (typeMatch && areaMatch && specMatch && (cat.category_focus || cat.category_focus_label)) {
                        focuses.push(cat.category_focus_label || cat.category_focus);
                    }
                });
            }
            return focuses;
        })
    )].sort((a, b) => a.localeCompare(b, 'de'));

    // FIX 4: Auto-reset focus when no focus options exist for the current specialty
    // (e.g. user switches specialty to one without focus options, or area changes)
    React.useEffect(() => {
        if (searchFocus && availableFocuses.length === 0) {
            setSearchFocus('');
        }
    }, [searchFocus, availableFocuses.length, setSearchFocus]);

    // Deep-link: when spec or focus is in URL but area is missing, auto-derive area from courses.
    // Placed here (after baseCourses/dbSearchType) so the deps array evaluates correctly.
    React.useEffect(() => {
        if (!searchArea && baseCourses.length > 0 && (searchSpecialty || searchFocus)) {
            const areasForFilter = [...new Set(baseCourses.flatMap(c => {
                if (!Array.isArray(c.all_categories)) return [];
                return c.all_categories
                    .filter(cat => {
                        const typeMatch = !dbSearchType || cat.category_type === dbSearchType;
                        const specMatch = searchSpecialty &&
                            (cat.category_specialty_label === searchSpecialty || cat.category_specialty === searchSpecialty);
                        const focusMatch = searchFocus &&
                            (cat.category_focus_label === searchFocus || cat.category_focus === searchFocus);
                        return typeMatch && (specMatch || focusMatch) && cat.category_area;
                    })
                    .map(cat => cat.category_area);
            }))];
            if (areasForFilter.length === 1) {
                setSearchArea(areasForFilter[0]);
            } else {
                // Ambiguous (multiple areas) or not found — clear orphaned filters
                setSearchSpecialty('');
                setSearchFocus('');
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchSpecialty, searchFocus, searchArea, baseCourses.length, dbSearchType]);

    const getLabel = (key, scope) => {
        if (!key) return '';

        if (scope === 'type') {
            // Use consistent display labels matching header/navigation
            if (TYPE_DISPLAY_LABELS[key]) return TYPE_DISPLAY_LABELS[key];
            // Fallback to labelMap or CATEGORY_TYPES constant
            if (labelMap.types[key]) return labelMap.types[key];
            return CATEGORY_TYPES?.[key]?.de || key;
        }
        if (scope === 'age') return AGE_GROUPS?.[key]?.de || key;

        if (scope === 'area') {
            // First check labelMap from all_categories (new schema)
            if (labelMap.areas[key]) return labelMap.areas[key];
            // Use DB taxonomy
            return getAreaLabelFromDB(key);
        }

        // specialties und focuses sind bereits Labels aus DB
        if (scope === 'specialty') return key;
        if (scope === 'focus') return key;

        return key;
    };


    // getPriceLabel imported from '../lib/formatPrice'

    // --- HELPER: Check if course is sold out (all events full) ---
    const isSoldOut = (course) => {
        if (course.booking_type !== 'platform') return false;

        let events = [];
        if (course.course_events && course.course_events.length > 0) {
            events = course.course_events;
        } else if (course.start_date) {
            events = [{
                max_participants: course.max_participants || 0,
                bookings: course.bookings || []
            }];
        }

        if (events.length === 0) return false;

        return events.every(ev => {
            const max = ev.max_participants || 0;
            if (max === 0) return false; // Unlimited capacity
            const bookedCount = Array.isArray(ev.bookings)
                ? (ev.bookings[0]?.count || ev.bookings.length)
                : (ev.bookings?.count || 0);
            return bookedCount >= max;
        });
    };

    const resetFilters = useCallback(() => {
        // searchType is NOT reset — it is segment context, not a filter
        setSearchArea(""); setSearchSpecialty(""); setSearchFocus("");
        setSelectedLocations([]); setSearchQuery(""); setFilterDateFrom(""); setFilterDateTo(""); setFilterPriceMax(""); setFilterLevel("All"); setFilterPro(false); setFilterDirectBooking(false);
        if (setSelectedSaule) setSelectedSaule("");
        if (setSelectedKursart) setSelectedKursart("");
        if (setSelectedLanguages) setSelectedLanguages([]);
        if (setSelectedDeliveryTypes) setSelectedDeliveryTypes([]);
        if (setSelectedCatPath) setSelectedCatPath([]);
        // Der Umkreis ist ein Filter wie jeder andere — «Alle zurücksetzen»
        // entfernt ihn mit. Daneben gibt es im Umkreis-Feld weiterhin ein
        // eigenes Zurücksetzen, das nur den Umkreis betrifft.
        if (onResetRadius) onResetRadius();
    }, [setSearchArea, setSearchSpecialty, setSearchFocus, setSelectedLocations, setSearchQuery, setFilterDateFrom, setFilterDateTo, setFilterPriceMax, setFilterLevel, setFilterPro, setFilterDirectBooking, setSelectedSaule, setSelectedKursart, setSelectedLanguages, setSelectedDeliveryTypes, setSelectedCatPath, onResetRadius]);

    const clearSearchText = useCallback(() => {
        setSearchQuery("");
    }, [setSearchQuery]);

    // --- "BEREICHE ENTDECKEN" BROWSE-KONTEXT ---
    // Nutzt dieselbe Kategorie-Auswahl (searchType/Area/Specialty/Focus) wie die bestehende
    // Filterkaskade weiter unten im Filterbereich — beide schreiben/lesen denselben State und
    // bleiben dadurch automatisch synchron, ohne eine zweite parallele Suchlogik zu benötigen.
    const canonSegKey = CANONICAL_SEGMENT[searchType] || null;

    const selectSegmentBrowse = (segKey) => {
        const params = new URLSearchParams(window.location.search);
        params.set('type', segKey);
        params.delete('autoType'); params.delete('area'); params.delete('spec'); params.delete('focus');
        window.history.pushState({ view: 'search' }, '', '/search?' + params.toString());
        setSearchType(segKey);
        setSearchArea(''); setSearchSpecialty(''); setSearchFocus('');
        setIsAutoType(false);
        if (setAutoType) setAutoType(false);
    };
    const resetToAllSegmentsBrowse = () => {
        const params = new URLSearchParams(window.location.search);
        params.delete('type'); params.delete('autoType'); params.delete('area'); params.delete('spec'); params.delete('focus');
        window.history.pushState({ view: 'search' }, '', '/search' + (params.toString() ? '?' + params.toString() : ''));
        setSearchType(''); setSearchArea(''); setSearchSpecialty(''); setSearchFocus('');
    };
    const showAllInTypeBrowse = () => { setSearchArea(''); setSearchSpecialty(''); setSearchFocus(''); };
    const showAllInAreaBrowse = () => { setSearchSpecialty(''); setSearchFocus(''); };
    const showAllInSpecialtyBrowse = () => { setSearchFocus(''); };

    // Count active secondary filters (Kursformat, Kursart, Säulen, Datum, Kurssprache, Preis, Niveau, Verifiziert, Direktbuchung)
    const secondaryFilterCount = [
        selectedDeliveryTypes.length > 0,
        !!filterDateFrom,
        !!filterDateTo,
        filterPriceMax && filterPriceMax !== '',
        filterLevel && filterLevel !== 'All',
        selectedLanguages.length > 0,
        filterPro,
        filterDirectBooking,
        !!selectedSaule,
        !!selectedKursart,
    ].filter(Boolean).length;

    // --- EMPTY STATE DETECTION ---
    // Determine if the catalog is genuinely empty for the selected type/segment
    // vs. just the current filters producing 0 results
    const publishedCourses = useMemo(() => courses.filter(c => c.status === 'published'), [courses]);

    const catalogHasCoursesInSlice = useMemo(() => {
        if (!dbSearchType) return publishedCourses.length > 0;
        return publishedCourses.some(c =>
            Array.isArray(c.all_categories) &&
            c.all_categories.some(cat => cat.category_type === dbSearchType)
        );
    }, [publishedCourses, dbSearchType]);

    // true = catalog empty for this type, false = filters are just too restrictive
    const isCatalogEmpty = !catalogHasCoursesInSlice;

    // --- RESULTS COUNTER ---
    const resultsCountText = useMemo(() => {
        if (loading) return SEARCH_STRINGS.results_loading;
        const n = filteredCourses.length;
        if (searchQuery.trim()) return SEARCH_STRINGS.results_for(n, searchQuery.trim());
        if (n === 0) return SEARCH_STRINGS.results_zero;
        if (n === 1) return SEARCH_STRINGS.results_one;
        return SEARCH_STRINGS.results_many(n);
    }, [loading, filteredCourses.length, searchQuery]);

    // --- RANKING LOGIC (v5.1) ---
    // Formula: Score = (Prio(1.2|1.0) * Booking + SeededRandom(0..0.15)) * BasicLeadFaktor
    // BasicLeadFaktor stuft Basic-Anbieter ab, die in ihrer aktuellen
    // Basic-Phase bereits genügend qualifizierte Leads erhalten haben
    // (1.00 / 0.90 / 0.80 / 0.70, siehe src/lib/basicLeadPenalty.js).
    // Er wirkt erst NACH der Relevanzstufe und kann daher keinen fachlich oder
    // regional unpassenden Kurs nach vorne holen.
    // Hervorgehobene Kurse (is_prio=true) immer vor Standard-Kursen.
    // Alle hervorgehobenen Kurse bekommen denselben Bonus (1.2x), unabhängig vom Paket.
    // Verifizierung (is_pro) ist nur ein Badge – kein Ranking-Faktor.
    // Bei aktivem Datumsfilter: Kurse MIT Datum zuerst, dann Kurse OHNE Datum
    //
    // sortSeed wird einmal pro Seitenaufruf erzeugt (useState-Initializer).
    // Innerhalb useMemo wird nur ein deterministischer Pseudo-Zufall (Math.sin)
    // mit diesem Seed verwendet — dadurch lint-sicher (keine Seiteneffekte).
    const [sortSeed] = React.useState(() => Math.random());
    const sortedCourses = useMemo(() => {
        const trimmedQuery = (searchQuery || '').trim();

        // Bei aktiver Sucheingabe ersetzt ein aus der Eingabe abgeleiteter Seed den
        // Zufalls-Seed. Die Streuung gleichrangiger Kurse bleibt erhalten, dieselbe
        // Suche liefert aber reproduzierbar dieselbe Reihenfolge. Ohne Eingabe
        // (reines Stöbern) bleibt die bisherige Rotation pro Seitenaufruf bestehen.
        const effectiveSeed = trimmedQuery ? stableSeed(trimmedQuery) : sortSeed;

        // Sortiert ausschliesslich um — filtert nichts. filteredCourses und damit
        // die angezeigte Trefferanzahl bleiben unberührt.
        return sortCoursesByRelevance(filteredCourses, {
            query: trimmedQuery,
            seed: effectiveSeed,
            preferDated: Boolean(filterDateFrom || filterDateTo),
        });
    }, [filteredCourses, filterDateFrom, filterDateTo, sortSeed, searchQuery]);

    // Jede Änderung an Suche, Filtern oder Sortierung ergibt einen neuen
    // Schlüssel — die Liste beginnt dann wieder bei den ersten 24 Treffern.
    // Eine reine Hintergrund-Aktualisierung des Katalogs ändert den Schlüssel
    // nicht und klappt die Liste deshalb nicht unter dem Nutzer zusammen.
    const resultsResetKey = JSON.stringify([
        searchQuery, searchType, searchArea, searchSpecialty, searchFocus,
        selectedLocations, filterLevel, selectedLanguages, selectedDeliveryTypes,
        filterDateFrom, filterDateTo, filterPriceMax, filterPro, filterDirectBooking,
        selectedSaule, selectedKursart,
        radiusActive ? [radiusOrigin?.id ?? null, radiusOrigin?.lat ?? null, radiusOrigin?.lng ?? null, radiusKm] : null,
    ]);
    const [resultsPage, setResultsPage] = React.useState(() => (
        rememberedResultsPage?.key === resultsResetKey
            ? rememberedResultsPage
            : { key: resultsResetKey, count: SEARCH_PAGE_SIZE }
    ));
    const visibleCount = resultsPage.key === resultsResetKey ? resultsPage.count : SEARCH_PAGE_SIZE;
    const visibleCourses = useMemo(
        () => sortedCourses.slice(0, visibleCount),
        [sortedCourses, visibleCount]
    );
    const hasMoreCourses = sortedCourses.length > visibleCourses.length;
    const loadMoreCourses = useCallback(() => {
        setResultsPage({ key: resultsResetKey, count: visibleCount + SEARCH_PAGE_SIZE });
    }, [resultsResetKey, visibleCount]);
    useEffect(() => {
        rememberedResultsPage = { key: resultsResetKey, count: visibleCount };
    }, [resultsResetKey, visibleCount]);

    // --- UMKREIS UND KARTE ---
    // Beides arbeitet auf sortedCourses, also auf genau der Treffermenge und
    // Reihenfolge der Ergebnisliste. Die Karte kann dadurch keine anderen
    // Kurse zeigen als die Liste, und die Reihenfolge innerhalb eines
    // Kartenmarkers entspricht der bestehenden Priorisierung.
    // Bezugsmenge sind die Treffer VOR dem Umkreisfilter — nur dort sind
    // Onlinekurse und Kurse ohne zuordenbaren Ort ueberhaupt noch enthalten.
    // Auf der bereits gefilterten Liste waere der erklaerende Hinweis immer
    // leer, obwohl genau diese Kurse der Grund fuer ihn sind.
    const geoStats = useMemo(() => {
        if (!resolveCourseGeo) return null;
        return countGeoStatuses(coursesBeforeRadius || filteredCoursesPreCategory || [], resolveCourseGeo);
    }, [coursesBeforeRadius, filteredCoursesPreCategory, resolveCourseGeo]);

    const mapMarkers = useMemo(() => {
        if (!mapView || !resolveCourseGeo) return [];
        // Kurs-in-a-Box-Kurse haben keine Kartenposition (online bzw. ohne Geodaten).
        return buildMapMarkers(sortedCourses.filter((c) => !c.__box), resolveCourseGeo, {
            center: radiusActive ? radiusOrigin : null,
            radiusKm: radiusActive ? radiusKm : 0,
            // Bei aktivem Umkreis zeigt die Karte nur Orte, die auch zum
            // Kantonsfilter passen — sonst stuende ein Marker an einem Ort,
            // ueber den der Kurs gar nicht in die Liste gekommen ist.
            cantons: radiusActive ? (radiusCantons || []) : [],
        });
    }, [mapView, resolveCourseGeo, sortedCourses, radiusActive, radiusOrigin, radiusKm, radiusCantons]);

    const openCourseFromMap = useCallback((course) => {
        const coursePath = buildCoursePath(course);
        if (coursePath) window.history.pushState({ view: 'detail', courseId: course.id }, '', coursePath);
        setSelectedCourse?.(course);
        setView?.('detail');
    }, [setSelectedCourse, setView]);

    // Welche Bereiche stecken tatsaechlich in der aktuellen Trefferliste? Treibt die kleine
    // Legende oberhalb der Ergebnisse: nur bei echt gemischten Bereichen sichtbar, und nie bei
    // einer bereits aktiv ausgewaehlten Einzelkategorie (dort ist searchType gesetzt).
    const mixedSegmentKeys = useMemo(() => {
        const keys = new Set();
        sortedCourses.forEach(c => {
            const segKey = DB_TYPE_TO_SEGMENT[c?.category_type];
            if (segKey) keys.add(segKey);
        });
        return [...keys];
    }, [sortedCourses]);
    const showSegmentLegend = !searchType && mixedSegmentKeys.length > 1;

    // Get segment config for banner
    const getActiveSegmentConfig = () => {
        if (!searchType) return null;
        return SEGMENT_CONFIG[searchType] || null;
    };
    const activeSegmentConfig = getActiveSegmentConfig();

    // Dynamic SEO header based on active filters (area + specialty + focus + location/delivery)
    const dynamicHeader = useMemo(() => getSearchHeader({
        area: searchArea,
        locations: selectedLocations,
        deliveryTypes: selectedDeliveryTypes,
        specialty: searchSpecialty,
        focus: searchFocus,
    }), [searchArea, selectedLocations, selectedDeliveryTypes, searchSpecialty, searchFocus]);

    // A published dynamic theme world may define its own readable area label.
    // It is the fallback whenever no static header rule applies, including
    // location, delivery, specialty and focus filters. Static Sport/Yoga rules
    // continue to take precedence via dynamicHeader.
    const dynamicThemeWorldTitle = useMemo(() => {
        if (dynamicHeader || !searchArea || !themeWorldLabels) return '';
        return themeWorldLabels.get(searchArea) || '';
    }, [dynamicHeader, searchArea, themeWorldLabels]);

    // Dynamic search placeholder per segment
    const searchPlaceholder =
        (searchType === 'beruflich' || searchType === 'professionell') ? 'Beruf, Fachgebiet oder Abschluss suchen …' :
        (searchType === 'privat_hobby' || searchType === 'privat')     ? 'Hobby, Thema oder Kurs suchen …' :
        (searchType === 'kinder_jugend' || searchType === 'kinder')    ? 'Kurs, Camp oder Aktivität suchen …' :
        'Nach Kurs, Thema oder Abschluss suchen …';

    return (
        <div className="min-h-screen bg-beige">
            {/* SEGMENT CONTEXT BANNER — compact strip above filters showing segment title/subtitle */}
            {/* AUTO-TYPE HINT BAR — visible only when homepage auto-detected the segment */}
            {isAutoType && searchType && (() => {
                const canonKey = CANONICAL_SEGMENT[searchType] || searchType;
                const meta = SEGMENT_META[canonKey] || SEGMENT_META[searchType];
                const otherSegs = OTHER_SEGMENTS.filter(s => s.key !== canonKey);
                if (!meta) return null;
                return (
                    <div data-testid="autotype-hint-bar" className="bg-amber-50 border-b border-amber-100">
                        <div className="max-w-7xl mx-auto px-4 py-2 flex items-center gap-2 flex-wrap">
                            {/* Desktop text */}
                            <span data-testid="autotype-hint-label" className="text-xs text-amber-800 hidden sm:inline">
                                Du suchst zuerst in <strong>{meta.title}</strong>. Auch suchen in:
                            </span>
                            {/* Mobile text */}
                            <span data-testid="autotype-hint-label-mobile" className="text-xs text-amber-800 sm:hidden">
                                Zuerst {meta.title} · Auch:
                            </span>
                            {otherSegs.map((s, idx) => (
                                <React.Fragment key={s.key}>
                                    {idx > 0 && <span className="text-amber-300 hidden sm:inline" aria-hidden="true">·</span>}
                                    {idx > 0 && <span className="text-amber-300 sm:hidden" aria-hidden="true">,</span>}
                                    <button
                                        data-testid={`switch-segment-${s.key}`}
                                        onClick={() => {
                                            const params = new URLSearchParams(window.location.search);
                                            params.set('type', s.key);
                                            params.delete('autoType'); params.delete('area');
                                            params.delete('spec'); params.delete('focus');
                                            window.history.pushState({ view: 'search' }, '', '/search?' + params.toString());
                                            setSearchType(s.key);
                                            setSearchArea(''); setSearchSpecialty(''); setSearchFocus('');
                                            setIsAutoType(false);
                                            if (setAutoType) setAutoType(false);
                                        }}
                                        className="text-xs font-semibold text-amber-700 hover:underline"
                                    >{s.label}</button>
                                </React.Fragment>
                            ))}
                        </div>
                    </div>
                );
            })()}

            {/* Seiten-H1 (SEO/Accessibility): dieselbe dynamische Titel-Fallback-Kette wie zuvor,
                jetzt ohne die redundante grosse Hero-Darstellung — der Bereich/die Kategorie ist
                bereits über "In diesem Bereich stöbern" und den Breadcrumb in der Seitenleiste
                sichtbar. Visuell nicht angezeigt (sr-only), aber weiterhin vorhanden. */}
            {activeSegmentConfig && searchArea && (
                <h1 className="sr-only">
                    {dynamicHeader?.title || dynamicThemeWorldTitle || activeSegmentConfig.heroTitle?.de || getLabel(searchType, 'type')}
                </h1>
            )}

            {/* ===================== TWO-COLUMN SEARCH LAYOUT =====================
                Links: Sidebar "Filter & Wegweiser" (Suche, Standort, Bereiche entdecken,
                Kategorie-Auswahl, weitere Filter, Zurücksetzen).
                Rechts: kompakter Browse-Status, Ergebniszähler, Ergebnisliste. */}
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
                <div className="lg:grid lg:grid-cols-12 lg:gap-6 xl:gap-8">

                    {/* ================= SIDEBAR: FILTER & WEGWEISER ================= */}
                    <aside className="lg:col-span-4 mb-6 lg:mb-0" aria-label="Filter und Kategorien">
                        <div className="lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto space-y-4">

                            {/* --- AKTUELLE AUSWAHL: Kurzübersicht über Bereich, Suche und Filter --- */}
                            {/* searchType is NOT shown as a chip (it is segment context, not a filter) */}
                            {(selectedLanguages.length > 0 || selectedLocations.length > 0 ||
                              selectedDeliveryTypes.length > 0 || (filterPriceMax && filterPriceMax !== '') ||
                              (filterLevel && filterLevel !== 'All') || filterDateFrom || filterDateTo ||
                              filterPro || filterDirectBooking || selectedSaule ||
                              searchArea || searchSpecialty || searchFocus || searchQuery || radiusActive) && (
                                <div className="flex gap-2 flex-wrap items-center bg-white border border-borderSubtle rounded-xl p-3" data-testid="filter-chips">
                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 w-full mb-0.5">Aktuelle Auswahl</span>
                                    {/* Umkreis-Chip: einzeln entfernbar, damit ein Umkreis, der sich
                                        mit einem Kantonsfilter beisst, sichtbar und gezielt
                                        auflösbar bleibt. */}
                                    {radiusActive && (
                                        <span onClick={onResetRadius} data-testid="chip-radius" className="text-xs bg-orange-100 text-orange-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-orange-200 flex items-center">
                                            <MapPin className="w-3 h-3 mr-1" aria-hidden="true" />{radiusKm} km um {radiusOrigin?.label} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {/* Search query chip */}
                                    {searchQuery && (
                                        <span onClick={() => setSearchQuery('')} className="text-xs bg-gray-100 text-gray-700 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-gray-200 flex items-center">
                                            <Search className="w-3 h-3 mr-1" />«{searchQuery}» <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {selectedLanguages.map((lang, i) => (
                                        <span key={`lang-${i}`} onClick={() => setSelectedLanguages(selectedLanguages.filter(l => l !== lang))} className="text-xs bg-purple-100 text-purple-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-purple-200 flex items-center">
                                            <Globe className="w-3 h-3 mr-1"/> {lang} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    ))}
                                    {selectedLocations.map((loc, i) => (
                                        <span key={`loc-${i}`} onClick={() => setSelectedLocations(selectedLocations.filter(l => l !== loc))} className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-blue-200 flex items-center">
                                            <MapPin className="w-3 h-3 mr-1"/> {loc} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    ))}
                                    {selectedDeliveryTypes.map((dt, i) => (
                                        <span key={`dt-${i}`} onClick={() => setSelectedDeliveryTypes(selectedDeliveryTypes.filter(d => d !== dt))} className="text-xs bg-cyan-100 text-cyan-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-cyan-200 flex items-center">
                                            {DELIVERY_TYPES[dt]?.de || dt} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    ))}
                                    {filterPriceMax && filterPriceMax !== '' && (
                                        <span onClick={() => setFilterPriceMax('')} className="text-xs bg-amber-100 text-amber-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-amber-200 flex items-center">
                                            Max CHF {formatPriceCHF(Number(filterPriceMax))} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {filterLevel && filterLevel !== 'All' && (
                                        <span onClick={() => setFilterLevel('All')} className="text-xs bg-indigo-100 text-indigo-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-indigo-200 flex items-center">
                                            {COURSE_LEVELS[filterLevel]?.de || filterLevel} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {filterDateFrom && (
                                        <span onClick={() => setFilterDateFrom('')} className="text-xs bg-teal-100 text-teal-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-teal-200 flex items-center">
                                            Ab {filterDateFrom} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {filterDateTo && (
                                        <span onClick={() => setFilterDateTo('')} className="text-xs bg-teal-100 text-teal-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-teal-200 flex items-center">
                                            Bis {filterDateTo} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {filterPro && (
                                        <span onClick={() => setFilterPro(false)} className="text-xs bg-blue-50 text-blue-700 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-blue-100 flex items-center">
                                            <Shield className="w-3 h-3 mr-1"/> {t.lbl_professional_filter} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {filterDirectBooking && (
                                        <span onClick={() => setFilterDirectBooking(false)} className="text-xs bg-green-50 text-green-700 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-green-100 flex items-center">
                                            <CreditCard className="w-3 h-3 mr-1"/> {t.lbl_direct_booking_filter} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {selectedSaule && (
                                        <span onClick={() => setSelectedSaule('')} className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-blue-200 flex items-center">
                                            {getKursartFilterLabel(selectedSaule, 'professionell')} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {searchArea && (
                                        <span onClick={() => { setSearchArea(''); setSearchSpecialty(''); setSearchFocus(''); }} className="flex text-xs bg-orange-100 text-orange-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-orange-200 items-center">
                                            {getLabel(searchArea, 'area')} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {searchSpecialty && (
                                        <span onClick={() => { setSearchSpecialty(''); setSearchFocus(''); }} className="flex text-xs bg-orange-100 text-orange-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-orange-200 items-center">
                                            {searchSpecialty} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {searchFocus && (
                                        <span onClick={() => setSearchFocus('')} className="flex text-xs bg-orange-100 text-orange-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-orange-200 items-center">
                                            {searchFocus} <X className="w-3 h-3 ml-1 opacity-50" />
                                        </span>
                                    )}
                                    {/* Global reset button */}
                                    <button
                                        data-testid="btn-reset-all-chips"
                                        onClick={resetFilters}
                                        className="ml-auto text-xs text-gray-400 hover:text-gray-600 hover:underline flex items-center gap-1 shrink-0"
                                    >
                                        <X className="w-3 h-3" />
                                        Alle zurücksetzen
                                    </button>
                                </div>
                            )}

                            {/* ========== SCHRITT 1: BEREICHE ENTDECKEN ==========
                                Zeigt entweder die drei gleichwertigen Bereiche (kein searchType) oder den
                                aktuellen Kategoriepfad mit klickbarer naechster Ebene und einer "Alle Kurse in
                                diesem Bereich anzeigen"-Aktion auf jeder Ebene (nicht erst auf der untersten). */}
                            <div className="bg-petrol rounded-xl p-3 lg:p-3.5">
                                <div className="mb-2">
                                    <SectionMarker dark>Bereiche entdecken</SectionMarker>
                                </div>

                                {!searchType ? (
                                    <>
                                        <div className="grid grid-cols-1 gap-1" data-testid="browse-segment-picker">
                                            {['beruflich', 'privat_hobby', 'kinder_jugend'].map(segKey => {
                                                const visuals = SEGMENT_VISUALS[segKey];
                                                const Icon = visuals.icon;
                                                const label = segKey === 'beruflich' ? (t.nav_professional || 'Beruf & Karriere') : segKey === 'privat_hobby' ? (t.nav_private || 'Privat & Hobby') : (t.nav_kids || 'Kinder & Jugend');
                                                // Bewusst eine sehr kurze, einzeilige Kurzbeschreibung statt der
                                                // laengeren Home-Card-Saetze — die Karten hier sollen kompakter
                                                // sein als die emotionalen Bildkarten auf der Startseite.
                                                const shortDesc = SEGMENT_SHORT_DESC[segKey];
                                                return (
                                                    <button
                                                        key={segKey}
                                                        type="button"
                                                        data-testid={`browse-segment-${segKey}`}
                                                        onClick={() => selectSegmentBrowse(segKey)}
                                                        className={`group flex items-center gap-2 rounded-lg border-l-[3px] ${SEG_BORDER_60[segKey]} bg-white/5 hover:bg-white/10 pl-3 pr-2.5 py-2 transition-colors text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-white`}
                                                    >
                                                        <span className="w-7 h-7 rounded-full flex items-center justify-center bg-beige shrink-0">
                                                            <Icon className="w-3 h-3" />
                                                        </span>
                                                        <span className="flex-1 min-w-0">
                                                            <span className="flex items-center gap-2">
                                                                <span className={`w-1.5 h-1.5 rounded-full ${visuals.bg}`} aria-hidden="true"></span>
                                                                <span className="text-sm font-bold text-beige group-hover:text-white break-words transition-colors">{label}</span>
                                                            </span>
                                                            {shortDesc && <span className="block text-xs text-white/60 mt-0.5 truncate">{shortDesc}</span>}
                                                        </span>
                                                        <ChevronRight className="w-4 h-4 text-white/40 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" aria-hidden="true" />
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        {/* Kategoriepfad — jede fruehere Ebene ist klickbar und fuehrt dorthin zurueck */}
                                        <nav aria-label="Kategorie-Navigation" className="mb-3">
                                            <ol className="flex flex-wrap items-center gap-1.5 text-sm" data-testid="browse-breadcrumb">
                                                <li>
                                                    <button type="button" onClick={resetToAllSegmentsBrowse} className="text-white/60 hover:text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded">
                                                        Alle Bereiche
                                                    </button>
                                                </li>
                                                <li className="flex items-center gap-1.5">
                                                    <ChevronRight className="w-3.5 h-3.5 text-white/30" aria-hidden="true" />
                                                    {searchArea ? (
                                                        <button type="button" onClick={showAllInTypeBrowse} className="text-white/60 hover:text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded">
                                                            {getLabel(searchType, 'type')}
                                                        </button>
                                                    ) : (
                                                        <span aria-current="page" className="font-semibold text-white break-words">{getLabel(searchType, 'type')}</span>
                                                    )}
                                                </li>
                                                {searchArea && (
                                                    <li className="flex items-center gap-1.5">
                                                        <ChevronRight className="w-3.5 h-3.5 text-white/30" aria-hidden="true" />
                                                        {searchSpecialty ? (
                                                            <button type="button" onClick={showAllInAreaBrowse} className="text-white/60 hover:text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded">
                                                                {getLabel(searchArea, 'area')}
                                                            </button>
                                                        ) : (
                                                            <span aria-current="page" className="font-semibold text-white break-words">{getLabel(searchArea, 'area')}</span>
                                                        )}
                                                    </li>
                                                )}
                                                {searchSpecialty && (
                                                    <li className="flex items-center gap-1.5">
                                                        <ChevronRight className="w-3.5 h-3.5 text-white/30" aria-hidden="true" />
                                                        {searchFocus ? (
                                                            <button type="button" onClick={showAllInSpecialtyBrowse} className="text-white/60 hover:text-white underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded">
                                                                {searchSpecialty}
                                                            </button>
                                                        ) : (
                                                            <span aria-current="page" className="font-semibold text-white break-words">{searchSpecialty}</span>
                                                        )}
                                                    </li>
                                                )}
                                                {searchFocus && (
                                                    <li className="flex items-center gap-1.5">
                                                        <ChevronRight className="w-3.5 h-3.5 text-white/30" aria-hidden="true" />
                                                        <span aria-current="page" className="font-semibold text-white break-words">{searchFocus}</span>
                                                    </li>
                                                )}
                                            </ol>
                                        </nav>

                                        {/* Kompakte Kategorie-Dropdowns statt Kartenraster — dieselben bewaehrten
                                            Select-Felder wie zuvor im unteren Filterbereich, jetzt an der einen
                                            Stelle, an der die Kategorie ausgewaehlt wird. Jede Auswahl aktualisiert
                                            sofort URL und Ergebnisse; "Alle Kurse in ... anzeigen" entfaellt, weil
                                            die aktuelle Auswahl bereits automatisch alle passenden Kurse zeigt. */}
                                        {availableAreas.length > 0 && (() => {
                                            const canonKey = CANONICAL_SEGMENT[searchType] || searchType;
                                            const areaLabel = canonKey === 'beruflich' ? 'Fachbereich' : canonKey === 'kinder_jugend' ? 'Angebotsbereich' : 'Themenwelt';
                                            const areaTestId = canonKey === 'beruflich' ? 'select-fachbereich' : canonKey === 'kinder_jugend' ? 'select-angebotsbereich' : 'select-themenwelt';
                                            const selCls = (active) => `px-3 py-1.5 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-white border-gray-200 ${active ? 'text-gray-900' : 'text-gray-400'}`;
                                            const chipCls = 'text-xs bg-orange-100 text-orange-800 px-2 py-1 rounded-md font-bold cursor-pointer hover:bg-orange-200 flex items-center';
                                            return (
                                                <div className="mt-3">
                                                    {/* MOBILE (sm:hidden): progressive compact cascade — one level at a time */}
                                                    <div data-testid="taxonomy-cascade-mobile" className="sm:hidden flex gap-2 flex-wrap items-center min-w-0">
                                                        {!searchArea ? (
                                                            <select data-testid={`${areaTestId}-m`} value={searchArea}
                                                                onChange={(e) => { setSearchArea(e.target.value); setSearchSpecialty(''); setSearchFocus(''); }}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {areaLabel} —</option>
                                                                {availableAreas.map(slug => (<option key={slug} value={slug} className="text-gray-900">{getLabel(slug, 'area')}</option>))}
                                                            </select>
                                                        ) : (
                                                            <button data-testid="mobile-area-chip" onClick={() => { setSearchArea(''); setSearchSpecialty(''); setSearchFocus(''); }} className={chipCls}>
                                                                {getLabel(searchArea, 'area')} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                        {searchArea && !searchSpecialty && availableSpecialties.length > 0 && (
                                                            <select data-testid="select-specialty-m" value={searchSpecialty}
                                                                onChange={(e) => { setSearchSpecialty(e.target.value); setSearchFocus(''); }}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {t.lbl_specialty || 'Fachgebiet'} —</option>
                                                                {availableSpecialties.map(spec => (<option key={spec} value={spec} className="text-gray-900">{spec}</option>))}
                                                            </select>
                                                        )}
                                                        {searchArea && searchSpecialty && (
                                                            <button data-testid="mobile-specialty-chip" onClick={() => { setSearchSpecialty(''); setSearchFocus(''); }} className={chipCls}>
                                                                {searchSpecialty} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                        {searchArea && searchSpecialty && !searchFocus && availableFocuses.length > 0 && (
                                                            <select data-testid="select-focus-m" value={searchFocus || ''}
                                                                onChange={(e) => setSearchFocus(e.target.value)}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {t.lbl_focus || 'Fokus'} —</option>
                                                                {availableFocuses.map(f => (<option key={f} value={f} className="text-gray-900">{f}</option>))}
                                                            </select>
                                                        )}
                                                        {searchArea && searchSpecialty && searchFocus && (
                                                            <button data-testid="mobile-focus-chip" onClick={() => setSearchFocus('')} className={chipCls}>
                                                                {searchFocus} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                    </div>
                                                    {/* DESKTOP (hidden sm:flex): progressive cascade — zeigt pro Ebene nur das
                                                        jeweils naechste relevante Auswahlfeld, genau wie mobil. Eine bereits
                                                        gewaehlte Ebene steht schon im Breadcrumb oben; ein zusaetzliches,
                                                        unausgefuellt wirkendes Auswahlfeld fuer dieselbe Ebene waere redundant
                                                        und verwirrend (daher kein "disabled"-Folgefeld mit Platzhaltertext mehr). */}
                                                    <div data-testid="taxonomy-cascade-desktop" className="hidden sm:flex flex-col gap-2">
                                                        {!searchArea ? (
                                                            <select data-testid={areaTestId} value={searchArea}
                                                                onChange={(e) => { setSearchArea(e.target.value); setSearchSpecialty(''); setSearchFocus(''); }}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {areaLabel} —</option>
                                                                {availableAreas.map(slug => (<option key={slug} value={slug} className="text-gray-900">{getLabel(slug, 'area')}</option>))}
                                                            </select>
                                                        ) : (
                                                            <button type="button" data-testid="desktop-area-chip" onClick={() => { setSearchArea(''); setSearchSpecialty(''); setSearchFocus(''); }} className={chipCls}>
                                                                {getLabel(searchArea, 'area')} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                        {searchArea && !searchSpecialty && availableSpecialties.length > 0 && (
                                                            <select data-testid="select-specialty" value={searchSpecialty}
                                                                onChange={(e) => { setSearchSpecialty(e.target.value); setSearchFocus(''); }}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {t.lbl_specialty || 'Fachgebiet'} —</option>
                                                                {availableSpecialties.map(spec => (<option key={spec} value={spec} className="text-gray-900">{spec}</option>))}
                                                            </select>
                                                        )}
                                                        {searchArea && searchSpecialty && (
                                                            <button type="button" data-testid="desktop-specialty-chip" onClick={() => { setSearchSpecialty(''); setSearchFocus(''); }} className={chipCls}>
                                                                {searchSpecialty} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                        {searchArea && searchSpecialty && !searchFocus && availableFocuses.length > 0 && (
                                                            <select data-testid="select-focus" value={searchFocus || ''}
                                                                onChange={(e) => setSearchFocus(e.target.value)}
                                                                className={selCls(false)}>
                                                                <option value="" className="text-gray-400">— {t.lbl_focus || 'Fokus'} —</option>
                                                                {availableFocuses.map(f => (<option key={f} value={f} className="text-gray-900">{f}</option>))}
                                                            </select>
                                                        )}
                                                        {searchArea && searchSpecialty && searchFocus && (
                                                            <button type="button" data-testid="desktop-focus-chip" onClick={() => setSearchFocus('')} className={chipCls}>
                                                                {searchFocus} <X className="w-3 h-3 ml-1 opacity-50" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })()}
                                    </>
                                )}
                            </div>

                            {/* ========== SCHRITT 2: GEZIELT SUCHEN ==========
                                Helle, leicht hervorgehobene Karte (bg-beige statt reinem Weiss) — zweiter
                                gleichwertiger Einstieg neben "Bereiche entdecken" oben, aber bewusst nicht
                                im selben dunklen Ton, damit beide Einstiege unterscheidbar bleiben. */}
                            <div className="bg-beige border border-borderSubtle rounded-xl p-4 lg:p-5">
                                <div className="mb-2">
                                    <SectionMarker>Gezielt suchen</SectionMarker>
                                </div>
                                <p className="text-sm text-gray-600 mb-2">
                                    Suche direkt nach Kurs, Thema oder Abschluss.
                                </p>
                                <div className="relative">
                                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
                                    <input
                                        type="text"
                                        placeholder={searchPlaceholder}
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        className="w-full h-10 pl-9 pr-4 bg-white border border-gray-200 rounded-full text-sm focus:outline-none focus:ring-2 focus:ring-primary transition-colors"
                                    />
                                </div>
                                <p className="text-xs text-gray-400 mt-2">
                                    Mehrere Begriffe sind möglich, zum Beispiel <em>Yoga Zürich</em>.
                                </p>
                            </div>

                            {/* ========== SCHRITT 3: VERFEINERN ==========
                                Gilt gleichermassen für den Browse-Einstieg (Schritt 1) und die Textsuche (Schritt 2).
                                Bewusst schlicht gehalten (einfache weisse Karte, keine Akzentfarben), damit sie
                                nicht mit den beiden Einstiegen oben um Aufmerksamkeit konkurriert. */}
                            <div className="bg-white border border-borderSubtle rounded-xl p-4 lg:p-5">
                                <div className="flex items-center justify-between gap-3 mb-2">
                                    <SectionMarker>Verfeinern</SectionMarker>
                                    <button
                                        type="button"
                                        data-testid="btn-sidebar-reset"
                                        onClick={resetFilters}
                                        className="text-xs font-medium text-gray-500 hover:text-petrol hover:underline shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-petrol rounded"
                                    >
                                        Zurücksetzen
                                    </button>
                                </div>
                                <p className="text-sm text-gray-600 mb-3">
                                    Ort, Kursformat und weitere Filter.
                                </p>

                                {/* Ort + Kursformat: prominent und ohne Einklappen erreichbar */}
                                <div className="flex flex-col gap-2 mb-2">
                                    <LocationDropdown selectedLocations={selectedLocations} setSelectedLocations={setSelectedLocations} locMenuOpen={locMenuOpen} setLocMenuOpen={setLocMenuOpen} locMenuRef={locMenuRef} t={t} />
                                    <DeliveryTypeFilter selectedDeliveryTypes={selectedDeliveryTypes} setSelectedDeliveryTypes={setSelectedDeliveryTypes} deliveryMenuOpen={deliveryMenuOpen} setDeliveryMenuOpen={setDeliveryMenuOpen} deliveryMenuRef={deliveryMenuRef} t={t} />
                                </div>

                                {/* "Weitere Filter" toggle button */}
                        <button
                            data-testid="btn-weitere-filter"
                            onClick={() => setShowMoreFilters(v => !v)}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors self-start ${showMoreFilters ? 'bg-gray-100 border-gray-300 text-gray-700' : 'bg-white border-gray-200 text-gray-500 hover:text-gray-700 hover:border-gray-300'}`}
                        >
                            <Filter className="w-3.5 h-3.5" />
                            Weitere Filter{secondaryFilterCount > 0 ? ` (${secondaryFilterCount})` : ''}
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${showMoreFilters ? 'rotate-180' : ''}`} />
                        </button>

                        {/* SECONDARY FILTERS: Kursformat, Kursart, Säulen, Datum, Kurssprache, Preis, Niveau, Verifiziert, Direktbuchung */}
                        {showMoreFilters && (
                        <div className="flex gap-3 flex-wrap items-center bg-gray-50 rounded-lg px-3 py-2">
                            {/* Kursformat (DeliveryTypeFilter) steht jetzt prominent oben bei Ort — hier nicht doppelt */}
                            {/* Kursart — Privat & Hobby */}
                            {(searchType === 'privat' || searchType === 'privat_hobby') && (
                                <KursartFilter
                                    groups={PRIVAT_KURSART_GROUPS}
                                    segment="privat"
                                    icons={PRIVAT_KURSART_ICONS}
                                    selectedKursart={selectedKursart}
                                    setSelectedKursart={setSelectedKursart}
                                    colorScheme="orange"
                                />
                            )}
                            {/* Kursart — Kinder & Jugend */}
                            {(searchType === 'kinder' || searchType === 'kinder_jugend') && (
                                <KursartFilter
                                    groups={KINDER_KURSART_GROUPS}
                                    segment="kinder"
                                    icons={KINDER_KURSART_ICONS}
                                    selectedKursart={selectedKursart}
                                    setSelectedKursart={setSelectedKursart}
                                    colorScheme="green"
                                />
                            )}
                            {/* Säulen — Beruflich */}
                            {(searchType === 'beruflich' || searchType === 'professionell') && (
                                <SaeulenFilter selectedSaule={selectedSaule} setSelectedSaule={setSelectedSaule} />
                            )}
                            {/* Datum */}
                            <label className="flex items-center bg-white px-2.5 py-1 rounded-lg border border-gray-200 cursor-pointer">
                                <span className="text-xs text-gray-400 mr-1.5 whitespace-nowrap">Von</span>
                                <input type="date" value={filterDateFrom} onChange={(e) => setFilterDateFrom(e.target.value)} className="bg-transparent text-xs outline-none text-gray-600 cursor-pointer" />
                            </label>
                            <label className="flex items-center bg-white px-2.5 py-1 rounded-lg border border-gray-200 cursor-pointer">
                                <span className="text-xs text-gray-400 mr-1.5 whitespace-nowrap">Bis</span>
                                <input type="date" value={filterDateTo} onChange={(e) => setFilterDateTo(e.target.value)} className="bg-transparent text-xs outline-none text-gray-600 cursor-pointer" />
                            </label>
                            <LanguageDropdown selectedLanguages={selectedLanguages} setSelectedLanguages={setSelectedLanguages} langMenuOpen={langMenuOpen} setLangMenuOpen={setLangMenuOpen} langMenuRef={langMenuRef} t={t} />
                            <div className={`flex items-center space-x-1.5 bg-white px-2.5 py-1 rounded-lg border ${priceError ? 'border-red-400' : 'border-gray-200'}`}>
                                <span className="text-xs text-gray-500">{t.lbl_max_price}</span>
                                <input type="number" min="0" step="1" placeholder="Beliebig" value={filterPriceMax}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (val === '' || (Number(val) >= 0 && !isNaN(Number(val)))) {
                                            setFilterPriceMax(val);
                                            setPriceError(false);
                                        } else {
                                            setPriceError(true);
                                        }
                                    }}
                                    onBlur={() => { if (filterPriceMax && Number(filterPriceMax) < 0) { setFilterPriceMax(''); setPriceError(false); } }}
                                    className={`w-16 bg-transparent text-xs outline-none ${priceError ? 'text-red-600' : 'text-gray-600'}`} />
                                {priceError && <span className="text-[10px] text-red-500 whitespace-nowrap">Nur positive Zahlen</span>}
                            </div>
                            <select value={filterLevel} onChange={(e) => setFilterLevel(e.target.value)} className="bg-white border border-gray-200 rounded-lg px-2.5 py-1 text-xs outline-none text-gray-600"><option value="All">{t.opt_all_levels}</option>{Object.keys(COURSE_LEVELS).map(k => <option key={k} value={k}>{COURSE_LEVELS[k].de}</option>)}</select>
                            <label className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border cursor-pointer transition select-none ${filterPro ? 'bg-blue-50 border-blue-200' : 'bg-white border-gray-200'}`} title={t.tooltip_pro_verified_long || t.tooltip_pro_verified}>
                                <input type="checkbox" checked={filterPro} onChange={(e) => setFilterPro(e.target.checked)} className="rounded text-primary focus:ring-primary w-3.5 h-3.5" />
                                <span className={`text-xs font-medium ${filterPro ? 'text-blue-700' : 'text-gray-600'}`}>{t.lbl_professional_filter}</span>
                                <Shield className="w-3 h-3 text-blue-500" />
                                <Info className="w-3 h-3 text-gray-400 hover:text-blue-500 transition-colors" />
                            </label>
                            <label className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border cursor-pointer transition select-none ${filterDirectBooking ? 'bg-green-50 border-green-200' : 'bg-white border-gray-200'}`} title={t.tooltip_direct_booking_long || t.tooltip_direct_booking}>
                                <input type="checkbox" checked={filterDirectBooking} onChange={(e) => setFilterDirectBooking(e.target.checked)} className="rounded text-primary focus:ring-primary w-3.5 h-3.5" />
                                <span className={`text-xs font-medium ${filterDirectBooking ? 'text-green-700' : 'text-gray-600'}`}>{t.lbl_direct_booking_filter}</span>
                                <CreditCard className="w-3 h-3 text-green-500" />
                                <Info className="w-3 h-3 text-gray-400 hover:text-green-500 transition-colors" />
                            </label>
                        </div>
                    )}
                </div>

                            {/* ========== SCHRITT 4: UMKREIS ==========
                                Bewusst NACH «Gezielt suchen» und «Verfeinern»: Bereich,
                                Suchbegriff und die bestehenden Filter sind der übliche Weg
                                zum Ziel, der Umkreis ist die Feinjustierung danach.
                                Filtert räumlich (Luftlinie) und wirkt zusätzlich zu allen
                                bestehenden Filtern. Die Priorisierung der Treffer bleibt
                                unberührt — die Entfernung geht in keine Sortierung ein. */}
                            <RadiusSearchPanel
                                origin={radiusOrigin || null}
                                onOriginChange={setRadiusOrigin}
                                radiusKm={radiusKm || 0}
                                onRadiusChange={setRadiusKm}
                                onReset={onResetRadius}
                                placesIndex={placesIndex}
                                placesLoading={placesLoading}
                                placesError={placesError}
                                onEnsurePlaces={onEnsurePlaces}
                                geoStats={geoStats}
                                resultCount={radiusActive ? filteredCourses.length : undefined}
                            />
                        </div>
                    </aside>

                    {/* ================= RESULTS COLUMN ================= */}
                    <main ref={resultsRef} className="lg:col-span-8 min-w-0" style={{ scrollMarginTop: '180px' }}>
                        {topicHub?.slug === 'kunst' && <TeamEventBanner className="mb-4" />}
                        {/* Kompakter Browse-Status: zeigt, in welchem Bereich/welcher Kategorie man
                            sich aktuell befindet. Die volle Navigation lebt in der Seitenleiste links. */}
                        {searchType && canonSegKey && (() => {
                            const StripIcon = SEGMENT_VISUALS[canonSegKey]?.icon;
                            return (
                                <div className="mb-4 flex items-center gap-2 text-sm flex-wrap" data-testid="browse-status-compact">
                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">In diesem Bereich stöbern:</span>
                                    <span className="inline-flex items-center gap-1.5 font-semibold text-dark">
                                        {StripIcon && <StripIcon className="w-4 h-4" />}
                                        {getLabel(searchType, 'type')}
                                    </span>
                                    {searchArea && (<><ChevronRight className="w-3.5 h-3.5 text-gray-300" aria-hidden="true" /><span className="text-gray-600">{getLabel(searchArea, 'area')}</span></>)}
                                    {searchSpecialty && (<><ChevronRight className="w-3.5 h-3.5 text-gray-300" aria-hidden="true" /><span className="text-gray-600">{searchSpecialty}</span></>)}
                                    {searchFocus && (<><ChevronRight className="w-3.5 h-3.5 text-gray-300" aria-hidden="true" /><span className="text-gray-600">{searchFocus}</span></>)}
                                </div>
                            );
                        })()}


                        {/* --- RESULTS HEADER (counter + aria-live + Ansichtswechsel) --- */}
                <div className="mb-6 flex items-center justify-between gap-3 flex-wrap">
                    <div
                        aria-live="polite"
                        aria-atomic="true"
                        role="status"
                        data-testid="results-counter"
                    >
                        <p className="text-sm text-gray-500 font-medium">
                            {resultsCountText}
                        </p>
                    </div>

                    {/* Liste oder Karte — zeigt immer dieselbe Treffermenge.
                        Reiner Ansichtswechsel im Seitenzustand: Filter, Suchbegriff
                        und Umkreis bleiben dabei unverändert. Die Schaltflächen sind
                        bewusst mindestens 40 px hoch, damit sie auf dem Handy gut
                        treffbar sind. */}
                    {setMapView && (
                        <div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5" role="group" aria-label="Ansicht">
                            <button
                                type="button"
                                onClick={() => setMapView(false)}
                                aria-pressed={!mapView}
                                data-testid="btn-view-list"
                                className={`min-h-10 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold transition
                                    ${!mapView ? 'bg-petrol text-white' : 'text-gray-600 hover:text-gray-900'}`}
                            >
                                <ListIcon className="h-4 w-4" aria-hidden="true" />
                                Liste
                            </button>
                            <button
                                type="button"
                                onClick={() => setMapView(true)}
                                aria-pressed={Boolean(mapView)}
                                data-testid="btn-view-map"
                                className={`min-h-10 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold transition
                                    ${mapView ? 'bg-petrol text-white' : 'text-gray-600 hover:text-gray-900'}`}
                            >
                                <MapIcon className="h-4 w-4" aria-hidden="true" />
                                Karte
                            </button>
                        </div>
                    )}
                </div>

                {/* --- KARTENANSICHT --- */}
                {!loading && !fetchError && mapView && filteredCourses.length > 0 && (
                    <MapErrorBoundary onBackToList={() => setMapView(false)}>
                        <Suspense fallback={(
                            <div className="rounded-2xl border border-borderSubtle bg-white px-6 py-20 text-center" data-testid="map-suspense">
                                <Loader className="mx-auto mb-3 h-8 w-8 animate-spin text-primary" aria-hidden="true" />
                                <p className="text-sm text-gray-500">Karte wird geladen …</p>
                            </div>
                        )}>
                            <CourseMap
                                markers={mapMarkers}
                                origin={radiusActive ? radiusOrigin : null}
                                radiusKm={radiusActive ? radiusKm : 0}
                                buildCoursePath={buildCoursePath}
                                onSelectCourse={openCourseFromMap}
                                totalCourses={sortedCourses.length}
                                placesReady={Boolean(placesReady ?? placesIndex)}
                            />
                        </Suspense>
                    </MapErrorBoundary>
                )}

                {/* BEREICHE-LEGENDE — nur bei echt gemischten Treffern (kein Bereich aktiv
                    ausgewaehlt), dieselben Farben wie die linke Linie auf den Ergebnis-Karten.
                    Dezent gehalten: kleine Punkte statt grosser Flaechen, wirkt nicht wie ein
                    zusaetzlicher Filter. */}
                {showSegmentLegend && (
                    <div className="mb-4 flex items-center gap-x-4 gap-y-1 flex-wrap text-xs text-gray-500" data-testid="segment-legend">
                        <span className="font-semibold uppercase tracking-wide text-[11px] text-gray-400">Bereiche</span>
                        {['beruflich', 'privat_hobby', 'kinder_jugend'].map(segKey => (
                            <span key={segKey} className="inline-flex items-center gap-1.5">
                                <span className={`w-2 h-2 rounded-full ${SEGMENT_VISUALS[segKey].bg}`} aria-hidden="true"></span>
                                {segKey === 'beruflich' ? (t.nav_professional || 'Beruf & Karriere') : segKey === 'privat_hobby' ? (t.nav_private || 'Privat & Hobby') : (t.nav_kids || 'Kinder & Jugend')}
                            </span>
                        ))}
                    </div>
                )}

                {/* --- STATE D: LOADING --- */}
                {loading && (
                    <div className="text-center py-20" data-testid="loading-state">
                        <Loader className="animate-spin w-10 h-10 text-primary mx-auto mb-4" />
                        <p className="text-sm text-gray-500">{SEARCH_STRINGS.loading_text}</p>
                    </div>
                )}

                {/* --- STATE C: FETCH ERROR --- */}
                {!loading && fetchError && (
                    <div className="text-center py-20 bg-white rounded-2xl border border-dashed border-red-200 px-6" data-testid="error-state">
                        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                            <AlertTriangle className="w-8 h-8 text-red-500" />
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 mb-2 font-heading">
                            {SEARCH_STRINGS.error_title}
                        </h3>
                        <p className="text-gray-600 max-w-md mx-auto mb-6">
                            {SEARCH_STRINGS.error_text}
                        </p>
                        {onRetry && (
                            <button
                                onClick={onRetry}
                                className="inline-flex items-center gap-2 text-primary font-bold hover:text-orange-700 transition border border-orange-200 px-4 py-2 rounded-lg bg-orange-50 hover:bg-orange-100"
                            >
                                <RotateCcw className="w-4 h-4" />
                                {SEARCH_STRINGS.btn_retry}
                            </button>
                        )}
                    </div>
                )}

                {/* --- RESULTS LIST (vertikale Trefferliste statt Kartenraster) --- */}
                {!loading && !fetchError && !mapView && filteredCourses.length > 0 && (
                  <div className="flex flex-col gap-3" data-testid="course-grid">
                    {visibleCourses.flatMap((course, courseIndex) => {
                      const bereichConfig = searchArea ? getBereichByAreaSlug(searchArea) : null;
                      const showRatgeberHere = bereichConfig && courseIndex === 6 && sortedCourses.length > 3;
                      const segTheme = bereichConfig ? (SEGMENT_CONFIG[bereichConfig.typeKey] || SEGMENT_CONFIG.beruflich) : null;

                      const items = [];

                      if (showRatgeberHere) {
                        items.push(
                          <a
                            key="ratgeber-card"
                            href={getBereichUrl(bereichConfig)}
                            onClick={(e) => {
                              if (e.ctrlKey || e.metaKey) return;
                              e.preventDefault();
                              window.history.pushState({ view: 'bereich-landing' }, '', getBereichUrl(bereichConfig));
                            }}
                            className={`relative rounded-xl overflow-hidden hover:shadow-2xl hover:-translate-y-1 transition-all duration-300 cursor-pointer group flex flex-col justify-center items-center text-center p-8 bg-gradient-to-br ${segTheme.gradient}`}
                            style={{textDecoration: 'none', color: 'inherit'}}
                          >
                            {/* Decorative circles */}
                            <div className="absolute top-[-20px] right-[-20px] w-28 h-28 rounded-full bg-white/10" />
                            <div className="absolute bottom-[-30px] left-[-15px] w-36 h-36 rounded-full bg-white/5" />
                            <div className="absolute top-1/2 left-[-10px] w-16 h-16 rounded-full bg-white/10" />

                            <div className="relative z-10 flex flex-col items-center">
                              <div className="w-12 h-12 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center mb-4 group-hover:scale-110 transition-transform duration-300">
                                <Compass className="w-6 h-6 text-white" />
                              </div>
                              <span className="text-[11px] font-bold uppercase tracking-widest text-white/70 mb-2">Themenwelt</span>
                              <h3 className="font-bold text-white text-base mb-2 font-heading">{bereichConfig.typeKey === 'beruflich' ? 'Welche Ausbildung passt zu dir?' : 'Welcher Kurs passt zu dir?'}</h3>
                              <p className="text-sm text-white/80 mb-5 leading-relaxed">Unser Ratgeber hilft dir, den passenden Kurs zu finden.</p>
                              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-white bg-white/20 backdrop-blur-sm rounded-full px-5 py-2 group-hover:bg-white/30 transition-colors duration-300">
                                Ratgeber entdecken <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                              </span>
                            </div>
                          </a>
                        );
                      }

                      if (course.__box) {
                        items.push(<BoxCourseCard key={course.id} card={course.__box} eager={courseIndex < 2} />);
                        return items;
                      }

                      const slugify = (input) => (input || '').toString().trim().toLowerCase()
                          .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
                          .replace(/&/g, ' und ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
                       const coursePath = buildCoursePath(course) || slugify(course.title || 'detail');
                       const openCourse = (e) => {
                           if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                           e.preventDefault();
                           window.history.pushState({ view: 'detail', courseId: course.id }, '', coursePath);
                           setSelectedCourse?.(course);
                           setView?.('detail');
                       };
                       // Dezente Bereichskennzeichnung: schmale linke Linie statt Flaeche/Icon,
                       // damit die Karte weiss und ruhig bleibt (siehe Legende oberhalb der Liste).
                       // Als eigene absolut positionierte Leiste statt Border-Utility, damit sie
                       // nicht mit der bestehenden grauen Kartenumrandung/dem Hover-Zustand
                       // kollidiert (Tailwind-Border-Farb-Utilities ueberschreiben sich sonst
                       // gegenseitig auf allen vier Seiten).
                       const courseSegKey = DB_TYPE_TO_SEGMENT[course.category_type];

                       items.push(
                       <article key={course.id} className="relative bg-white rounded-lg border border-gray-100 overflow-hidden hover:shadow-md hover:border-gray-200 transition-all duration-300 group">
                         {courseSegKey && (
                           <div className={`absolute inset-y-0 left-0 w-1 ${SEGMENT_VISUALS[courseSegKey].bg}`} aria-hidden="true"></div>
                         )}
                         <a href={coursePath} onClick={openCourse} className="flex gap-3 p-3 cursor-pointer" style={{textDecoration: 'none', color: 'inherit'}}>
                           <div className="relative w-28 sm:w-40 aspect-video self-start shrink-0 rounded-md overflow-hidden">
                            <img
                                src={course.image_url || fallbackImage}
                                alt={`${course.title} - Kurs in ${course.canton}`}
                                loading={courseIndex < 2 ? 'eager' : 'lazy'}
                                fetchPriority={courseIndex === 0 ? 'high' : 'auto'}
                                decoding="async"
                                width="600"
                                height="338"
                                className="w-full h-full object-cover transform group-hover:scale-105 transition-transform duration-300"
                            />
                            <div className="absolute top-1 left-1 flex flex-col gap-0.5 items-start">
                                {/* Draft badge - only visible to course owner */}
                                {user?.id && String(course.user_id) === String(user.id) && course.status === 'draft' && (
                                    <div className="bg-yellow-500/95 text-white px-1.5 py-0.5 rounded text-[9px] font-bold shadow-sm flex items-center"><EyeOff className="w-2.5 h-2.5 mr-0.5" /> Entwurf</div>
                                )}
                                {course.instructor_verified && <div className="bg-blue-600/90 text-white px-1.5 py-0.5 rounded text-[9px] font-bold shadow-sm flex items-center"><CheckCircle className="w-2.5 h-2.5 mr-0.5" /> Verifiziert</div>}
                                {isSoldOut(course) && <div className="bg-red-500/90 text-white px-1.5 py-0.5 rounded text-[9px] font-bold shadow-sm">Ausgebucht</div>}
                            </div>

                           </div>

                           <div className="flex-1 min-w-0 pr-8 flex flex-col justify-center">
                            {/* Anbieterzeile: Anbieter + Ort/Umgebung + optional Bereichspunkt.
                                Der Bereichspunkt erscheint nur, wenn Treffer aus mehreren Bereichen
                                gemischt angezeigt werden (dieselbe Bedingung wie die Legende oben) —
                                ist bereits ein Einzelbereich aktiv gewaehlt, ist das an anderer
                                Stelle (Breadcrumb, Browse-Status) eindeutig sichtbar und eine
                                Wiederholung auf jeder Karte waere redundant. Die linke Linie bleibt
                                das Hauptsignal, der Punkt ist nur die zusaetzliche, textbasierte
                                Bestaetigung fuer alle, die sich nicht allein auf Farbe verlassen. */}
                            <div className="flex items-center gap-2.5 text-xs text-gray-500 mb-1 flex-wrap">
                                <span className="inline-flex items-center gap-1 min-w-0">
                                    <User className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[9rem]" title={course.instructor_name}>{course.instructor_name}</span>
                                </span>
                                {showProviderBadges && (PAID_PROVIDER_TIERS.has(course.instructor_tier) ? (
                                    <span className="inline-flex items-center gap-1 shrink-0 rounded-full bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-700" data-testid="search-card-partner-badge">
                                        <Award className="w-3 h-3" aria-hidden="true" />KursNavi-Partner
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1 shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600" data-testid="search-card-established-badge">
                                        <Building2 className="w-3 h-3" aria-hidden="true" />Etablierter Anbieter
                                    </span>
                                ))}
                                {course.canton && (
                                    <span className="inline-flex items-center gap-1 shrink-0">
                                        <MapPin className="w-3 h-3" /> {course.canton}
                                    </span>
                                )}
                                {!searchType && courseSegKey && (
                                    <span className="inline-flex items-center gap-1 shrink-0">
                                        <span className={`w-1.5 h-1.5 rounded-full ${SEGMENT_VISUALS[courseSegKey].bg}`} aria-hidden="true"></span>
                                        {courseSegKey === 'beruflich' ? (t.nav_professional || 'Beruf & Karriere') : courseSegKey === 'privat_hobby' ? (t.nav_private || 'Privat & Hobby') : (t.nav_kids || 'Kinder & Jugend')}
                                    </span>
                                )}
                            </div>

                            {/* Kurstitel als wichtigste Information deutlich hervorgehoben; die
                                Beschreibung bleibt vorhanden, aber bewusst auf eine Zeile begrenzt,
                                damit sich mehrere Karten schneller ueberfliegen und vergleichen
                                lassen, ohne lange Textbloecke lesen zu muessen. */}
                            <h3 className="font-bold text-base sm:text-lg text-dark leading-snug line-clamp-2 font-heading">
                                {course.title}
                            </h3>

                            {course.description && (
                                <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">{course.description}</p>
                            )}

                            {/* Kursformat-Badges */}
                            {(() => {
                                const types = getNormalizedDeliveryTypes(course);
                                if (types.length === 0) return null;
                                return (
                                    <div className="flex flex-wrap gap-1 mt-1">
                                        {types.map(type => (
                                            <span key={type} className="text-[9px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                                                {DELIVERY_TYPES[type]?.de?.split(' ')[0] || type}
                                            </span>
                                        ))}
                                    </div>
                                );
                            })()}
                           </div>
                         </a>
                         {/* Abschlusszone: Preis klar links, Anfrage-Button klar rechts, durch eine
                             duenne obere Trennlinie als eigene Zone von Titel/Beschreibung
                             abgesetzt statt lose im Weissraum zu stehen. */}
                         <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-gray-100">
                             {/* Preis */}
                             <span className="font-heading font-bold text-primary text-sm leading-tight break-words">
                                 {getPriceLabel(course)}
                             </span>
                             {course.booking_type === 'lead' && (
                               <button
                                 type="button"
                                 data-testid={`lead-search-card-cta-${course.id}`}
                                 aria-label={`Kurs unverbindlich anfragen: ${course.title}`}
                                 onClick={(event) => {
                                     if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
                                         openCourse(event);
                                         return;
                                     }
                                     trackCourseCardCta(course, 'search_card');
                                     try {
                                         window.sessionStorage.setItem('kn_open_lead_course', String(course.id));
                                     } catch {
                                         // Direct detail navigation remains available without storage.
                                     }
                                     openCourse(event);
                                 }}
                                 className="shrink-0 min-h-10 inline-flex items-center gap-1 rounded-md border border-orange-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-orange-800 transition hover:border-orange-700 hover:bg-orange-50 hover:text-orange-900 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-1"
                               >
                                 <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                                 Unverbindlich anfragen
                               </button>
                             )}
                         </div>
                         <button
                           type="button"
                           title={(savedCourseIds || []).includes(course.id) ? 'Aus Merkliste entfernen' : 'Kurs merken'}
                           aria-label={(savedCourseIds || []).includes(course.id) ? 'Aus Merkliste entfernen' : 'Kurs merken'}
                           onClick={() => onToggleSaveCourse?.(course)}
                           className={`absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full border shadow-sm transition
                             ${(savedCourseIds || []).includes(course.id)
                               ? 'border-primary bg-primary text-white'
                               : 'border-white/70 bg-white/95 text-gray-700 hover:bg-white'}`}
                         >
                           {(savedCourseIds || []).includes(course.id)
                             ? <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
                             : <Bookmark className="h-4 w-4" aria-hidden="true" />}
                         </button>
                       </article>
                      );

                      return items;
                    })}
                  </div>
                )}

                {/* --- MEHR LADEN: Fortschritt + Button unter der Trefferliste --- */}
                {!loading && !fetchError && !mapView && filteredCourses.length > 0 && (
                  <div className="mt-6 flex flex-col items-center gap-3" data-testid="results-pagination">
                    <p className="text-sm text-gray-600" aria-live="polite" data-testid="results-progress">
                      {SEARCH_STRINGS.results_progress(visibleCourses.length, sortedCourses.length)}
                    </p>
                    {hasMoreCourses && (
                      <button
                        type="button"
                        onClick={loadMoreCourses}
                        data-testid="btn-load-more"
                        className="min-h-12 w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg border-2 border-primary bg-white px-6 py-3 text-base font-bold text-primary transition hover:bg-orange-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      >
                        <ArrowDown className="h-5 w-5" aria-hidden="true" />
                        {SEARCH_STRINGS.btn_load_more}
                      </button>
                    )}
                  </div>
                )}

                {/* --- STATE A: NO MATCHES (filters too restrictive) --- */}
                {!loading && !fetchError && filteredCourses.length === 0 && !isCatalogEmpty && (
                  <div className="text-center py-20 bg-white rounded-2xl border border-dashed border-gray-300 px-6" data-testid="empty-no-matches">
                    <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <SearchX className="w-8 h-8 text-gray-400" />
                    </div>
                    <h3 className="text-xl font-bold text-gray-900 mb-2 font-heading">
                        {SEARCH_STRINGS.no_matches_title}
                    </h3>
                    <p className="text-gray-600 max-w-md mx-auto mb-6">
                        {searchQuery.trim()
                            ? SEARCH_STRINGS.no_matches_for(searchQuery.trim())
                            : SEARCH_STRINGS.no_matches_text}
                    </p>
                    <div className="flex items-center justify-center gap-3 flex-wrap">
                        {searchQuery.trim() && (
                            <button
                                onClick={clearSearchText}
                                className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-gray-900 transition border border-gray-200 px-4 py-2 rounded-lg bg-gray-50 hover:bg-gray-100"
                                data-testid="btn-clear-search"
                            >
                                <X className="w-4 h-4" />
                                {SEARCH_STRINGS.btn_clear_search}
                            </button>
                        )}
                        <button
                            onClick={resetFilters}
                            className="inline-flex items-center gap-2 text-sm font-bold text-primary hover:text-orange-700 transition border border-orange-200 px-4 py-2 rounded-lg bg-orange-50 hover:bg-orange-100"
                            data-testid="btn-reset-filters"
                        >
                            <RotateCcw className="w-4 h-4" />
                            {SEARCH_STRINGS.btn_reset_filters}
                        </button>
                    </div>
                  </div>
                )}

                {/* --- STATE B: CATALOG GENUINELY EMPTY --- */}
                {!loading && !fetchError && filteredCourses.length === 0 && isCatalogEmpty && (
                  <div className="text-center py-20 bg-white rounded-2xl border border-dashed border-gray-300 px-6" data-testid="empty-catalog">
                    <div className="w-16 h-16 bg-orange-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Bell className="w-8 h-8 text-primary" />
                    </div>
                    <h3 className="text-xl font-bold text-gray-900 mb-2 font-heading">
                        {SEARCH_STRINGS.catalog_empty_title}
                    </h3>
                    <p className="text-gray-600 max-w-md mx-auto mb-6 whitespace-pre-line">
                        {SEARCH_STRINGS.catalog_empty_text}
                    </p>
                    <button
                        onClick={() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })}
                        className="text-primary font-bold hover:text-orange-700 transition flex items-center justify-center mx-auto gap-2 border border-orange-200 px-4 py-2 rounded-lg bg-orange-50 hover:bg-orange-100"
                    >
                        {SEARCH_STRINGS.btn_scroll_newsletter} <ArrowDown className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* --- «Kurs wünschen»: Karte bei 0–3 Treffern, sonst dezenter Balken am Listenende --- */}
                {showWishPrompt && !loading && !fetchError && (filteredCourses.length === 0 || !mapView) && (
                  <CourseWishPrompt query={searchQuery} variant={wishPromptVariant(filteredCourses.length)} />
                )}
                    </main>
                </div>
            </div>
        </div>
    );
};

export default SearchPageView;
