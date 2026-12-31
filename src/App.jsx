import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, Suspense, useCallback } from 'react';
import { CheckCircle, XCircle } from 'lucide-react';

// Build: 2026-02-22 - Use DB taxonomy instead of constants
// --- IMPORTS ---
import { CATEGORY_LABELS, TRANSLATIONS, CATEGORY_TYPES } from './lib/constants';
import { supabase } from './lib/supabase';
import { isImageUsedByOtherCourses, deleteImageFromStorage } from './lib/imageUtils';
import { BASE_URL, slugify as siteSlugify, buildCoursePath as siteBuildCoursePath } from './lib/siteConfig';
import { buildSyntheticCategories, getNormalizedDeliveryTypes, getPrimaryCategorySlug, normalizeCategoryType, normalizeDeliveryTypeKey } from './lib/courseMetadata';
import { refreshCoursesAfterMutation } from './lib/courseRefresh';
import { hasCompleteCourseCategory } from './lib/courseStatus';
import { mergeImpersonatedCourses } from './lib/impersonationCourses';
import { hasPendingLeadDashboardTab, LEAD_DASHBOARD_TAB_PARAM, rememberLeadDashboardTab } from './lib/leadPaywall';
import { getHomepageLinkRel } from './lib/entitlements';
import { flushPendingPageView, trackPageView, trackPurchase, updatePendingPageView } from './lib/analytics';
import { withTrackingParams } from './lib/trackingParams';
import { trackContentsquareRouteChange } from './lib/contentsquare';
import { useTaxonomy } from './hooks/useTaxonomy';
import { getSearchAreaSlugs } from './lib/searchAreaAliases';
import { getTopicHubPageByPath } from './lib/topicHubPages';
import { TEAM_EVENT_LANDING_PATH } from './lib/teamEventLanding';
import { FERIENCAMPS_PATH, getCampCantonBySlug, LEGACY_FERIENCAMPS_THEMA_PATH } from './lib/feriencamps';
import { RADIUS_OPTIONS, courseWithinRadius, createGeoResolver, realCantonSelections } from './lib/courseGeo';
import { loadSwissPlaces, resolvePlaceId } from './lib/swissPlaces';
import { isAiSearchEntryVisible } from './lib/aiSearch/previewGuard';
import { isKursInABoxEnabled } from './lib/kursInABox';
import { kursartMatchesFilter, saeulenMatchFilter } from './lib/kursartGroups';

// Disable browser scroll auto-restoration synchronously so it can't override
// React's scroll-to-top in useLayoutEffect before scrollRestoration is set in useEffect.
if (typeof window !== 'undefined') {
  window.history.scrollRestoration = 'manual';

  // Redirect /anbieter → /search?tab=anbieter synchronously, before React initializes.
  // This ensures the URL is correct from the very first render and all lazy useState
  // initializers (searchTab, searchQuery, etc.) read the right URL immediately.
  // /anbieter/{slug} (provider profiles) must NOT be redirected.
  if (window.location.pathname === '/anbieter') {
    const _p = new URLSearchParams(window.location.search);
    _p.set('tab', 'anbieter');
    window.history.replaceState({}, '', '/search?' + _p.toString());
  }

  // Direktlink aus Mails/Bestätigungsseite: /dashboard?tab=anfragen öffnet
  // «Deine Anfragen» — auch wenn erst noch ein Login dazwischen liegt.
  if (window.location.pathname === '/dashboard') {
    const _p = new URLSearchParams(window.location.search);
    if (_p.get('tab') === LEAD_DASHBOARD_TAB_PARAM) {
      rememberLeadDashboardTab();
      _p.delete('tab');
      const _q = _p.toString();
      window.history.replaceState({}, '', '/dashboard' + (_q ? '?' + _q : ''));
    }
  }

  // Normalize /app/app/* → /app/* (double-prefix bug, e.g. /app/app/agb → /app/agb).
  // This can occur when navigation creates a relative "app/agb" link from an /app/* base path.
  if (window.location.pathname.startsWith('/app/app/')) {
    const normalized = '/app/' + window.location.pathname.slice('/app/app/'.length);
    window.history.replaceState({}, '', normalized + window.location.search);
  }
}

const CHUNK_RELOAD_KEY = 'chunk_reload';
const CHUNK_RELOAD_COOLDOWN_MS = 10000;

function isChunkLoadError(error) {
  const message = (error?.message || '').toLowerCase();
  const name = (error?.name || '').toLowerCase();
  return (
    name.includes('chunkloaderror') ||
    message.includes('failed to fetch dynamically imported module') ||
    message.includes('importing a module script failed') ||
    message.includes('loading chunk') ||
    // Safari/Firefox when a stale chunk URL resolves to the SPA index.html:
    // "'text/html' is not a valid JavaScript MIME type."
    message.includes('not a valid javascript mime type')
  );
}

function triggerChunkReload() {
  const lastReload = readSession(CHUNK_RELOAD_KEY);
  const now = Date.now();
  if (!lastReload || now - Number(lastReload) > CHUNK_RELOAD_COOLDOWN_MS) {
    writeSession(CHUNK_RELOAD_KEY, String(now));
    window.location.reload();
    return true;
  }
  return false;
}

// Eagerly loaded components (always needed)
import { Navbar, Footer } from './components/Layout';
import { Home } from './components/Home';
import { NewsletterPopup } from './components/NewsletterPopup';
import { readStored, writeStored, removeStored, readSession, writeSession } from './lib/safeStorage';

// Lazy-loaded page components (code-splitting)
// After a deploy, old chunk hashes no longer exist. The server returns index.html
// (text/html) instead of the JS file, which causes a dynamic import failure.
// This helper catches that and reloads the page once to fetch updated chunks.
function lazyWithRetry(importFn) {
  return React.lazy(async () => {
    try {
      return await importFn();
    } catch (firstError) {
      if (!isChunkLoadError(firstError)) throw firstError;
      try {
        // One quick retry for transient network/cache race conditions.
        return await importFn();
      } catch (retryError) {
        if (!isChunkLoadError(retryError)) throw retryError;
        const didReload = triggerChunkReload();
        if (didReload) {
          // Keep Suspense fallback visible while reload starts; avoid crash flash.
          return await new Promise(() => {});
        }
        throw retryError;
      }
    }
  });
}

const SearchPageView = lazyWithRetry(() => import('./components/SearchPageView'));
const LegalPage = lazyWithRetry(() => import('./components/LegalPage'));
const LandingView = lazyWithRetry(() => import('./components/LandingView'));
const DetailView = lazyWithRetry(() => import('./components/DetailView'));
const TeacherHub = lazyWithRetry(() => import('./components/TeacherHub'));
// Kurs-in-a-Box (nur mit Schalter VITE_ENABLE_KURS_IN_A_BOX)
const KursAnbietenPage = lazyWithRetry(() => import('./components/KursAnbietenPage'));
const MerkblattKursleiterPage = lazyWithRetry(() => import('./components/MerkblattKursleiterPage'));
const KursInABoxWizard = lazyWithRetry(() => import('./components/KursInABoxWizard'));
const BoxCoursePage = lazyWithRetry(() => import('./components/BoxCoursePage'));
const LivePraxiskursePage = lazyWithRetry(() => import('./components/LivePraxiskursePage'));
const KursWuenschenPage = lazyWithRetry(() => import('./components/KursWuenschenPage'));
const BoxReviewPage = lazyWithRetry(() => import('./components/BoxReviewPage'));
const TeacherProfileView = lazyWithRetry(() => import('./components/TeacherProfileView'));
const Dashboard = lazyWithRetry(() => import('./components/Dashboard'));
const TeacherForm = lazyWithRetry(() => import('./components/TeacherForm'));
const AdminPanel = lazyWithRetry(() => import('./components/AdminPanel'));
const AuthView = lazyWithRetry(() => import('./components/AuthView'));
const ContactPage = lazyWithRetry(() => import('./components/ContactPage'));
const AboutPage = lazyWithRetry(() => import('./components/AboutPage'));
const HowItWorksPage = lazyWithRetry(() => import('./components/HowItWorksPage'));
const SuccessView = lazyWithRetry(() => import('./components/SuccessView'));
const LeadConfirmationPage = lazyWithRetry(() => import('./components/LeadConfirmationPage'));
const LeadUnlockPage = lazyWithRetry(() => import('./components/LeadUnlockPage'));
const LeadRespondPage = lazyWithRetry(() => import('./components/LeadRespondPage'));
const BlogList = lazyWithRetry(() => import('./components/BlogList'));
const BlogDetail = lazyWithRetry(() => import('./components/BlogDetail'));
const AdminBlogManager = lazyWithRetry(() => import('./components/AdminBlogManager'));
const AdminThemeWorldList = lazyWithRetry(() => import('./components/admin/AdminThemeWorldList'));
const AdminThemeWorldForm = lazyWithRetry(() => import('./components/admin/AdminThemeWorldForm'));
const AdminScenarioList = lazyWithRetry(() => import('./components/admin/AdminScenarioList'));
const AdminScenarioForm = lazyWithRetry(() => import('./components/admin/AdminScenarioForm'));
const CategoryLocationPage = lazyWithRetry(() => import('./components/CategoryLocationPage'));
const ProviderDirectory = lazyWithRetry(() => import('./components/ProviderDirectory'));
const ProviderProfilePage = lazyWithRetry(() => import('./components/ProviderProfilePage'));
const RatgeberClusterView = lazyWithRetry(() => import('./components/RatgeberClusterView'));
const RatgeberArtikelView = lazyWithRetry(() => import('./components/RatgeberArtikelView'));
const RatgeberHubView = lazyWithRetry(() => import('./components/RatgeberHubView'));
const BereichLandingPage = lazyWithRetry(() => import('./components/BereichLandingPage'));
const SzenarioArtikelView = lazyWithRetry(() => import('./components/SzenarioArtikelView'));
const SimpleTopicLandingPage = lazyWithRetry(() => import('./components/SimpleTopicLandingPage'));
const CampaignLandingPage = lazyWithRetry(() => import('./components/CampaignLandingPage'));
const TeamEventLandingPage = lazyWithRetry(() => import('./components/TeamEventLandingPage'));
const FeriencampsPage = lazyWithRetry(() => import('./components/FeriencampsPage'));
const NotFoundPage = lazyWithRetry(() => import('./components/NotFoundPage'));
const SetPasswordView = lazyWithRetry(() => import('./components/SetPasswordView'));
// KI-Suche (Preview): nur auf Vorschau-/Entwicklungsadressen erreichbar; der
// Server prüft zusätzlich verbindlich Umgebung (nie Produktion) und Testdatenbank.
const AiSearchView = lazyWithRetry(() => import('./components/AiSearchView'));

// --- DEBUG: ERROR BOUNDARY (Fängt Abstürze ab) ---
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ errorInfo });
    console.error("💥 APP CRASH:", error);
    console.error("📌 COMPONENT STACK:", errorInfo);

    // Auto-reload on chunk load failures (stale deploy)
    if (isChunkLoadError(error)) {
      if (triggerChunkReload()) return;
    }

    // Report to Sentry
    import('@sentry/react').then(Sentry => {
      Sentry.captureException(error, { contexts: { react: { componentStack: errorInfo?.componentStack } } });
    }).catch(() => {});
  }

  render() {
    if (this.state.hasError) {
      if (isChunkLoadError(this.state.error)) {
        return (
          <div className="flex flex-col items-center justify-center min-h-[60vh]">
            <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary mb-4"></div>
          </div>
        );
      }
      return (
        <div className="p-10 bg-white min-h-screen text-red-600 pt-32 text-center">
          <h1 className="text-3xl font-bold mb-4">💥 APP ABGESTÜRZT</h1>

          <div className="max-w-4xl mx-auto text-left">
            <p className="font-mono bg-gray-100 p-4 rounded border border-red-200 whitespace-pre-wrap">
              {this.state.error?.toString()}
              {"\n\n"}
              {this.state.error?.stack ? this.state.error.stack : ""}
              {"\n\n"}
              {this.state.errorInfo?.componentStack ? this.state.errorInfo.componentStack : ""}
            </p>

            <p className="text-gray-600 mt-4">
              Tipp: Öffne auch “Untersuchen → Console” und kopiere den obersten roten Fehler inkl. Datei/Zeile.
            </p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}


/**
 * Parst und kanonisiert einen Delivery-URL-Parameter.
 * Entfernt leere Werte, unbekannte Werte und Duplikate.
 * Aliase werden normalisiert: in_person → presence, onsite → presence, online → online_live
 *
 * @param {string|null} param - Rohwert aus URLSearchParams.get('delivery')
 * @returns {string[]} Kanonisierte, deduplizierte Delivery-Werte
 */
function parseDeliveryParam(param) {
  if (!param) return [];
  return [...new Set(param.split(',').map(normalizeDeliveryTypeKey).filter(Boolean))];
}

/** Kurs + Termine + Standorte — identisch für Katalog- und Einzelabfrage. */
const COURSE_WITH_RELATIONS_SELECT = '*, course_events(*, bookings(count)), course_locations(*)';

/** Anbieterfelder, die die Kursliste und die Kursdetailseite brauchen. */
const COURSE_PROFILE_SELECT = 'id, bio_text, certificates, additional_locations, city, canton, verification_status, slug, package_tier, profile_published_at, website_url, basic_lead_ranking_factor';

/**
 * Liest die Kurs-ID aus einer Detail-URL (/courses/thema/ort/123-slug oder /course/123).
 * Gibt null zurück, wenn der Pfad keine Kursdetailseite ist.
 */
function getCourseIdFromPath(pathname) {
  let path = pathname || '';
  if (path.startsWith('/app/')) path = '/' + path.slice('/app/'.length);

  if (path.startsWith('/courses/')) {
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 4) return null;
    const id = (parts[3] || '').split('-')[0];
    return id || null;
  }

  if (path.startsWith('/course/')) {
    return path.split('/')[2] || null;
  }

  return null;
}

/** Zeile aus v_course_full_categories in die App-interne Kategorie-Form bringen. */
function mapCourseCategoryRow(cat) {
  return {
    course_id: cat.course_id,
    category_type: cat.level1_slug,
    category_type_label: cat.level1_label_de,
    category_area: cat.level2_slug,
    category_area_label: cat.level2_label_de,
    category_specialty: cat.level3_slug,
    category_specialty_label: cat.level3_label_de,
    category_focus: cat.level4_slug || null,
    category_focus_label: cat.level4_label_de || null,
    type_id: cat.level1_id,
    area_id: cat.level2_id,
    specialty_id: cat.level3_id,
    focus_id: cat.level4_id,
    is_primary: cat.is_primary
  };
}

// --- MAIN APP COMPONENT ---
export default function KursNaviPro() {  // 1. Initial State Logic
  const getInitialView = () => {
      // Strip /app/ prefix for QA/staging/preview environments where the app is served
      // under a /app/ base path (e.g. /app/teacher-hub, /app/agb).
      // No legitimate SPA routes start with /app/, so this is safe for all public paths.
      let path = window.location.pathname;
      if (path.startsWith('/app/')) {
          path = '/' + path.slice('/app/'.length);
      }

      if (path.startsWith('/control-room-2025')) return 'admin';

      const routes = {
          '/search': 'search',
          '/dashboard': 'dashboard',
          '/how-it-works': 'how-it-works',
          '/about': 'about',
          '/contact': 'contact',
          '/login': 'login',
          '/create-course': 'create',
          '/admin-blog': 'admin-blog',
               '/teacher-hub': 'teacher-hub',
          '/private': 'landing-private',
          '/professional': 'landing-prof',
          '/children': 'landing-kids',
          '/agb': 'agb',
          '/datenschutz': 'datenschutz',
          '/impressum': 'impressum',
          '/widerruf-storno': 'widerruf',
          '/vertrauen-sicherheit': 'trust',
          '/set-password': 'set-password',
          '/lead-confirmation': 'lead-confirmation',
          '/anfrage-freischalten': 'lead-unlock',
          '/anfrage-absagen': 'lead-respond',
          '/anfrage-beantworten': 'lead-respond',
          [TEAM_EVENT_LANDING_PATH]: 'teamevents-kreativ',
          [FERIENCAMPS_PATH]: 'feriencamps'
      };
      
      if (routes[path]) return routes[path];

      // Frühere Feriencamp-Kursartseite (Server: 301 in vercel.json). Im
      // Browser — z. B. Dev-Server oder alte In-App-Links — dasselbe Ziel.
      if (path.replace(/\/+$/, '') === LEGACY_FERIENCAMPS_THEMA_PATH) {
          window.history.replaceState({}, '', FERIENCAMPS_PATH + window.location.search);
          return 'feriencamps';
      }

      // FERIENCAMPS: /feriencamps/{kanton} — nur bekannte Kantons-Slugs
      const campCantonMatch = /^\/feriencamps\/([^/]+)\/?$/.exec(path);
      if (campCantonMatch) {
          return getCampCantonBySlug(campCantonMatch[1]) ? 'feriencamps' : 'not-found';
      }

      // KURS-IN-A-BOX: ohne Schalter (Production) wie eine unbekannte Seite
      const kursInABoxRoutes = {
          '/kurs-anbieten': 'kurs-anbieten',
          '/merkblatt-kursleiter': 'merkblatt-kursleiter',
          '/kurs-erstellen': 'box-wizard',
          '/live-praxiskurse': 'live-praxiskurse',
          '/kurs-wuenschen': 'kurs-wuenschen'
      };
      if (kursInABoxRoutes[path]) {
          return isKursInABoxEnabled() ? kursInABoxRoutes[path] : 'not-found';
      }
      // Kurs-in-a-Box: Bewertung über den Link aus der Nachfass-Mail
      if (/^\/k\/bewertung\/[^/]+\/?$/.test(path)) {
          return isKursInABoxEnabled() ? 'box-review' : 'not-found';
      }
      // Öffentliche Kurs-in-a-Box-Kursseite /k/<slug>
      if (/^\/k\/[^/]+\/?$/.test(path)) {
          return isKursInABoxEnabled() ? 'box-course' : 'not-found';
      }

      // KI-SUCHE (Preview): ausserhalb von Vorschauadressen wie eine unbekannte Seite
      if (path === '/ki-suche') {
          return isAiSearchEntryVisible() ? 'ai-search' : 'not-found';
      }

      // BLOG ROUTING
      if (path === '/blog') return 'blog';
      if (path.startsWith('/blog/')) return 'blog-detail';

      // PROVIDER DIRECTORY & PROFILE ROUTING
      // /anbieter directory → redirect to integrated search with anbieter tab
      if (path === '/anbieter') {
        const params = new URLSearchParams(window.location.search);
        params.set('tab', 'anbieter');
        window.history.replaceState({}, '', '/search?' + params.toString());
        return 'search';
      }
      if (path.startsWith('/anbieter/')) return 'provider-profile';

      // GOOGLE ADS CAMPAIGN LANDING PAGE ROUTING
      if (path.startsWith('/kampagne/')) return 'campaign-landing';

      // TEACHER PROFILE ROUTING (basic teachers without public profile)
      if (path.startsWith('/profil/')) return 'teacher-profile';

      // BEREICH LANDING PAGE ROUTING
      if (path.startsWith('/bereich/')) {
          const parts = path.split('/').filter(Boolean);
          if (parts.length >= 4) return 'bereich-szenario';
          if (parts.length >= 3) return 'bereich-landing';
          // /bereich/beruflich/ → segment overview (future phase)
          if (parts.length === 2) return 'search';
      }

      // SIMPLE TOPIC LANDING PAGE ROUTING
      // URL: /thema/{segment}/{slug} e.g. /thema/beruflich/it-digital
      if (path.startsWith('/thema/')) {
          const parts = path.split('/').filter(Boolean);
          if (parts.length >= 3) return 'thema-landing';
          return 'not-found';
      }

      // RATGEBER ROUTING
      if (path === '/ratgeber' || path.startsWith('/ratgeber/')) {
          const parts = path.split('/').filter(Boolean);
          if (parts.length >= 4) return 'ratgeber-artikel';
          if (parts.length === 3) return 'ratgeber-cluster';
          return 'ratgeber-hub';
      }

      // SEO Routing: Check for new structure /courses/topic/location/id
      if (path.startsWith('/courses/')) {
          const parts = path.split('/').filter(Boolean); // remove empty strings
          // Pattern: courses (0) -> topic (1) -> location (2) -> id (3)
          if (parts.length >= 4) return 'detail'; 
          // Pattern: courses (0) -> topic (1) -> location (2) (Programmatic Landing Page)
          if (parts.length === 3) return 'category-location';
          // Pattern: courses (0) -> topic (1) (fallback to search)
          if (parts.length >= 2) return 'search';
      }
      // Legacy Redirect Support
      if (path.startsWith('/course/')) return 'detail';

      // Only root path goes to home; everything else is 404
      if (path === '/' || path === '') return 'home';
      return 'not-found';
  };

  const [lang, setLang] = useState('de');
  const [view, setView] = useState(getInitialView);
  const [routePath, setRoutePath] = useState(() => `${window.location.pathname}${window.location.search}`);
  const [user, setUser] = useState(null);
  const [, setSession] = useState(null);
  const [isRecoveryMode, setIsRecoveryMode] = useState(false);
  const [passwordLinkExpired, setPasswordLinkExpired] = useState(false);
  const [pendingResetToken, setPendingResetToken] = useState(null);

  // Admin Impersonation State
  const [impersonatedUser, setImpersonatedUser] = useState(null);
  const impersonatedDataRequestRef = useRef(0);
  const effectiveUser = impersonatedUser || user;

  // App Data State
  const [courses, setCourses] = useState([]);
    const coursesRef = useRef([]);
    const coursesLoadedRef = useRef(false);
    const impersonatedCourseIdsRef = useRef(new Set());
    const impersonatedCoursesRef = useRef([]);
    const scrollRestoreRef = useRef(null);

  useEffect(() => {
    coursesRef.current = courses;
    if (courses.length > 0) coursesLoadedRef.current = true;
  }, [courses]);
  const [myBookings, setMyBookings] = useState([]); 
  const [savedCourses, setSavedCourses] = useState([]);
  const [savedCourseIds, setSavedCourseIds] = useState([]);
  const [teacherEarnings, setTeacherEarnings] = useState([]);
  const [articles, setArticles] = useState([]); // Blog State
  const articlesRef = useRef([]);
  useEffect(() => { articlesRef.current = articles; }, [articles]);
  const [selectedArticle, setSelectedArticle] = useState(null);
  // Theme-World Admin State
  const [selectedThemeWorldId, setSelectedThemeWorldId] = useState(null);
  const [selectedScenarioId, setSelectedScenarioId] = useState(null);
  const [themeWorldCreateNonce, setThemeWorldCreateNonce] = useState(0);
   const [loading, setLoading] = useState(true);
   const [fetchError, setFetchError] = useState(false);
  
  // UI State
  const [searchQuery, setSearchQuery] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('q') || '';
  });
  const [selectedCourse, setSelectedCourse] = useState(null);
  const [selectedTeacher, setSelectedTeacher] = useState(null);
  const [editingCourse, setEditingCourse] = useState(null);
  const [notification, setNotification] = useState(null); // { msg, type }
  const [notificationType, setNotificationType] = useState('success');

  // Load taxonomy from DB for label lookups
  const { areas: dbAreas } = useTaxonomy();

// --- FINAL FIX: Read params LIVE on every render (No useState) ---
  // Das garantiert, dass beim Navigieren die neuen Daten sofort da sind.
  let currentLocParams = { topicSlug: '', locationSlug: '' };
  
  if (window.location.pathname.startsWith('/courses/')) {
     const parts = window.location.pathname.split('/').filter(Boolean);
     // Pattern: /courses/topic/location (Länge 3)
     if (parts.length === 3) {
        currentLocParams = { topicSlug: parts[1], locationSlug: parts[2] };
     }
  }

  // Bereich Landing Page params (read live from URL)
  let bereichParams = { segment: '', slug: '', szenarioSlug: '' };
  if (window.location.pathname.startsWith('/bereich/')) {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts.length >= 4) {
      bereichParams = { segment: parts[1], slug: parts[2], szenarioSlug: parts[3] };
    } else if (parts.length >= 3) {
      bereichParams = { segment: parts[1], slug: parts[2], szenarioSlug: '' };
    }
  }

  // Simple Topic Landing Page params (read live from URL)
  // URL: /thema/{segment}/{slug}
  let themaParams = { segment: '', slug: '' };
  if (window.location.pathname.startsWith('/thema/')) {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts.length >= 3) {
      themaParams = { segment: parts[1], slug: parts[2] };
    }
  }

  // Feriencamps: Kanton aus /feriencamps/{kanton} (read live from URL)
  const feriencampCantonSlug = /^\/feriencamps\/([^/]+)\/?$/.exec(window.location.pathname)?.[1] || '';

  // Google Ads campaign landing page params (read live from URL)
  let campaignParams = { slug: '' };
  if (window.location.pathname.startsWith('/kampagne/')) {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) campaignParams = { slug: parts[1] };
  }

  // Filter States — lazy-initialized from URL to avoid URL-sync effect stripping params on first render
  const [selectedLocations, setSelectedLocations] = useState(() => {
    if (window.location.pathname !== '/search') return [];
    const p = new URLSearchParams(window.location.search).get('loc');
    return p ? p.split(',') : [];
  });
  const [locMenuOpen, setLocMenuOpen] = useState(false);
  const [selectedLanguages, setSelectedLanguages] = useState(() => {
    if (window.location.pathname !== '/search') return [];
    const p = new URLSearchParams(window.location.search).get('lang');
    return p ? p.split(',') : [];
  });
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef(null);
  const [selectedDeliveryTypes, setSelectedDeliveryTypes] = useState(() => {
    if (window.location.pathname !== '/search') return [];
    return parseDeliveryParam(new URLSearchParams(window.location.search).get('delivery'));
  });
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const deliveryMenuRef = useRef(null);
  // Initialize search filters from URL params so the URL-sync effect doesn't strip
  // them on first render (avoids React StrictMode double-effect race condition).
  const [searchType, setSearchType] = useState(() => {
    // /courses/kunst & Co.: Suche mit vorausgewähltem Bereich (eigenes Canonical).
    const topicHub = getTopicHubPageByPath(window.location.pathname);
    if (topicHub) return topicHub.searchType;
    if (window.location.pathname !== '/search') return "";
    return new URLSearchParams(window.location.search).get('type') || "";
  });
  const [searchAutoType, setSearchAutoType] = useState(() => {
    if (window.location.pathname !== '/search') return false;
    return new URLSearchParams(window.location.search).get('autoType') === '1';
  });
  const [searchArea, setSearchArea] = useState(() => {
    const topicHub = getTopicHubPageByPath(window.location.pathname);
    if (topicHub) return topicHub.searchArea;
    if (window.location.pathname !== '/search') return "";
    return new URLSearchParams(window.location.search).get('area') || "";
  });
  const [searchSpecialty, setSearchSpecialty] = useState(() => {
    if (window.location.pathname !== '/search') return "";
    return new URLSearchParams(window.location.search).get('spec') || "";
  });
  const [searchFocus, setSearchFocus] = useState(() => {
    if (window.location.pathname !== '/search') return "";
    return new URLSearchParams(window.location.search).get('focus') || "";
  });
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const [selectedCatPath, setSelectedCatPath] = useState([]);
  const [filterDateFrom, setFilterDateFrom] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('from') || '';
  });
  const [filterDateTo, setFilterDateTo] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('to') || '';
  });
  const [filterPriceMax, setFilterPriceMax] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('price') || '';
  });
  const [filterLevel, setFilterLevel] = useState(() => {
    if (window.location.pathname !== '/search') return 'All';
    return new URLSearchParams(window.location.search).get('level') || 'All';
  });
  const [filterPro, setFilterPro] = useState(() => {
    if (window.location.pathname !== '/search') return false;
    return new URLSearchParams(window.location.search).get('pro') === '1';
  });
  const [filterDirectBooking, setFilterDirectBooking] = useState(() => {
    if (window.location.pathname !== '/search') return false;
    return new URLSearchParams(window.location.search).get('booking') === '1';
  });
  const [selectedSaule, setSelectedSaule] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('saule') || '';
  });
  const [selectedKursart, setSelectedKursart] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('kursart') || '';
  });
  const [searchTab, setSearchTab] = useState(() => {
    if (window.location.pathname !== '/search') return 'kurse';
    return new URLSearchParams(window.location.search).get('tab') === 'anbieter' ? 'anbieter' : 'kurse';
  });

  // --- UMKREISSUCHE ---
  // radiusOrigin ist der Ausgangsort. Bei einem manuell gewaehlten Ort steht
  // nur seine Kennung (z.B. plz:8001:Zuerich) in der Adresszeile — ein
  // Geraetestandort NIE: dessen Koordinaten bleiben ausschliesslich im
  // Seitenzustand (siehe src/lib/deviceLocation.js).
  const [radiusOrigin, setRadiusOrigin] = useState(null);
  const [pendingRadiusPlaceId, setPendingRadiusPlaceId] = useState(() => {
    if (window.location.pathname !== '/search') return '';
    return new URLSearchParams(window.location.search).get('near') || '';
  });
  const [radiusKm, setRadiusKm] = useState(() => {
    if (window.location.pathname !== '/search') return 0;
    const raw = Number(new URLSearchParams(window.location.search).get('radius'));
    return RADIUS_OPTIONS.includes(raw) ? raw : 0;
  });
  const [searchMapView, setSearchMapView] = useState(() => {
    if (window.location.pathname !== '/search') return false;
    return new URLSearchParams(window.location.search).get('map') === '1';
  });
  const [placesIndex, setPlacesIndex] = useState(null);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState(false);

  const catMenuRef = useRef(null);
  const locMenuRef = useRef(null);
  // Guard: prevent syncFromUrl from re-applying state during programmatic URL updates
  const isUrlSyncingRef = useRef(false);

  // Ortstabelle (rund 200 KB) erst auf Anforderung laden — wer die
  // Umkreissuche nicht benutzt, laedt sie nie.
  const ensurePlacesIndex = useCallback(() => {
    if (placesIndex || placesLoading) return;
    setPlacesLoading(true);
    setPlacesError(false);
    loadSwissPlaces()
      .then((index) => { setPlacesIndex(index); })
      .catch(() => { setPlacesError(true); })
      .finally(() => { setPlacesLoading(false); });
  }, [placesIndex, placesLoading]);

  // Ein `near=`-Parameter in der Adresszeile (geteilter Link, Zurueck-Taste)
  // braucht die Ortstabelle, um wieder zu Koordinaten zu werden.
  useEffect(() => {
    if (!pendingRadiusPlaceId) return;
    if (!placesIndex) { ensurePlacesIndex(); return; }
    const place = resolvePlaceId(placesIndex, pendingRadiusPlaceId);
    setPendingRadiusPlaceId('');
    if (place) {
      setRadiusOrigin({
        id: place.id,
        label: place.label,
        lat: place.lat,
        lng: place.lng,
        source: 'place',
        approximate: true,
      });
    } else {
      // Unbekannte Kennung: Umkreis bleibt aus statt auf einen geratenen Ort
      // zu zeigen.
      setRadiusKm(0);
    }
  }, [pendingRadiusPlaceId, placesIndex, ensurePlacesIndex]);

  // Die Ortstabelle braucht es in ZWEI Faellen: fuer den Umkreis und fuer die
  // Kartenansicht. Ohne sie laesst sich kein Kursort einem Punkt zuordnen —
  // die Karte bliebe leer, auch wenn gar kein Umkreis gesetzt ist.
  useEffect(() => {
    if ((radiusOrigin || searchMapView) && !placesIndex) ensurePlacesIndex();
  }, [radiusOrigin, searchMapView, placesIndex, ensurePlacesIndex]);

  const radiusActive = Boolean(radiusOrigin) && RADIUS_OPTIONS.includes(radiusKm) && Boolean(placesIndex);

  // Bei aktivem Umkreis muss EIN UND DERSELBE Veranstaltungsort sowohl im
  // Umkreis liegen als auch zum Kantonsfilter passen. Ohne das erfuellte ein
  // Kurs mit Terminen in Bern und Aarburg die Kombination «Kanton Bern» +
  // «50 km um Zuerich» ueber zwei verschiedene Orte.
  // «Online» und «Ausland» sind keine Kantone und bleiben unberuehrt.
  const radiusCantons = useMemo(() => realCantonSelections(selectedLocations), [selectedLocations]);

  // Ein Resolver mit Zwischenspeicher pro Kurs. Haengt am Datumsfilter, weil
  // bei aktivem Zeitraum nur die dazu passenden Termine (und damit deren Orte)
  // als raeumliche Treffer zaehlen duerfen.
  const resolveCourseGeo = useMemo(
    () => createGeoResolver(placesIndex, { dateFrom: filterDateFrom, dateTo: filterDateTo }),
    [placesIndex, filterDateFrom, filterDateTo],
  );

  const resetRadiusFilter = useCallback(() => {
    setRadiusOrigin(null);
    setPendingRadiusPlaceId('');
    setRadiusKm(0);
  }, []);

  // Spiegel des Ausgangsorts fuer syncFromUrl: der Effekt dort laeuft nur
  // einmal und darf den aktuellen Wert nicht als Abhaengigkeit brauchen.
  const radiusOriginRef = useRef(null);
  useEffect(() => { radiusOriginRef.current = radiusOrigin; }, [radiusOrigin]);

  const t = TRANSLATIONS[lang] || TRANSLATIONS['de'];

  // --- SEO HELPERS (v3.1) - Now imported from siteConfig ---
  // BASE_URL, siteSlugify, siteBuildCoursePath imported at top
  // Local aliases for backwards compatibility within this file
  const slugify = siteSlugify;
  const buildCoursePath = siteBuildCoursePath;


  // --- ACTIONS & HANDLERS ---
  const changeLanguage = async (newLang) => {
    setLang(newLang);
    if (user && user.id) {
        await supabase.from('profiles').update({ preferred_language: newLang }).eq('id', user.id);
    }
  };

  // --- SEO: Dynamic lang attribute ---
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // --- Scroll restoration on view change, tab change, or back/forward nav ---
  // Dependencies: view (page change) + searchTab (tab switch within /search).
  // requestAnimationFrame ensures the scroll happens after the browser has
  // finished laying out the new DOM, fixing "tabs only visible after scrolling".
  useLayoutEffect(() => {
    if (scrollRestoreRef.current != null) {
      const y = scrollRestoreRef.current;
      scrollRestoreRef.current = null;
      requestAnimationFrame(() => window.scrollTo(0, y));
    } else {
      requestAnimationFrame(() => window.scrollTo(0, 0));
    }
  }, [view, searchTab]);

    const getCatLabel = (key) => {
      if (!key) return '';

      // 1. Priorität: Legacy Labels (Flache Liste) prüfen
      const legacyTranslation = (CATEGORY_LABELS || {})[key];
      if (legacyTranslation && legacyTranslation[lang]) return legacyTranslation[lang];

      // 2. Priorität: Kategorie-Typen prüfen (z.B. "beruflich")
      if (CATEGORY_TYPES && CATEGORY_TYPES[key]) {
          return CATEGORY_TYPES[key][lang] || CATEGORY_TYPES[key]['de'];
      }

      // 3. Priorität: DB-Taxonomie durchsuchen
      if (dbAreas && dbAreas.length > 0) {
          // Exakter Match
          let area = dbAreas.find(a => a.slug === key);
          // Partieller Match (z.B. it_digital -> it_digitales)
          if (!area) {
              area = dbAreas.find(a => a.slug.startsWith(key) || key.startsWith(a.slug));
          }
          if (area) {
              return area[`label_${lang}`] || area.label_de || key;
          }
      }

      // Fallback: Einfach den Key anzeigen (besser als nichts)
      return key;
    };

  const showNotification = useCallback((msg, type = 'success') => {
    setNotification(msg);
    setNotificationType(type);
    setTimeout(() => setNotification(null), 5000);
  }, []);

  const handleAdminSessionExpired = useCallback(() => {
    setUser(null);
    setImpersonatedUser(null);
    window.history.replaceState({ view: 'login' }, '', '/login');
    setView('login');
  }, []);

  // Store token from email link for manual verification (user must click a button).
  // Auto-verification fails because Proofpoint URL Defense scans pages with a
  // headless browser, executing JS and consuming the token before the real user.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenHash = params.get('token_hash');
    const type = params.get('type');
    if (!tokenHash || !type) return;

    window.history.replaceState(null, '', '/set-password');
    setPendingResetToken({ tokenHash, type });
    setView('set-password');
  }, []);

  // Handle Supabase auth hash fragments (#message=...&sb= and #error=...&sb=)
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || hash.length < 2) return;
    const params = new URLSearchParams(hash.replace('#', ''));

    // Handle Supabase auth error fragments (e.g. expired password reset links)
    const errorCode = params.get('error_code');
    if (errorCode) {
      if (errorCode === 'otp_expired') {
        setPasswordLinkExpired(true);
        window.history.replaceState(null, '', '/set-password');
        setView('set-password');
      } else {
        const desc = params.get('error_description')?.replace(/\+/g, ' ');
        showNotification(desc || 'Ein Fehler ist aufgetreten.', 'error');
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      return;
    }

    // Handle success message fragments
    if (!hash.includes('message=')) return;
    const message = params.get('message');
    if (!message) return;

    // Map English Supabase messages to German
    const messageMap = {
      'Confirmation link accepted. Please proceed to confirm link sent to the other email':
        'Bestätigungslink akzeptiert. Bitte bestätige auch den Link, der an deine andere E-Mail-Adresse gesendet wurde.',
      'Email confirmed':
        'E-Mail-Adresse bestätigt.',
      'Signup confirmation email sent':
        'Bestätigungs-E-Mail wurde gesendet.',
    };
    const translated = messageMap[message] || message;
    showNotification(translated, 'success');

    // Clean up the hash from the URL
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

  const handleLogout = async () => { await supabase.auth.signOut(); showNotification("Logged out successfully"); setView('home'); };

  const runAdminAction = useCallback(async (payload) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      throw new Error('Nicht eingeloggt');
    }

    const response = await fetch('/api/admin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Admin-Aktion fehlgeschlagen');
    }

    return data;
  }, []);

  const loadImpersonatedData = useCallback(async (targetUserId) => {
    if (!targetUserId) return;

    const requestId = ++impersonatedDataRequestRef.current;

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      const params = new URLSearchParams({
        action: 'user-data',
        userId: targetUserId,
        // Prevent a cached response or an older in-flight request from
        // restoring stale course metadata after an admin save.
        refresh: String(Date.now())
      });
      const res = await fetch(`/api/admin?${params}`, {
        headers: { 'Authorization': `Bearer ${session.access_token}` },
        cache: 'no-store'
      });
      if (res.ok) {
        const json = await res.json();
        if (requestId !== impersonatedDataRequestRef.current) return;
        const impersonatedCourses = Array.isArray(json.courses) ? json.courses : [];
        impersonatedCoursesRef.current = impersonatedCourses;

        // The admin session cannot see provider drafts through the normal
        // client query. Merge the admin-only result into the shared course
        // state so Dashboard can render the represented provider's courses.
        setCourses((currentCourses) => {
          const previousImpersonatedIds = impersonatedCourseIdsRef.current;
          const currentIds = new Set(impersonatedCourses.map(course => String(course.id)));
          const retainedCourses = currentCourses.filter(course => {
            const courseId = String(course.id);
            return !previousImpersonatedIds.has(courseId) && !currentIds.has(courseId);
          });

          impersonatedCourseIdsRef.current = currentIds;
          return mergeImpersonatedCourses(retainedCourses, impersonatedCourses);
        });

        setMyBookings(json.bookings || []);
        setSavedCourses(json.savedCourses || []);
        setSavedCourseIds((json.savedCourses || []).map(c => c.id));
        setTeacherEarnings(json.earnings || []);
      }
    } catch (e) {
      console.warn('Failed to load impersonated user data:', e);
    }
  }, []);

  const handleCourseSaved = useCallback((savedCourse) => {
    if (!savedCourse?.id) return;
    const savedId = String(savedCourse.id);
    impersonatedCoursesRef.current = impersonatedCoursesRef.current.some((course) => String(course.id) === savedId)
      ? impersonatedCoursesRef.current.map((course) => String(course.id) === savedId ? { ...course, ...savedCourse } : course)
      : [...impersonatedCoursesRef.current, savedCourse];

    setCourses((currentCourses) => currentCourses.map((course) => (
      String(course.id) === savedId ? { ...course, ...savedCourse } : course
    )));
  }, []);

  const handleDeleteCourse = async (courseId) => {
    if (!window.confirm("Are you sure you want to delete this course?")) return;

    // Hole Kurs-Daten vor dem Löschen um die image_url zu bekommen
    const courseToDelete = courses.find(c => c.id === courseId);
    const imageUrl = courseToDelete?.image_url;
    const previousCourses = courses;

    setCourses(prev => prev.filter(c => c.id !== courseId));

    try {
      if (impersonatedUser?.id) {
        await runAdminAction({
          action: 'delete-course',
          userId: impersonatedUser.id,
          courseId
        });
      } else {
        const { error } = await supabase.from('courses').delete().eq('id', courseId);
        if (error) throw error;
      }
    } catch (error) {
      setCourses(previousCourses);
      showNotification("Error deleting: " + error.message);
      return;
    }

    // Prüfe ob das Bild noch von anderen Kursen verwendet wird
    // Bei Impersonation überspringen — Admin-API macht das serverseitig
    if (imageUrl && !impersonatedUser?.id) {
      const isUsed = await isImageUsedByOtherCourses(imageUrl, courseId);
      if (!isUsed) {
        // Bild wird nicht mehr verwendet - aus Storage löschen
        await deleteImageFromStorage(imageUrl);
      }
    }

    showNotification("Course deleted.");
  };

  const handleUpdateCourseStatus = async (courseId, newStatus) => {
    if (newStatus === 'published') {
      const course = courses.find(c => c.id === courseId);
      if (!hasCompleteCourseCategory(course)) {
        showNotification('Veröffentlichen ist erst mit einer vollständigen Kategorie möglich.');
        return;
      }
    }

    const previousCourses = courses;
    // Update local state immediately for responsive UI
    setCourses(prev => prev.map(c => c.id === courseId ? { ...c, status: newStatus } : c));

    try {
      let error;
      if (impersonatedUser?.id) {
        await runAdminAction({
          action: 'set-course-status',
          userId: impersonatedUser.id,
          courseId,
          newStatus
        });
      } else {
        const result = await supabase
          .from('courses')
          .update({ status: newStatus })
          .eq('id', courseId)
          .select('id, status')
          .single();
        ({ error } = result);
        if (!error && result.data?.status !== newStatus) {
          throw new Error('Der Kursstatus konnte nicht gespeichert werden.');
        }
      }
      if (error) {
        throw error;
      }
      const statusLabels = { draft: 'Entwurf', published: 'Veröffentlicht' };
      await refreshCoursesAfterMutation(fetchCourses, { followupDelayMs: newStatus === 'published' ? 600 : 0 });
      showNotification(`Kurs-Status: ${statusLabels[newStatus] || newStatus}`);
    } catch (error) {
      showNotification("Fehler: " + error.message);
      setCourses(previousCourses);
    }
  };

  const handleCancelEvent = async (eventId, reason) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Nicht eingeloggt');

      const response = await fetch('/api/cancel-event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`
        },
        body: JSON.stringify({ eventId, reason, impersonatedUserId: impersonatedUser?.id || null })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Fehler beim Absagen');
      showNotification(`Termin abgesagt. ${data.refundedBookings || 0} Buchung(en) erstattet.`);
      // Refresh courses to update cancelled_at in course_events
      await fetchCourses();
      // Refresh bookings if student view is also affected
      if (impersonatedUser?.id) {
        await loadImpersonatedData(impersonatedUser.id);
      } else if (user?.id) {
        await fetchBookings(user.id);
      }
    } catch (err) {
      showNotification('Fehler: ' + err.message);
    }
  };

  const handleEditCourse = (course) => {
      setEditingCourse(course);
      setView('create');
  };

  const handleDuplicateCourse = async (courseId) => {
    try {
      // Fetch full course data
      const { data: original, error: fetchError } = await supabase
        .from('courses')
        .select('*')
        .eq('id', courseId)
        .single();
      if (fetchError) throw fetchError;

      // Build copy payload — exclude DB-managed fields and events
      const { id, created_at, updated_at, course_events, ...rest } = original;
      const copy = {
        ...rest,
        title: `Kopie von ${original.title}`,
        status: 'draft',
        start_date: null,
      };

      const { data: inserted, error: insertError } = await supabase
        .from('courses')
        .insert([copy])
        .select()
        .single();
      if (insertError) throw insertError;

      const newId = inserted.id;

      // Copy course_category_assignments
      const { data: cats } = await supabase
        .from('course_category_assignments')
        .select('level3_id, level4_id, is_primary')
        .eq('course_id', courseId);
      if (cats && cats.length > 0) {
        await supabase.from('course_category_assignments').insert(
          cats.map(c => ({ ...c, course_id: newId }))
        );
      }

      // Copy course_locations (lead/flex courses)
      const { data: locs } = await supabase
        .from('course_locations')
        .select('street, city, canton, sort_order')
        .eq('course_id', courseId);
      if (locs && locs.length > 0) {
        await supabase.from('course_locations').insert(
          locs.map(l => ({ ...l, course_id: newId }))
        );
      }

      await refreshCoursesAfterMutation(fetchCourses);
      showNotification('Kurs wurde kopiert. Du kannst ihn jetzt bearbeiten.');
    } catch (err) {
      showNotification('Fehler beim Kopieren: ' + err.message);
    }
  };

  const handleSearchSubmit = () => {
      setView('search');
      window.scrollTo({ top: 0, behavior: 'smooth' }); 
  };

  // --- DATA FETCHING & FILTER LOGIC ---
  // --- DATA FETCHING & FILTER LOGIC ---
  const normalizeCourse = (c) => {
    const hasStoredCategory = c.category_level3_id != null
      || c.category_specialty_id != null;

    // Bereits neues Schema?
    if (c.category_type) {
      const normalizedType = normalizeCategoryType(c.category_type);
      const syntheticCategories = buildSyntheticCategories({ ...c, category_type: normalizedType });
      const primary = getPrimaryCategorySlug({ ...c, category_type: normalizedType, all_categories: syntheticCategories });
      const categories =
        Array.isArray(c.categories) && c.categories.length > 0 ? c.categories : [primary];

      return {
        ...c,
        category_type: normalizedType,
        has_stored_category: hasStoredCategory,
        primary_category: primary,
        categories,
        all_categories: syntheticCategories,
        delivery_types: getNormalizedDeliveryTypes(c)
      };
    }

    // Migration Logic for legacy courses
    let type = 'privat_hobby';
    let area = 'alltag_leben';
    let specialty = 'Sonstiges';
    let age = ['age_26_59'];
    let level = 'all_levels';
    const oldCat = (c.category || "").toLowerCase();

    if (
      oldCat.includes('professional') ||
      oldCat.includes('beruflich') ||
      oldCat.includes('business')
    ) {
      type = 'beruflich';
      area = 'soft_skills';
      if (oldCat.includes('business')) area = 'business_mgmt';
      if (oldCat.includes('tech') || oldCat.includes('it') || oldCat.includes('data')) area = 'it_digital';
      if (oldCat.includes('marketing')) area = 'marketing';
    } else if (oldCat.includes('children') || oldCat.includes('kinder') || oldCat.includes('kids')) {
      type = 'kinder_jugend';
      area = 'freizeit_hobbys';
      age = ['age_7_9', 'age_10_12'];
      if (oldCat.includes('school') || oldCat.includes('math')) area = 'schule_lernen';
    } else {
      if (oldCat.includes('music') || oldCat.includes('musik') || oldCat.includes('guitar')) area = 'musik';
      else if (oldCat.includes('sport') || oldCat.includes('yoga') || oldCat.includes('fitness')) area = 'sport_fitness';
      else if (oldCat.includes('cook') || oldCat.includes('kochen')) area = 'kochen_genuss';
      else if (oldCat.includes('art') || oldCat.includes('kunst')) area = 'kunst_kreativ';
      else if (oldCat.includes('language') || oldCat.includes('sprache')) area = 'sprachen_privat';
    }

    // Default für Multi-Kategorien
    const primary_category = area;
    const categories = [primary_category];

    return {
      ...c,
      category_type: type,
      has_stored_category: hasStoredCategory,
      category_area: area,
      category_specialty: specialty,
      target_age_groups: age,
      level,
      primary_category,
      categories,
      delivery_types: getNormalizedDeliveryTypes(c)
    };
  };


  /**
   * Rohdaten aus der DB (Kurszeile, Anbieterprofil, Kategoriezeilen) in den
   * angereicherten Kursdatensatz überführen, den die Oberfläche erwartet.
   * Wird von der Katalogabfrage und von der Einzelabfrage der Kursdetailseite
   * genutzt, damit beide Wege exakt dieselben Felder liefern.
   */
  const buildCourseRecord = (c, prof, courseCategories = []) => {
    const normalized = normalizeCourse(c);

    // Build category_paths for TeacherForm compatibility
    // NOTE: type uses SLUG, area uses NUMERIC ID (because getAreasLocal returns _areaIds),
    // specialty and focus use LABELS (because dropdowns display labels)
    const categoryPaths = courseCategories.map(cat => {
      return {
        type: cat.category_type,           // slug (e.g., "professionell")
        area: cat.area_id,                 // numeric ID (e.g., 22) - getAreasLocal returns IDs
        specialty: cat.category_specialty_label || cat.category_specialty || '', // label (e.g., "Hauswirtschaft")
        focus: cat.category_focus_label || cat.category_focus || '',             // label (e.g., "Bäuerliche Hauswirtschaft")
        is_primary: cat.is_primary
      };
    });

    const instructorTier = (prof?.package_tier || 'basic').toLowerCase();
    return {
      ...normalized,
      instructor_bio: prof?.bio_text,
      instructor_certificates: prof?.certificates,
      additional_locations: prof?.additional_locations,
      instructor_verified: prof?.verification_status === 'verified',
      // Paket des Anbieters (basic/pro/premium/enterprise) — für das Abzeichen
      // «KursNavi-Partner» bzw. «Etablierter Anbieter» in der Kurssuche.
      instructor_tier: instructorTier,
      instructor_slug: prof?.slug || null,
      instructor_website_url: prof?.website_url || null,
      instructor_homepage_link_rel: getHomepageLinkRel(instructorTier),
      instructor_has_public_profile: ['pro', 'premium', 'enterprise'].includes(instructorTier) && !!prof?.slug && !!prof?.profile_published_at,
      // Ranking-Abschlag für Basic-Anbieter mit vielen qualifizierten Leads.
      // Kommt aus derselben Profil-Abfrage wie die übrigen Anbieterdaten —
      // die Kurslisten stellen dafür keine zusätzliche Abfrage.
      basic_lead_ranking_factor: prof?.basic_lead_ranking_factor ?? 1,
      all_categories: courseCategories.length > 0 ? courseCategories : buildSyntheticCategories(normalized), // Add real or synthesized categories
      has_stored_category: normalized.has_stored_category || courseCategories.some(cat => cat.specialty_id != null),
      category_paths: categoryPaths, // Add category_paths for TeacherForm
    };
  };

  /**
   * Lädt genau einen Kurs samt Anbieter und Kategorien.
   *
   * Beim Direkteinstieg auf eine Kursdetailseite (Google-Treffer, geteilter Link,
   * Reload) musste die Seite bisher auf den kompletten Kurskatalog warten — mehrere
   * Megabyte für eine Seite, die nur einen Kurs zeigt. Diese Abfrage liefert genau
   * den einen Kurs; der Katalog lädt unabhängig davon im Hintergrund weiter.
   */
  const fetchSingleCourse = async (courseId) => {
    const { data: courseRows, error: courseError } = await supabase
      .from('courses')
      .select(COURSE_WITH_RELATIONS_SELECT)
      .eq('id', courseId);

    const courseRow = (courseRows || [])[0];
    if (courseError || !courseRow) return null;

    const [profileResult, categoryResult] = await Promise.all([
      courseRow.user_id
        ? supabase.from('profiles').select(COURSE_PROFILE_SELECT).eq('id', courseRow.user_id)
        : Promise.resolve({ data: [] }),
      supabase.from('v_course_full_categories').select('*').eq('course_id', courseRow.id),
    ]);

    const courseCategories = (categoryResult?.data || []).map(mapCourseCategoryRow);
    return buildCourseRecord(courseRow, (profileResult?.data || [])[0], courseCategories);
  };

  const fetchCourses = async () => {
    try {
      // Supabase hydrates the persisted auth session asynchronously. Wait for
      // that hydration before querying courses so an authenticated provider's
      // own drafts are included on the first app load as well.
      await supabase.auth.getSession();
      // Nur der erste Ladevorgang zeigt den Ladezustand. Spätere Hintergrund-
      // Aktualisierungen (z. B. nach einer Token-Erneuerung) dürfen eine bereits
      // sichtbare Seite nicht gegen einen Spinner tauschen.
      if (!coursesLoadedRef.current) setLoading(true);
      setFetchError(false);

      // V3.0 Data Sync (robust): Lade Kurse + Events zuerst, Profile danach separat (kein fragiler Join)
      const { data: courseData, error: courseError } = await supabase
        .from('courses')
        .select(`*, course_events(*, bookings(count)), course_locations(*)`)
        .order('created_at', { ascending: false });

      if (courseError) throw courseError;

      // Instructor-Profile in einer zweiten Query holen
      const userIds = [...new Set((courseData || []).map(c => c.user_id).filter(Boolean))];

      let profileMap = {};
      if (userIds.length > 0) {
        const { data: profileData, error: profileError } = await supabase
          .from('profiles')
          .select('id, bio_text, certificates, additional_locations, city, canton, verification_status, slug, package_tier, profile_published_at, website_url, basic_lead_ranking_factor')
          .in('id', userIds);

        if (!profileError && profileData) {
          profileMap = Object.fromEntries(profileData.map(p => [p.id, p]));
        }
      }

      // Load all course categories for multi-category search support
      const courseIds = (courseData || []).map(c => c.id).filter(Boolean);
      let categoriesMap = {};

      if (courseIds.length > 0) {
        const { data: categoriesData, error: categoriesError } = await supabase
          .from('v_course_full_categories')
          .select('*')
          .in('course_id', courseIds);

        if (!categoriesError && categoriesData) {
          categoriesMap = categoriesData.reduce((acc, cat) => {
            if (!acc[cat.course_id]) {
              acc[cat.course_id] = [];
            }
            acc[cat.course_id].push(mapCourseCategoryRow(cat));
            return acc;
          }, {});
        }
      }

      const migratedData = (courseData || []).map(c => buildCourseRecord(c, profileMap[c.user_id], categoriesMap[c.id] || []));

      // A normal client refresh cannot see drafts belonging to the provider
      // represented by an admin. Keep the protected impersonation result in
      // the shared list so navigation-triggered refreshes do not make them
      // disappear from the provider dashboard.
      const coursesForState = impersonatedCoursesRef.current.length > 0
        ? mergeImpersonatedCourses(migratedData, impersonatedCoursesRef.current)
        : migratedData;
      setCourses(coursesForState);
      
      // Deep Link Logic (SEO Enhanced)
      const path = window.location.pathname;
      let urlId = null;

      if (path.startsWith('/courses/')) {
          const parts = path.split('/').filter(Boolean);
          // Expecting: courses/topic/location/ID or courses/topic/location/ID-slug
          if (parts.length >= 4) {
              const lastPart = parts[3];
              // Extract ID if it contains a slug (e.g. "123-yoga-course" -> "123")
              urlId = lastPart.split('-')[0];
          } else if (parts.length === 3) {
             // Programmatic Landing Page: /courses/topic/location/
             setView('category-location');
          } else if (parts.length >= 2) {
             // Pre-fill filters for category pages (Topic/Location)
             setView('search');
          }
      } else if (path.startsWith('/course/')) {
          // Legacy support
          urlId = path.split('/')[2];
      }

      if (migratedData && urlId) {
          const found = migratedData.find(c => c.id == urlId);
          if (found) {
              setSelectedCourse(found);
              setView('detail');

              // --- SEO TRAFFIC COP (v3.1) ---
              // Bestimmt die einzig wahre URL (ASCII-safe Slugs, konsistent mit Sitemap & DetailView)
              const canonicalPath = buildCoursePath(found);

              // Silent Fix: Wenn die aktuelle URL nicht der Canonical entspricht (falsche Kategorie oder Legacy), korrigieren.
              if (window.location.pathname !== canonicalPath) {
                window.history.replaceState({ view: 'detail', courseId: found.id }, '', withTrackingParams(canonicalPath));
              }
          } else {
              // --- SEO: 301 Redirect for expired/missing courses ---
              // Course not found - redirect to parent category to preserve SEO value
              if (path.startsWith('/courses/')) {
                  const parts = path.split('/').filter(Boolean);
                  if (parts.length >= 3) {
                      // Redirect to category-location page: /courses/topic/location/
                      const redirectPath = `/${parts[0]}/${parts[1]}/${parts[2]}/`;
                      window.history.replaceState({ view: 'category-location' }, '', withTrackingParams(redirectPath));
                      setView('category-location');
                  } else {
                      // Fallback to search
                      setView('search');
                  }
              } else {
                  // Legacy URL without category info - redirect to search
                  window.history.replaceState({ view: 'search' }, '', withTrackingParams('/search'));
                  setView('search');
              }
          }
      }
    } catch (error) { console.error('Error:', error.message); showNotification("Error loading courses"); setFetchError(true); } finally { setLoading(false); }
   };

  const fetchArticles = async () => {
      const { data } = await supabase.from('articles').select('*');
      if (data) setArticles(data);
      
      // Check URL for direct blog access
      const path = window.location.pathname;
      if (path.startsWith('/blog/') && path.length > 6) {
          const slug = path.split('/')[2];
          const found = data?.find(a => a.slug === slug);
          if (found) {
              setSelectedArticle(found);
              setView('blog-detail');
          }
      }
  };

  const fetchBookings = async (userId) => {
      try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const { data, error } = await supabase
          .from('bookings')
          .select('*, courses(*), course_events(*)')
          .eq('user_id', userId)
          .in('status', ['confirmed', 'refunded'])
          .or(`status.eq.confirmed,refunded_at.gt.${thirtyDaysAgo}`);

        if (error) {
          throw error;
        }

        // Merge booking data with course data so Dashboard can show booking-specific info
        setMyBookings(data ? data.map(booking => ({
          ...booking.courses,
          booking_id: booking.id,
          booking_type: booking.booking_type,
          booking_status: booking.status,
          paid_at: booking.paid_at,
          delivered_at: booking.delivered_at,
          auto_refund_until: booking.auto_refund_until,
          is_paid: booking.is_paid,
          disputed_at: booking.disputed_at,
          refunded_at: booking.refunded_at,
          goodwill_status: booking.goodwill_status,
          goodwill_requested_at: booking.goodwill_requested_at,
          goodwill_request_message: booking.goodwill_request_message,
          goodwill_decided_at: booking.goodwill_decided_at,
          goodwill_decision_message: booking.goodwill_decision_message,
          goodwill_refund_percent: booking.goodwill_refund_percent,
          goodwill_refund_amount_cents: booking.goodwill_refund_amount_cents,
          payout_eligible_at: booking.payout_eligible_at,
          event_id: booking.event_id,
          event: booking.course_events
        })).filter(Boolean) : []);
      } catch (error) {
        console.warn('Failed to fetch bookings:', error);
        setMyBookings([]);
      }
    };

  const fetchSavedCourses = async (userId) => {
    if (!userId) { setSavedCourses([]); setSavedCourseIds([]); return; }

    // Try join first (works if FK relationship is available in PostgREST)
    let { data, error } = await supabase
      .from('saved_courses')
      .select('course_id, created_at, courses(*)')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    const isRelationshipError =
      error &&
      (
        error.code === 'PGRST200' ||
        (error.message || '').includes("Could not find a relationship between") ||
        (error.message || '').includes("relationship between")
      );

    // Fallback if join is not available yet
    if (isRelationshipError) {
      const fallback = await supabase
        .from('saved_courses')
        .select('course_id, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      data = fallback.data;
      error = fallback.error;

      if (!error) {
        const ids = (data || []).map(r => r.course_id).filter(Boolean);
        if (ids.length === 0) {
          setSavedCourses([]);
          setSavedCourseIds([]);
          return;
        }

        const coursesRes = await supabase
          .from('courses')
          .select('*')
          .in('id', ids);

        if (!coursesRes.error) {
          const courseMap = new Map((coursesRes.data || []).map(c => [c.id, c]));
          const ordered = ids.map(id => courseMap.get(id)).filter(Boolean);
          setSavedCourses(ordered);
          setSavedCourseIds(ids);
          return;
        }
      }
    }

    if (error) {
      console.error('Error loading saved courses:', error.message);
      setSavedCourses([]);
      setSavedCourseIds([]);
      return;
    }

    const ids = (data || []).map(r => r.course_id).filter(Boolean);
    const list = (data || []).map(r => r.courses).filter(Boolean);
    setSavedCourses(list);
    setSavedCourseIds(ids);
  };

  const syncPendingSavedCourse = async (userId) => {
    const pending = readStored('pendingSavedCourseId');
    if (!pending || !userId) return;

    const courseId = Number(pending);
    removeStored('pendingSavedCourseId');

    if (!courseId) return;

    const { error } = await supabase
      .from('saved_courses')
      .upsert({ user_id: userId, course_id: courseId }, { onConflict: 'user_id,course_id' });

    if (!error) {
      fetchSavedCourses(userId);
      showNotification("Kurs zur Merkliste hinzugefügt.");
    }
  };

  const toggleSaveCourse = async (course) => {
    if (!course?.id) return;

    if (!user) {
      writeStored('pendingSavedCourseId', String(course.id));
      showNotification("Bitte anmelden, um Kurse zu merken.");
      setView('login');
      return;
    }

    const courseId = Number(course.id);
    const isSaved = savedCourseIds.includes(courseId);

    if (isSaved) {
      const { error } = await supabase
        .from('saved_courses')
        .delete()
        .eq('user_id', user.id)
        .eq('course_id', courseId);

      if (error) {
        showNotification("Fehler beim Entfernen: " + error.message);
        return;
      }
      showNotification("Aus Merkliste entfernt.");
    } else {
      const { error } = await supabase
        .from('saved_courses')
        .upsert({ user_id: user.id, course_id: courseId }, { onConflict: 'user_id,course_id' });

      if (error) {
        showNotification("Fehler beim Merken: " + error.message);
        return;
      }
      showNotification("Kurs gemerkt.");
    }

    fetchSavedCourses(user.id);
  };


    const fetchTeacherEarnings = async (userId) => {
      const { data: myCourses, error: myCoursesError } = await supabase
        .from('courses')
        .select('id, title, price')
        .eq('user_id', userId);

      if (myCoursesError) {
        console.error('Error loading teacher courses:', myCoursesError.message);
        return;
      }

      if (!myCourses || myCourses.length === 0) return;

      const courseIds = myCourses.map(c => c.id);

      // Try join to profiles first (requires DB relationship bookings.user_id -> profiles.id)
      let { data: bookings, error: bookingsError } = await supabase
        .from('bookings')
        .select('*, profiles!user_id(full_name, email)')
        .in('course_id', courseIds);

      const isRelationshipError =
        bookingsError &&
        (
          bookingsError.code === 'PGRST200' ||
          (bookingsError.message || '').includes("Could not find a relationship between") ||
          (bookingsError.message || '').includes("relationship between 'bookings' and 'profiles'")
        );

      if (isRelationshipError) {
        // Fallback: load bookings without join
        const fallback = await supabase
          .from('bookings')
          .select('*')
          .in('course_id', courseIds);

        bookings = fallback.data;
        bookingsError = fallback.error;

        // If we got bookings, enrich with profiles in a second query
        if (!bookingsError && bookings && bookings.length > 0) {
          const studentIds = [...new Set(bookings.map(b => b.user_id).filter(Boolean))];

          if (studentIds.length > 0) {
            const { data: studentProfiles, error: profilesError } = await supabase
              .from('profiles')
              .select('id, full_name, email')
              .in('id', studentIds);

            if (!profilesError) {
              const profileMap = new Map((studentProfiles || []).map(p => [p.id, p]));
              bookings = bookings.map(b => ({
                ...b,
                profiles: profileMap.get(b.user_id) || null
              }));
            } else {
              // Still return bookings, but without profile enrichment
              bookings = bookings.map(b => ({ ...b, profiles: null }));
            }
          } else {
            bookings = bookings.map(b => ({ ...b, profiles: null }));
          }
        }
      }

      if (bookingsError) {
        console.error('Error loading bookings:', bookingsError.message);
        return;
      }

      if (bookings) {
          setTeacherEarnings(bookings.map(booking => {
              const course = myCourses.find(c => c.id === booking.course_id);
              const price = course?.price || 0;
              const refundedAmount = booking.goodwill_status === 'approved'
                ? ((booking.goodwill_refund_amount_cents || 0) / 100)
                : 0;
              const retainedRevenue = booking.refunded_at && !(booking.goodwill_status === 'approved' && booking.goodwill_refund_percent > 0 && booking.goodwill_refund_percent < 100)
                ? 0
                : Math.max(price - refundedAmount, 0);
              return {
                  id: booking.id,
                  courseTitle: course?.title || 'Unknown',
                  studentName: booking.profiles?.full_name || 'Guest Student',
                  price,
                  payout: retainedRevenue * 0.85,
                  isPaidOut: booking.is_paid,
                  date: new Date(booking.created_at).toLocaleDateString('de-CH'),
                  bookingType: booking.booking_type,
                  deliveredAt: booking.delivered_at,
                  paidAt: booking.paid_at,
                  disputedAt: booking.disputed_at,
                  refundedAt: booking.refunded_at,
                  goodwillStatus: booking.goodwill_status,
                  goodwillRequestedAt: booking.goodwill_requested_at,
                  goodwillRequestMessage: booking.goodwill_request_message,
                  goodwillDecidedAt: booking.goodwill_decided_at,
                  goodwillDecisionMessage: booking.goodwill_decision_message,
                  goodwillRefundPercent: booking.goodwill_refund_percent,
                  goodwillRefundAmountCents: booking.goodwill_refund_amount_cents
              };
          }));
      }
  };

  // Published courses: only published (or legacy null-status) courses, visible to all.
  // Owners always see their own drafts in Dashboard/TeacherForm, but not in public views.
  const publishedCourses = courses.filter(c => c && (c.status === 'published' || !c.status));

  // Filter Logic – split into two stages:
  // 1) Pre-category: text search, location, date, price, level, language, etc.
  // 2) Category: type, area, specialty, focus
  // Stage 1 is passed to SearchPageView for computing available category options.

  const URL_TO_DB_TYPE_FILTER = {
    'beruflich': 'professionell',
    'privat_hobby': 'privat',
    'kinder_jugend': 'kinder',
    'professionell': 'professionell',
    'privat': 'privat',
    'kinder': 'kinder'
  };

  // Stage 1: All filters EXCEPT category (type/area/specialty/focus)
  const filteredCoursesPreRadius = courses.filter(course => {
    if (!course) return false;

    // Status filter: Only show published courses OR user's own courses
    const isOwner = user?.id && String(course.user_id) === String(user.id);
    const isPublished = course.status === 'published' || !course.status;
    if (!isPublished && !isOwner) return false;

    let matchesLocation = true;
    if (selectedLocations.length > 0) {
        const courseLocations = [];
        if (course.canton) courseLocations.push(course.canton);
        if (Array.isArray(course.course_events)) {
            course.course_events.forEach(ev => {
                if (ev.canton) courseLocations.push(ev.canton);
                // Online-Events have canton=null and location='Online'
                if (!ev.canton && ev.location) courseLocations.push(ev.location);
            });
        }
        if (course.address) {
            course.address.split(',').forEach(part => {
                const trimmed = part.trim();
                if (trimmed) courseLocations.push(trimmed);
            });
        }
        if (course.additional_locations) {
            try {
                const locs = typeof course.additional_locations === 'string'
                    ? JSON.parse(course.additional_locations)
                    : course.additional_locations;
                if (Array.isArray(locs)) {
                    locs.forEach(loc => {
                        if (loc.canton) courseLocations.push(loc.canton);
                    });
                }
            } catch (e) { /* ignore parse errors */ }
        }
        const courseIsOnline = courseLocations.includes('Online');
        const courseIsAusland = courseLocations.includes('Ausland');
        // Per-filter matching:
        // - "Online" filter → only matches online courses
        // - "Ausland" filter → only matches abroad courses
        // - Canton filter → matches courses in that canton OR any online course (accessible from anywhere)
        matchesLocation = selectedLocations.some(selLoc => {
            if (selLoc === 'Online')  return courseIsOnline;
            if (selLoc === 'Ausland') return courseIsAusland;
            return courseLocations.includes(selLoc) || courseIsOnline;
        });
    }

    // Boolean search with AND/OR operators
    const rawQuery = (searchQuery || "").trim();
    const safeTitle = (course.title || "").toString().toLowerCase();
    const safeInstructor = (course.instructor_name || "").toString().toLowerCase();
    const safeKeywords = Array.isArray(course.keywords)
        ? course.keywords.join(" ").toLowerCase()
        : (course.keywords || "").toString().toLowerCase();
    const safeCanton = (course.canton || "").toString().toLowerCase();
    const safeAddress = (course.address || "").toString().toLowerCase();
    const eventLocations = Array.isArray(course.course_events)
        ? course.course_events.map(ev => `${ev.canton || ""} ${ev.location || ""}`).join(" ").toLowerCase()
        : "";
    const safeSpecialty = (course.category_specialty || "").toString().toLowerCase();
    const safeFocus = (course.category_focus || "").toString().toLowerCase();
    const searchableText = `${safeTitle} ${safeInstructor} ${safeKeywords} ${safeCanton} ${safeAddress} ${eventLocations} ${safeSpecialty} ${safeFocus}`;

    let matchesSearch = true;
    if (rawQuery) {
        const orClauses = rawQuery.split(/\s+OR\s+/i);
        matchesSearch = orClauses.some(orClause => {
            const andTerms = orClause.split(/\s+AND\s+/i)
                .flatMap(part => part.trim().split(/\s+/))
                .filter(term => term.length > 0);
            return andTerms.every(term => searchableText.includes(term.toLowerCase()));
        });
    }

    let matchesDate = true;
    if (filterDateFrom || filterDateTo) {
        const fromTime = filterDateFrom ? new Date(filterDateFrom).getTime() : 0;
        const toTime = filterDateTo ? new Date(filterDateTo).getTime() : Infinity;
        // Range overlap: event [evStart, evEnd] overlaps filter [fromTime, toTime]
        // when evStart ≤ toTime AND evEnd ≥ fromTime
        const rangeMatches = (evStart, evEnd) => {
            if (!evStart) return false;
            const s = new Date(evStart).getTime();
            const e = evEnd ? new Date(evEnd).getTime() : s; // no end_date = single day
            return s <= toTime && e >= fromTime;
        };
        const hasDates = course.start_date ||
            (Array.isArray(course.course_events) && course.course_events.some(ev => ev.start_date));
        if (!hasDates) {
            matchesDate = true; // courses without dates always pass
        } else {
            matchesDate =
                rangeMatches(course.start_date, null) ||
                (Array.isArray(course.course_events) && course.course_events.some(ev =>
                    rangeMatches(ev.start_date, ev.end_date)
                ));
        }
    }

    // "Preis auf Anfrage" (price=null/0) → als 0 behandelt, passiert immer den Max-Filter
    let matchesPrice = true; if (filterPriceMax) matchesPrice = (course.price || 0) <= Number(filterPriceMax);
    let matchesLevel = true; if (filterLevel !== 'All') matchesLevel = course.level === filterLevel;
    let matchesPro = true; if (filterPro) matchesPro = course.is_pro === true;
    let matchesLanguage = true;
    if (selectedLanguages.length > 0) {
        const courseLanguages = course.languages || (course.language ? [course.language] : []);
        matchesLanguage = selectedLanguages.some(filterLang => courseLanguages.includes(filterLang));
    }
    let matchesDirectBooking = true; if (filterDirectBooking) matchesDirectBooking = course.booking_type === 'platform' || course.booking_type === 'platform_flex';
    let matchesDeliveryType = true;
    if (selectedDeliveryTypes.length > 0) {
        const courseDeliveryTypes = getNormalizedDeliveryTypes(course);
        matchesDeliveryType = selectedDeliveryTypes.some(filterType => courseDeliveryTypes.includes(filterType));
    }

    return matchesLocation && matchesSearch && matchesDate && matchesPrice && matchesLevel && matchesPro && matchesLanguage && matchesDirectBooking && matchesDeliveryType;
  });

  // Umkreisfilter: entscheidet NUR darueber, WELCHE Kurse enthalten sind.
  // Array.filter behaelt die Reihenfolge, die Entfernung geht nirgends in eine
  // Sortierung ein — die Priorisierung in SearchPageView arbeitet unveraendert
  // auf der verbleibenden Liste weiter (siehe
  // tests/umkreis-prio-regression.test.js).
  //
  // Der Filter laeuft hier, also auf dem gesamten relevanten Kursbestand und
  // vor jeder Aufteilung der Anzeige. Als eigener Schritt NACH den uebrigen
  // Filtern, damit filteredCoursesPreRadius weiterhin als Bezugsmenge fuer den
  // erklaerenden Hinweis zu Online- und ortlosen Kursen verfuegbar bleibt.
  const filteredCoursesPreCategory = radiusActive
    ? filteredCoursesPreRadius.filter(course => courseWithinRadius(resolveCourseGeo(course), radiusOrigin, radiusKm, { cantons: radiusCantons }))
    : filteredCoursesPreRadius;

  // Stage 2: Apply category filters on top of pre-category results
  const dbSearchType = searchType ? (URL_TO_DB_TYPE_FILTER[searchType] || searchType) : '';
  const searchAreaSlugs = getSearchAreaSlugs(searchArea);

  const filteredCourses = filteredCoursesPreCategory.filter(course => {
    let matchesType = true;
    if (dbSearchType) {
      matchesType = course.category_type === dbSearchType ||
        (Array.isArray(course.all_categories) &&
         course.all_categories.some(cat => cat && cat.category_type === dbSearchType));
    }

    let matchesArea = true;
    if (searchArea) {
      matchesArea = searchAreaSlugs.includes(course.category_area) ||
        (Array.isArray(course.categories) && course.categories.some(area => searchAreaSlugs.includes(area))) ||
        (Array.isArray(course.all_categories) &&
         course.all_categories.some(cat => cat && searchAreaSlugs.includes(cat.category_area)));
    }

    let matchesSpecialty = true;
    if (searchSpecialty) {
      matchesSpecialty = course.category_specialty === searchSpecialty ||
        (Array.isArray(course.all_categories) &&
         course.all_categories.some(cat => cat && (
           cat.category_specialty === searchSpecialty ||
           cat.category_specialty_label === searchSpecialty
         )));
    }

    let matchesFocus = true;
    if (searchFocus) {
      matchesFocus = course.category_focus === searchFocus ||
        (Array.isArray(course.all_categories) &&
         course.all_categories.some(cat => cat && (
           cat.category_focus === searchFocus ||
           cat.category_focus_label === searchFocus
         )));
    }

    let matchesCategory = true;
    if (!searchType && !searchArea && Array.isArray(selectedCatPath) && selectedCatPath.length > 0) {
        const courseCatStr = (course.category || "").toString().toLowerCase();
        matchesCategory = selectedCatPath.every(part => part && courseCatStr.includes(part.toString().toLowerCase()));
    }

    // Kursart-Filter fassen mehrere DB-Werte zu einer Gruppe zusammen (ODER).
    // Alte Einzelwerte in URLs (z. B. ?kursart=ferienkurs) landen in ihrer Gruppe.
    let matchesSaule = true;
    if (selectedSaule) {
        matchesSaule = saeulenMatchFilter(course.beruf_saeulen, selectedSaule);
    }

    let matchesKursart = true;
    if (selectedKursart) {
        const normType = normalizeCategoryType(course.category_type);
        const hasPrivatType = normType === 'privat' ||
            (Array.isArray(course.all_categories) && course.all_categories.some(cat => cat && cat.category_type === 'privat'));
        const hasKinderType = normType === 'kinder' ||
            (Array.isArray(course.all_categories) && course.all_categories.some(cat => cat && cat.category_type === 'kinder'));
        if (hasPrivatType) {
            matchesKursart = kursartMatchesFilter(course.privat_kursart, selectedKursart, 'privat');
        } else if (hasKinderType) {
            matchesKursart = kursartMatchesFilter(course.kinder_kursart, selectedKursart, 'kinder');
        }
    }

    return matchesType && matchesArea && matchesSpecialty && matchesFocus && matchesCategory && matchesSaule && matchesKursart;
  });
  
// --- EFFECT HOOKS ---

  // Direkteinstieg auf eine Kursdetailseite: den einen Kurs sofort nachladen,
  // statt auf den vollständigen Katalog zu warten. Der Katalog läuft parallel
  // weiter und ersetzt den Datensatz anschliessend durch die Listenversion.
  useEffect(() => {
    const courseId = getCourseIdFromPath(window.location.pathname);
    if (!courseId) return undefined;

    let cancelled = false;

    fetchSingleCourse(courseId)
      .then(course => {
        if (cancelled || !course) return;
        // Nicht anwenden, wenn der Nutzer inzwischen woanders ist.
        if (getCourseIdFromPath(window.location.pathname) !== courseId) return;
        setSelectedCourse(prev => (prev && String(prev.id) === String(course.id) ? prev : course));
        setView('detail');

        // --- SEO TRAFFIC COP ---
        // Dieselbe Canonical-Korrektur wie in der Katalog-Logik, nur sofort.
        // Die Seite ist ab hier sichtbar, deshalb darf die URL nicht erst
        // Sekunden später unter dem Nutzer wegspringen.
        const canonicalPath = buildCoursePath(course);
        if (canonicalPath && window.location.pathname !== canonicalPath) {
          window.history.replaceState({ view: 'detail', courseId: course.id }, '', withTrackingParams(canonicalPath));
        }
      })
      .catch(() => {
        // Kein Fehlerfall: der vollständige Katalog liefert den Kurs gleich nach.
      });

    return () => { cancelled = true; };
    // Läuft bewusst nur beim ersten Rendern — spätere Wechsel deckt syncFromUrl ab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

    useEffect(() => {
    window.history.scrollRestoration = 'manual';
    fetchArticles();

    // Hält view + selectedCourse immer synchron zur URL (auch bei pushState/replaceState)
    const syncFromUrl = () => {
      // Skip if triggered by our own URL-sync useEffect (not user navigation)
      if (isUrlSyncingRef.current) return;

      // Normalize /app/app/* → /app/* for in-app navigation (mirrors module-level normalisation)
      if (window.location.pathname.startsWith('/app/app/')) {
        const normalized = '/app/' + window.location.pathname.slice('/app/app/'.length);
        isUrlSyncingRef.current = true;
        window.history.replaceState({}, '', normalized + window.location.search);
        isUrlSyncingRef.current = false;
      }

      setRoutePath(`${window.location.pathname}${window.location.search}`);

      // Redirect /anbieter directory (not individual profiles) to /search?tab=anbieter
      if (window.location.pathname === '/anbieter') {
        const params = new URLSearchParams(window.location.search);
        params.set('tab', 'anbieter');
        isUrlSyncingRef.current = true;
        window.history.replaceState({ view: 'search' }, '', '/search?' + params.toString());
        isUrlSyncingRef.current = false;
        setSearchTab('anbieter');
        setView('search');
        return;
      }

      const nextView = getInitialView();
      const path = window.location.pathname;

      // 1) Detail-URL -> ID extrahieren
      let urlId = null;

      if (path.startsWith('/courses/')) {
        const parts = path.split('/').filter(Boolean);
        if (parts.length >= 4) {
          const lastPart = parts[3];
          urlId = (lastPart || '').split('-')[0];
        }
      } else if (path.startsWith('/course/')) {
        urlId = path.split('/')[2];
      }

      // 2) Wenn Detail: passenden Kurs aus bereits geladenen courses suchen
      if (urlId) {
        const found = (coursesRef.current || []).find(c => c && c.id == urlId);
        if (found) {
          setSelectedCourse(found);
          setView('detail');
          return;
        }

        // Kurs nicht gefunden - aber nur redirect wenn Kurse bereits geladen wurden
        // (sonst Race Condition bei Ctrl+Click / neuem Tab)
        if (!coursesLoadedRef.current) {
          setView('detail'); // Temporär detail setzen, wird nach Laden korrigiert
          return;
        }

        // Kurs nicht gefunden -> 301 Redirect zur parent category-location page
        if (path.startsWith('/courses/')) {
          const parts = path.split('/').filter(Boolean);
          if (parts.length >= 4) {
            // Redirect to /courses/topic/location/
            const redirectPath = `/${parts[0]}/${parts[1]}/${parts[2]}/`;
            window.history.replaceState({ view: 'category-location' }, '', withTrackingParams(redirectPath));
            setSelectedCourse(null);
            setView('category-location');
            return;
          }
        }

        // Fallback: Kurs nicht gefunden und keine category -> zur Suche
        setSelectedCourse(null);
        setView('search');
        window.history.replaceState({ view: 'search' }, '', withTrackingParams('/search'));
        return;
      }

      // Teacher-Profil: Lehrerdaten aus DB laden (basic teacher, kein öffentliches Profil)
      if (nextView === 'teacher-profile' && path.startsWith('/profil/')) {
        const profilePart = path.split('/')[2];
        if (profilePart) {
          const isFullUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profilePart);
          if (isFullUuid) {
            // Legacy: vollständige UUID in URL
            supabase.from('public_teacher_profiles').select('*').eq('id', profilePart).single()
              .then(({ data }) => { if (data) setSelectedTeacher(data); });
          } else {
            // Slug oder Name-Slug: zuerst slug, dann full_name (case-insensitiv)
            const nameSearch = profilePart.replace(/-/g, ' ');
            supabase.from('public_teacher_profiles').select('*')
              .or(`slug.eq.${profilePart},full_name.ilike.${nameSearch}`)
              .limit(1)
              .then(({ data }) => { if (data?.[0]) setSelectedTeacher(data[0]); });
          }
        }
        setView('teacher-profile');
        return;
      }

      // Blog-Detail: Artikel aus URL-Slug auflösen
      if (nextView === 'blog-detail' && path.startsWith('/blog/')) {
        const slug = path.split('/')[2];
        const found = (articlesRef.current || []).find(a => a.slug === slug);
        if (found) {
          setSelectedArticle(found);
          setView('blog-detail');
          return;
        }
      }

      // 3) Nicht-Detail: Kurs zurücksetzen und View normal setzen
      if (nextView !== 'detail') setSelectedCourse(null);
      // When navigating directly to /create-course, ensure editingCourse is null for a fresh form
      if (nextView === 'create') setEditingCourse(null);
      setView(nextView);

      // 4) Parse URL query parameters for search filters
      const query = new URLSearchParams(window.location.search);
      const typeParam = query.get('type');
      const autoTypeParam = query.get('autoType');
      const areaParam = query.get('area');
      const specParam = query.get('spec');
      const focusParam = query.get('focus');
      const qParam = query.get('q');
      const locParam = query.get('loc');
      const levelParam = query.get('level');
      const langParam = query.get('lang');
      const deliveryParam = query.get('delivery');
      const fromParam = query.get('from');
      const toParam = query.get('to');
      const priceParam = query.get('price');
      const proParam = query.get('pro');
      const bookingParam = query.get('booking');
      const sauleParam = query.get('saule');
      const kursartParam = query.get('kursart');
      const tabParam = query.get('tab');
      const nearParam = query.get('near');
      const radiusParam = Number(query.get('radius'));
      const mapParam = query.get('map');

      // Reset filters first when navigating to search, then apply URL params
      if (nextView === 'search') {
        const hasAnyParam = typeParam || areaParam || specParam || focusParam || qParam || locParam || levelParam
          || langParam || deliveryParam || fromParam || toParam || priceParam || proParam || bookingParam || sauleParam || tabParam
          || nearParam || mapParam;
        // Only reset if no params are provided (clean /search navigation)
        if (!hasAnyParam) {
          setSearchType("");
          setSearchAutoType(false);
          setSearchArea("");
          setSearchSpecialty("");
          setSearchFocus("");
          setSearchQuery("");
          setSelectedLocations([]);
          setFilterLevel("All");
          setSelectedLanguages([]);
          setSelectedDeliveryTypes([]);
          setFilterDateFrom("");
          setFilterDateTo("");
          setFilterPriceMax("");
          setFilterPro(false);
          setFilterDirectBooking(false);
          setSelectedSaule("");
          setSearchTab('kurse');
          setRadiusOrigin(null);
          setPendingRadiusPlaceId('');
          setRadiusKm(0);
          setSearchMapView(false);
        } else {
          // Apply URL params — restore present ones, reset missing ones
          if (typeParam) setSearchType(typeParam); else setSearchType("");
          setSearchAutoType(autoTypeParam === '1');
          if (areaParam) setSearchArea(areaParam); else setSearchArea("");
          if (specParam) setSearchSpecialty(specParam); else setSearchSpecialty("");
          if (focusParam) setSearchFocus(focusParam); else setSearchFocus("");
          if (qParam) setSearchQuery(qParam); else setSearchQuery("");
          if (locParam) setSelectedLocations(locParam.split(',')); else setSelectedLocations([]);
          if (levelParam) setFilterLevel(levelParam); else setFilterLevel("All");
          if (langParam) setSelectedLanguages(langParam.split(',')); else setSelectedLanguages([]);
          setSelectedDeliveryTypes(parseDeliveryParam(deliveryParam));
          if (fromParam) setFilterDateFrom(fromParam); else setFilterDateFrom("");
          if (toParam) setFilterDateTo(toParam); else setFilterDateTo("");
          if (priceParam) setFilterPriceMax(priceParam); else setFilterPriceMax("");
          setFilterPro(proParam === '1');
          setFilterDirectBooking(bookingParam === '1');
          if (sauleParam) setSelectedSaule(sauleParam); else setSelectedSaule("");
          if (kursartParam) setSelectedKursart(kursartParam); else setSelectedKursart("");
          setSearchTab(tabParam === 'anbieter' ? 'anbieter' : 'kurse');
          // Umkreis: Ein `near=` in der Adresszeile wird ueber die Ortstabelle
          // wieder aufgeloest (siehe Effekt zu pendingRadiusPlaceId). Fehlt es,
          // ist der Umkreis aus — auch ein per Standortfreigabe gesetzter
          // Ausgangsort, denn der steht bewusst nie in der URL.
          if (nearParam) {
            setRadiusOrigin((prev) => (prev && prev.id === nearParam ? prev : null));
            setPendingRadiusPlaceId((prev) => (prev === nearParam ? prev : nearParam));
            setRadiusKm(RADIUS_OPTIONS.includes(radiusParam) ? radiusParam : 0);
          } else if (radiusOriginRef.current?.source !== 'device') {
            // Ein per Standortfreigabe gesetzter Ausgangsort steht nicht in der
            // Adresszeile und darf deshalb auch nicht daran scheitern, dass er
            // dort fehlt. Nur ein manuell gewaehlter Ort wird hier geloescht.
            setRadiusOrigin(null);
            setPendingRadiusPlaceId('');
            setRadiusKm(0);
          }
          setSearchMapView(mapParam === '1');
        }

        // /courses/kunst & Co. haben keine Query — der Bereich kommt aus der Adresse.
        const topicHub = getTopicHubPageByPath(window.location.pathname);
        if (topicHub && !hasAnyParam) {
          setSearchType(topicHub.searchType);
          setSearchArea(topicHub.searchArea);
        }
      }
    };

    // --- History patch: auch pushState/replaceState sollen Routing triggern ---
    const originalPushState = window.history.pushState;
    const originalReplaceState = window.history.replaceState;

    window.history.pushState = function (...args) {
      // Save current scroll position in the outgoing history entry
      const currentState = window.history.state || {};
      originalReplaceState.call(window.history, { ...currentState, scrollY: window.scrollY }, '', window.location.href);
      const ret = originalPushState.apply(this, args);
      window.dispatchEvent(new Event('locationchange'));
      return ret;
    };

    window.history.replaceState = function (...args) {
      const ret = originalReplaceState.apply(this, args);
      // Markiert als reine Adress-Korrektur (kanonische URL, Filterstand):
      // Routing läuft wie bisher, GA4 zählt aber keinen neuen Seitenaufruf.
      const event = new Event('locationchange');
      event.kursnaviHistoryKind = 'replace';
      window.dispatchEvent(event);
      return ret;
    };

    const handlePopState = () => {
      const savedY = window.history.state?.scrollY;
      scrollRestoreRef.current = savedY != null ? savedY : null;
      window.dispatchEvent(new Event('locationchange'));
    };

    // GA4-Pageview bei jedem echten Routenwechsel (pushState, Zurück/Vor,
    // Start der App). setTimeout, damit document.title aktuell ist. Mehrere
    // Signale im selben Durchlauf (z. B. pushState plus ein zusätzliches
    // manuelles locationchange aus Menü-Links) ergeben genau einen page_view.
    // replaceState zählt nie als neuer Seitenaufruf — es aktualisiert nur einen
    // noch auf die Einwilligung wartenden Seitenaufruf auf die neue Adresse.
    let scheduledRouteKind = null;
    const trackRoute = (event) => {
      const kind = event?.kursnaviHistoryKind === 'replace' ? 'replace' : 'navigate';
      if (scheduledRouteKind) {
        if (kind === 'navigate') scheduledRouteKind = 'navigate';
        return;
      }
      scheduledRouteKind = kind;
      setTimeout(() => {
        const routeKind = scheduledRouteKind;
        scheduledRouteKind = null;
        trackContentsquareRouteChange();
        const routePathForAnalytics = window.location.pathname + window.location.search;
        if (routeKind === 'navigate') trackPageView(routePathForAnalytics, document.title);
        else updatePendingPageView(routePathForAnalytics, document.title);
      }, 0);
    };

    // Erst-Besuch: Der Seitenaufruf wartet, bis Cookiebot die Einwilligung
    // meldet, und wird dann genau einmal gesendet (inkl. utm_*/gclid).
    const flushPageViewAfterConsent = () => { flushPendingPageView(); };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('locationchange', syncFromUrl);
    window.addEventListener('locationchange', trackRoute);
    window.addEventListener('CookiebotOnConsentReady', flushPageViewAfterConsent);
    window.addEventListener('CookiebotOnAccept', flushPageViewAfterConsent);

    // Initial einmal synchronisieren
    syncFromUrl();
    trackRoute();

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('locationchange', syncFromUrl);
      window.removeEventListener('locationchange', trackRoute);
      window.removeEventListener('CookiebotOnConsentReady', flushPageViewAfterConsent);
      window.removeEventListener('CookiebotOnAccept', flushPageViewAfterConsent);
      window.history.pushState = originalPushState;
      window.history.replaceState = originalReplaceState;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep URL in sync with current filter state (replaceState, no new history entry)
  // This ensures that browser back navigation restores the correct filters.
  useEffect(() => {
    if (view !== 'search') return;

    const params = new URLSearchParams();
    if (searchType) params.set('type', searchType);
    if (searchArea) params.set('area', searchArea);
    if (searchSpecialty) params.set('spec', searchSpecialty);
    if (searchFocus) params.set('focus', searchFocus);
    if (searchQuery) params.set('q', searchQuery);
    if (selectedLocations.length) params.set('loc', selectedLocations.join(','));
    if (filterLevel && filterLevel !== 'All') params.set('level', filterLevel);
    if (selectedLanguages.length) params.set('lang', selectedLanguages.join(','));
    if (selectedDeliveryTypes.length) params.set('delivery', selectedDeliveryTypes.join(','));
    if (filterDateFrom) params.set('from', filterDateFrom);
    if (filterDateTo) params.set('to', filterDateTo);
    if (filterPriceMax) params.set('price', filterPriceMax);
    if (filterPro) params.set('pro', '1');
    if (filterDirectBooking) params.set('booking', '1');
    if (selectedSaule) params.set('saule', selectedSaule);
    if (selectedKursart) params.set('kursart', selectedKursart);
    if (searchTab === 'anbieter') params.set('tab', 'anbieter');
    // Umkreis: NUR die Kennung eines manuell gewaehlten Ortes landet in der
    // Adresszeile. Ein Geraetestandort hat `source === 'device'` und keine
    // Kennung — seine Koordinaten werden hier bewusst nicht geschrieben.
    const nearId = radiusOrigin?.source === 'place' ? radiusOrigin.id : (pendingRadiusPlaceId || '');
    if (nearId) {
      params.set('near', nearId);
      if (radiusKm) params.set('radius', String(radiusKm));
    }
    if (searchMapView) params.set('map', '1');

    // Themen-Übersichtsseite (/courses/kunst …): Adresse bleiben lassen, solange
    // genau ihr Bereich und sonst kein Filter gewählt ist.
    const currentTopicHub = getTopicHubPageByPath(window.location.pathname);
    const otherSearchParams = new URLSearchParams(params);
    otherSearchParams.delete('type');
    otherSearchParams.delete('area');
    const keepTopicHubPath = Boolean(currentTopicHub)
      && otherSearchParams.toString() === ''
      && currentTopicHub.searchType === searchType
      && currentTopicHub.searchArea === searchArea;

    // Kampagnen-Parameter (utm_*, gclid …) bleiben beim Filter-Abgleich stehen.
    const newUrl = withTrackingParams(keepTopicHubPath
      ? currentTopicHub.path
      : '/search' + (params.toString() ? '?' + params.toString() : ''));
    const currentUrl = window.location.pathname + window.location.search;
    if (currentUrl !== newUrl) {
      isUrlSyncingRef.current = true;
      window.history.replaceState({ ...(window.history.state || {}), view: 'search' }, '', newUrl);
      isUrlSyncingRef.current = false;
    }
  }, [view, searchType, searchArea, searchSpecialty, searchFocus, searchQuery,
      selectedLocations, filterLevel, selectedLanguages, selectedDeliveryTypes,
      filterDateFrom, filterDateTo, filterPriceMax, filterPro, filterDirectBooking, selectedSaule, selectedKursart, searchTab,
      radiusOrigin, pendingRadiusPlaceId, radiusKm, searchMapView]);

  useEffect(() => {
    let cancelled = false;
    let courseRefreshTimer = null;

    const scheduleCoursesRefresh = () => {
      if (courseRefreshTimer) clearTimeout(courseRefreshTimer);
      courseRefreshTimer = setTimeout(() => {
        if (!cancelled) fetchCourses();
      }, 0);
    };

    const applySession = async (session) => {
      if (cancelled) return;

      setSession(session);

      if (session?.user) {
        const role = session.user.user_metadata?.role || 'student';
        const name = session.user.user_metadata?.full_name || session.user.email.split('@')[0];

        // Basis-User setzen
        setUser({
          id: session.user.id,
          email: session.user.email,
          role: role,
          name: name
        });

        // Daten laden
        fetchBookings(session.user.id);
        fetchSavedCourses(session.user.id);
        syncPendingSavedCourse(session.user.id);
        if (role === 'teacher') fetchTeacherEarnings(session.user.id);

        // Profil-Extras laden (oder erstellen falls fehlend)
        let { data } = await supabase
          .from('profiles')
          .select('preferred_language, is_professional, package_tier, role, full_name, credit_balance_cents, email, stripe_connect_onboarding_complete')
          .eq('id', session.user.id)
          .single();

        if (cancelled) return;

        // Sync email from auth to profiles if they differ
        if (data && data.email !== session.user.email) {
          supabase.from('profiles')
            .update({ email: session.user.email })
            .eq('id', session.user.id)
            .then(({ error }) => {
              if (error) console.warn('Email sync to profiles failed:', error.message);
            });
        }

        // Safety net: Profil erstellen falls es nicht existiert
        if (!data) {
          const meta = session.user.user_metadata || {};
          const { data: created } = await supabase
            .from('profiles')
            .upsert({
              id: session.user.id,
              full_name: meta.full_name || session.user.email.split('@')[0],
              email: session.user.email,
              role: meta.role || 'student',
              package_tier: meta.package_tier || 'basic',
              preferred_language: 'de'
            }, { onConflict: 'id' })
            .select('preferred_language, is_professional, package_tier, role, full_name, credit_balance_cents, stripe_connect_onboarding_complete')
            .single();
          if (!cancelled) data = created;
        }

        if (data) {
          if (data.preferred_language) setLang(data.preferred_language);

          // Paket normalisieren
          const parseTier = (s) => {
            const v = (s || '').toString().toLowerCase().trim();
            if (!v) return 'basic';
            if (v.includes('enterprise')) return 'enterprise';
            if (v.includes('premium')) return 'premium';
            if (v === 'pro' || v.startsWith('pro')) return 'pro';
            return 'basic';
          };

          setUser((prev) =>
            prev
              ? {
                  ...prev,
                  role: data.role || prev.role,
                  is_professional: data.is_professional,
                  plan_tier: parseTier(data.package_tier),
                  name: data.full_name || prev.name,
                  credit_balance_cents: data.credit_balance_cents || 0,
                  stripe_connect_onboarding_complete: data.stripe_connect_onboarding_complete || false
                }
              : prev
          );
        }

        // Refresh outside the auth callback so the authenticated session is
        // available without re-entering Supabase's auth lock.
        scheduleCoursesRefresh();
      } else {
        // Logout / kein User
        setUser(null);
        setMyBookings([]);
        setSavedCourses([]);
        setSavedCourseIds([]);
        setTeacherEarnings([]);

        if (['/dashboard', '/create-course'].includes(window.location.pathname)) {
          // Kommt der Anbieter über den Link «Deine Anfragen» (Mail/Bestätigungsseite)
          // ohne Login: direkt zum Login statt zur Startseite. Danach öffnet das
          // Dashboard den gemerkten Bereich.
          if (hasPendingLeadDashboardTab()) {
            window.history.replaceState({ view: 'login' }, '', '/login');
            setView('login');
          } else {
            setView('home');
          }
        }
        setLang('de');

        // Revert to the public course set after logout.
        scheduleCoursesRefresh();
      }
    };

    // Initiale Session
    supabase.auth.getSession().then(({ data: { session } }) => {
      applySession(session);
    });

    // Änderungen an Auth-Status
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Handle password recovery flow
      if (event === 'PASSWORD_RECOVERY') {
        setIsRecoveryMode(true);
        window.history.replaceState({}, '', '/set-password');
        setView('set-password');
        applySession(session);
        return;
      }
      // Sync email to profiles table after email change confirmation
      if (event === 'USER_UPDATED' && session?.user) {
        supabase.from('profiles')
          .update({ email: session.user.email })
          .eq('id', session.user.id)
          .then(({ error }) => {
            if (error) console.warn('Email sync to profiles failed:', error.message);
          });
      }
      applySession(session);
    });

    return () => {
      cancelled = true;
      if (courseRefreshTimer) clearTimeout(courseRefreshTimer);
      subscription.unsubscribe();
    };
  }, []);

  // Load data for impersonated user via Admin API (bypasses RLS)
  useEffect(() => {
    if (!impersonatedUser) return;
    loadImpersonatedData(impersonatedUser.id);
  }, [impersonatedUser?.id, loadImpersonatedData]);

  // Restore own data when stopping impersonation
  useEffect(() => {
    if (!impersonatedUser && user) {
      impersonatedCourseIdsRef.current = new Set();
      impersonatedCoursesRef.current = [];
      fetchCourses();
      fetchBookings(user.id);
      fetchSavedCourses(user.id);
      if (user.role === 'teacher') fetchTeacherEarnings(user.id);
    }
  }, [!impersonatedUser]);

  useEffect(() => {
    // Ort-/Sprache-/Kursformat-Panels werden per Portal direkt in document.body gerendert
    // (damit sie keinem Vorfahren-Stacking-Context mehr zum Opfer fallen). Ein Klick darin
    // ist deshalb kein DOM-Nachfahre des gerefften Trigger-Wrappers mehr — über das
    // data-menu-portal-Attribut zählt er trotzdem als "innerhalb".
    function isInsideMenuPortal(event, name) {
      return !!(event.target.closest && event.target.closest(`[data-menu-portal="${name}"]`));
    }
    function handleClickOutside(event) {
      if (catMenuRef.current && !catMenuRef.current.contains(event.target)) setCatMenuOpen(false);
      if (locMenuRef.current && !locMenuRef.current.contains(event.target) && !isInsideMenuPortal(event, 'ort')) setLocMenuOpen(false);
      if (langMenuRef.current && !langMenuRef.current.contains(event.target) && !isInsideMenuPortal(event, 'sprache')) setLangMenuOpen(false);
      if (deliveryMenuRef.current && !deliveryMenuRef.current.contains(event.target) && !isInsideMenuPortal(event, 'kursformat')) setDeliveryMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

useEffect(() => {
  const query = new URLSearchParams(window.location.search);

  // SEO Deep Linking: Allow complex filters /search?q=Yoga&loc=Zurich&type=kinder...
  const qParam = query.get('q');
  const locParam = query.get('loc');
  const typeParam = query.get('type');
  const areaParam = query.get('area');
  const specParam = query.get('spec');
  const focusParam = query.get('focus');
  const levelParam = query.get('level');
  const langParam = query.get('lang');
  const deliveryParam = query.get('delivery');
  const fromParam = query.get('from');
  const toParam = query.get('to');
  const priceParam = query.get('price');
  const proParam = query.get('pro');
  const bookingParam = query.get('booking');

  if (qParam || locParam || typeParam || areaParam || specParam || focusParam || levelParam
      || langParam || deliveryParam || fromParam || toParam || priceParam || proParam || bookingParam) {
    if (qParam) setSearchQuery(qParam);
    if (locParam) setSelectedLocations(locParam.split(','));
    if (typeParam) setSearchType(typeParam);
    if (areaParam) setSearchArea(areaParam);
    if (specParam) setSearchSpecialty(specParam);
    if (focusParam) setSearchFocus(focusParam);
    if (levelParam) setFilterLevel(levelParam);
    if (langParam) setSelectedLanguages(langParam.split(','));
    if (deliveryParam) setSelectedDeliveryTypes(parseDeliveryParam(deliveryParam));
    if (fromParam) setFilterDateFrom(fromParam);
    if (toParam) setFilterDateTo(toParam);
    if (priceParam) setFilterPriceMax(priceParam);
    if (proParam === '1') setFilterPro(true);
    if (bookingParam === '1') setFilterDirectBooking(true);

    // Only switch view if not already on a specific detail/landing page
    setView(prev => (prev !== 'detail' ? 'search' : prev));
  }

  const sessionId = query.get('session_id');
  const isPackageUpgradeReturn = query.get('package_upgrade') === 'success';
  if (sessionId && user && !isPackageUpgradeReturn) {
    let stopped = false;
    const finalizeStripeReturn = async () => {
      const successShownAt = Date.now();
      const pendingCourseId = readStored('pendingCourseId');
      let confirmationPayload = null;
      setView('success');

      for (let attempt = 0; attempt < 6; attempt += 1) {
        const { data: { session } } = await supabase.auth.getSession();

        if (session?.access_token) {
          try {
            const confirmationResponse = await fetch('/api/confirm-checkout-session', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`
              },
              body: JSON.stringify({ sessionId })
            });
            if (confirmationResponse.ok) {
              confirmationPayload = await confirmationResponse.json().catch(() => null);
            }
          } catch (error) {
            console.warn('Checkout confirmation fallback failed:', error);
          }
        }

        const { data } = await supabase
          .from('bookings')
          .select('id, course_id, booking_type')
          .eq('user_id', user.id)
          .eq('stripe_checkout_session_id', sessionId)
          .maybeSingle();

        if (stopped) return;

        if (data) {
          const trackedCourseId = Number(data.course_id || confirmationPayload?.booking?.course_id || pendingCourseId);
          const trackedCourse = (courses || []).find((item) => Number(item.id) === trackedCourseId) || {
            id: trackedCourseId,
            title: 'Kursbuchung',
            booking_type: data.booking_type || confirmationPayload?.booking?.booking_type || 'platform',
            category_area: '',
          };
          trackPurchase(
            trackedCourse,
            data.id,
            Number(confirmationPayload?.amount_cents || trackedCourse.base_price || 0),
            confirmationPayload?.event_id || sessionId,
          );
          removeStored('pendingCourseId');
          removeStored('pendingEventId');
          removeStored('pendingPurchaseSessionId');
          removeStored('pendingPurchaseEventId');
          removeStored('pendingPurchaseFirstSeenAt');
          await fetchBookings(user.id);

          const remainingMs = Math.max(0, 3000 - (Date.now() - successShownAt));
          if (remainingMs > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, remainingMs));
          }

          window.history.replaceState({}, document.title, '/dashboard');
          setView('dashboard');
          return;
        }

        if (attempt < 5) {
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
      }

      // Die Buchung wurde in der Zeit nicht gefunden (z.B. Webhook noch nicht
      // angekommen). Nicht aufgeben: beim naechsten Laden mit angemeldetem
      // Nutzer wird unten einmalig nachgeprueft, damit eine tatsaechlich
      // bezahlte Buchung nicht dauerhaft ungetrackt bleibt.
      writeStored('pendingPurchaseSessionId', sessionId);
      writeStored('pendingPurchaseEventId', confirmationPayload?.event_id || sessionId);
      writeStored('pendingPurchaseFirstSeenAt', String(Date.now()));
      await fetchBookings(user.id);
    };

    finalizeStripeReturn();
    return () => {
      stopped = true;
    };

    /*
    if (pendingCourseId) {
      const saveBooking = async () => {
        const pendingEventId = readStored('pendingEventId');

        // ✅ WICHTIG: localStorage liefert Strings -> wir casten sicher auf Number
        const courseId = Number(pendingCourseId);
        const eventId = pendingEventId ? Number(pendingEventId) : null;

        // Wenn courseId nicht sauber ist, aufräumen damit es nicht “hängen bleibt”
        if (!Number.isFinite(courseId) || courseId <= 0) {
          removeStored('pendingCourseId');
          removeStored('pendingEventId');
          showNotification("Fehler: Ungültige Kurs-ID (pendingCourseId).");
          return;
        }

        const payload = {
          user_id: user.id,
          course_id: courseId,
          is_paid: false,
          status: 'confirmed'
        };

        if (eventId) payload.event_id = eventId;

        const { error } = await supabase.from('bookings').insert([payload]);

        if (!error) {
          removeStored('pendingCourseId');
          removeStored('pendingEventId');

          showNotification("Course booked successfully!");
          fetchBookings(user.id);

          window.history.replaceState({}, document.title, "/dashboard");
          setView('dashboard');
        }
      };

      saveBooking();
    } else {
      setView('dashboard');
    }
    */
  }

  // Nachtrag fuer eine Stripe-Buchung, deren Bestaetigung beim letzten Besuch
  // nicht rechtzeitig gefunden wurde (siehe pendingPurchaseSessionId oben).
  // Laeuft nur, wenn aktuell kein eigener Stripe-Rueckkehr-Flow aktiv ist.
  if (!sessionId && user) {
    const pendingSessionId = readStored('pendingPurchaseSessionId');
    if (pendingSessionId) {
      const firstSeenAt = Number(readStored('pendingPurchaseFirstSeenAt') || 0);
      const isStale = !firstSeenAt || Date.now() - firstSeenAt > 7 * 24 * 60 * 60 * 1000;
      if (isStale) {
        removeStored('pendingPurchaseSessionId');
        removeStored('pendingPurchaseEventId');
        removeStored('pendingPurchaseFirstSeenAt');
      } else {
        const verifyPendingPurchase = async () => {
          let confirmationPayload = null;
          const { data: { session } } = await supabase.auth.getSession();

          if (session?.access_token) {
            try {
              const confirmationResponse = await fetch('/api/confirm-checkout-session', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${session.access_token}`
                },
                body: JSON.stringify({ sessionId: pendingSessionId })
              });
              if (confirmationResponse.ok) {
                confirmationPayload = await confirmationResponse.json().catch(() => null);
              }
            } catch (error) {
              console.warn('Pending purchase confirmation fallback failed:', error);
            }
          }

          const { data } = await supabase
            .from('bookings')
            .select('id, course_id, booking_type')
            .eq('user_id', user.id)
            .eq('stripe_checkout_session_id', pendingSessionId)
            .maybeSingle();

          if (!data) return;

          const trackedCourseId = Number(data.course_id || confirmationPayload?.booking?.course_id);
          const trackedCourse = (courses || []).find((item) => Number(item.id) === trackedCourseId) || {
            id: trackedCourseId,
            title: 'Kursbuchung',
            booking_type: data.booking_type || confirmationPayload?.booking?.booking_type || 'platform',
            category_area: '',
          };
          trackPurchase(
            trackedCourse,
            data.id,
            Number(confirmationPayload?.amount_cents || trackedCourse.base_price || 0),
            confirmationPayload?.event_id || readStored('pendingPurchaseEventId') || pendingSessionId,
          );
          removeStored('pendingPurchaseSessionId');
          removeStored('pendingPurchaseEventId');
          removeStored('pendingPurchaseFirstSeenAt');
          await fetchBookings(user.id);
        };

        verifyPendingPurchase();
      }
    }
  }
}, [user]);


  // --- RENDER ---
    return (
    <ErrorBoundary>
      <div className="min-h-screen bg-beige font-sans text-dark selection:bg-orange-100 selection:text-primary flex flex-col font-sans">
      {notification && (<div className={`fixed top-24 left-1/2 transform -translate-x-1/2 text-white px-6 py-3 rounded-full shadow-2xl z-50 flex items-center animate-bounce font-heading ${notificationType === 'error' ? 'bg-red-700' : 'bg-dark'}`}>{notificationType === 'error' ? <XCircle className="w-5 h-5 mr-2 text-red-200" /> : <CheckCircle className="w-5 h-5 mr-2 text-primary" />}{notification}</div>)}

      <Navbar t={t} user={user} lang={lang} setLang={changeLanguage} setView={setView} handleLogout={handleLogout} setShowResults={() => setView('search')} setSelectedCatPath={setSelectedCatPath} />

      {/* Admin Impersonation Banner - fixed above navbar */}
      {impersonatedUser && (
        <div className="fixed top-0 left-0 right-0 bg-purple-600 text-white px-4 py-3 z-[60] flex items-center justify-center gap-4 text-sm font-bold shadow-lg">
          <span>Du siehst das Dashboard von: {impersonatedUser.name}{impersonatedUser.email ? ` (${impersonatedUser.email})` : ''} — Rolle: {impersonatedUser.role}</span>
          <button
            onClick={() => { setImpersonatedUser(null); setView('admin'); }}
            className="bg-white text-purple-600 px-4 py-1 rounded-full text-xs font-bold hover:bg-purple-50 transition"
          >
            Beenden
          </button>
        </div>
      )}

      <main id="main-content" className="flex-grow min-h-screen">
      <Suspense fallback={
        <div className="flex flex-col items-center justify-center min-h-[60vh]">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary mb-4"></div>
        </div>
      }>

      {/* GLOBAL LOADING STATE - Prevents White Screen on course-dependent views.
          Show spinner only for 'detail' view. For 'home' we render the Home component immediately and let it
          display a local skeleton so the layout (nav/footer) remains visible without a blank main area. */}
      {loading && view === 'detail' && !selectedCourse && (
          <div className="flex items-center justify-center min-h-[60vh]">
              <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
          </div>
      )}

      {view === 'home' && (
                    <Home lang={lang} t={t} courses={publishedCourses} setView={setView} setSearchType={setSearchType} setSearchArea={setSearchArea} setSearchSpecialty={setSearchSpecialty} setSearchFocus={setSearchFocus} setSelectedCatPath={setSelectedCatPath} searchQuery={searchQuery} setSearchQuery={setSearchQuery} catMenuOpen={catMenuOpen} setCatMenuOpen={setCatMenuOpen} catMenuRef={catMenuRef} selectedLocations={selectedLocations} setSelectedLocations={setSelectedLocations} locMenuOpen={locMenuOpen} setLocMenuOpen={setLocMenuOpen} locMenuRef={locMenuRef} getCatLabel={getCatLabel} filterPro={filterPro} setFilterPro={setFilterPro} filterDirectBooking={filterDirectBooking} setFilterDirectBooking={setFilterDirectBooking} selectedDeliveryTypes={selectedDeliveryTypes} setSelectedDeliveryTypes={setSelectedDeliveryTypes} deliveryMenuOpen={deliveryMenuOpen} setDeliveryMenuOpen={setDeliveryMenuOpen} deliveryMenuRef={deliveryMenuRef} selectedLanguages={selectedLanguages} setSelectedLanguages={setSelectedLanguages} langMenuOpen={langMenuOpen} setLangMenuOpen={setLangMenuOpen} langMenuRef={langMenuRef} filterDateFrom={filterDateFrom} setFilterDateFrom={setFilterDateFrom} filterDateTo={filterDateTo} setFilterDateTo={setFilterDateTo} filterPriceMax={filterPriceMax} setFilterPriceMax={setFilterPriceMax} filterLevel={filterLevel} setFilterLevel={setFilterLevel} selectedSaule={selectedSaule} setSelectedSaule={setSelectedSaule} selectedKursart={selectedKursart} setSelectedKursart={setSelectedKursart} isLoading={loading} />
            )}
            
         {view === 'landing-private' && ( <LandingView title={t.landing_priv_title} subtitle={t.landing_priv_sub} variant="private" searchQuery={searchQuery} setSearchQuery={setSearchQuery} handleSearchSubmit={handleSearchSubmit} setView={setView} setSearchType={setSearchType} t={t} /> )}
         {view === 'landing-prof' && ( <LandingView title={t.landing_prof_title} subtitle={t.landing_prof_sub} variant="prof" searchQuery={searchQuery} setSearchQuery={setSearchQuery} handleSearchSubmit={handleSearchSubmit} setView={setView} setSearchType={setSearchType} t={t} /> )}
         {view === 'landing-kids' && ( <LandingView title={t.landing_kids_title} subtitle={t.landing_kids_sub} variant="kids" searchQuery={searchQuery} setSearchQuery={setSearchQuery} handleSearchSubmit={handleSearchSubmit} setView={setView} setSearchType={setSearchType} t={t} /> )}

      {view === 'search' && (
        <>
          {/* Kurse / Anbieter Tab Bar */}
          <div className="bg-white border-b shadow-sm">
            <div className="max-w-7xl mx-auto px-4">
              <div className="flex" role="tablist" aria-label="Kurse oder Anbieter suchen">
                <button
                  role="tab"
                  aria-selected={searchTab !== 'anbieter'}
                  onClick={() => {
                    if (searchTab === 'kurse') return; // already on Kurse tab
                    const params = new URLSearchParams(window.location.search);
                    params.delete('tab');
                    const newUrl = '/search' + (params.toString() ? '?' + params.toString() : '');
                    window.history.pushState({ view: 'search' }, '', newUrl);
                    // syncFromUrl handles setSearchTab + setView via locationchange
                  }}
                  className={`px-5 py-3 text-sm font-semibold border-b-2 transition-colors ${searchTab !== 'anbieter' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                >
                  Kurse
                </button>
                <button
                  role="tab"
                  aria-selected={searchTab === 'anbieter'}
                  onClick={() => {
                    if (searchTab === 'anbieter') return; // already on Anbieter tab
                    const params = new URLSearchParams(window.location.search);
                    params.set('tab', 'anbieter');
                    window.history.pushState({ view: 'search' }, '', '/search?' + params.toString());
                    // syncFromUrl handles setSearchTab + setView via locationchange
                  }}
                  className={`px-5 py-3 text-sm font-semibold border-b-2 transition-colors ${searchTab === 'anbieter' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                >
                  Anbieter
                </button>
              </div>
            </div>
          </div>
          {searchTab === 'anbieter'
            ? <ProviderDirectory t={t} setView={setView} embedded={true} />
            : <SearchPageView courses={courses} filteredCoursesPreCategory={filteredCoursesPreCategory} coursesBeforeRadius={filteredCoursesPreRadius} searchQuery={searchQuery} setSearchQuery={setSearchQuery} searchType={searchType} setSearchType={setSearchType} autoType={searchAutoType} setAutoType={setSearchAutoType} searchArea={searchArea} setSearchArea={setSearchArea} searchSpecialty={searchSpecialty} setSearchSpecialty={setSearchSpecialty} searchFocus={searchFocus} setSearchFocus={setSearchFocus} selectedLocations={selectedLocations} setSelectedLocations={setSelectedLocations} locMenuOpen={locMenuOpen} setLocMenuOpen={setLocMenuOpen} locMenuRef={locMenuRef} loading={loading} filteredCourses={filteredCourses} setSelectedCourse={setSelectedCourse} setView={setView} t={t} getCatLabel={getCatLabel} filterDateFrom={filterDateFrom} setFilterDateFrom={setFilterDateFrom} filterDateTo={filterDateTo} setFilterDateTo={setFilterDateTo} filterPriceMax={filterPriceMax} setFilterPriceMax={setFilterPriceMax} filterLevel={filterLevel} setFilterLevel={setFilterLevel} filterPro={filterPro} setFilterPro={setFilterPro} filterDirectBooking={filterDirectBooking} setFilterDirectBooking={setFilterDirectBooking} selectedLanguages={selectedLanguages} setSelectedLanguages={setSelectedLanguages} langMenuOpen={langMenuOpen} setLangMenuOpen={setLangMenuOpen} langMenuRef={langMenuRef} selectedDeliveryTypes={selectedDeliveryTypes} setSelectedDeliveryTypes={setSelectedDeliveryTypes} deliveryMenuOpen={deliveryMenuOpen} setDeliveryMenuOpen={setDeliveryMenuOpen} deliveryMenuRef={deliveryMenuRef} savedCourseIds={savedCourseIds} onToggleSaveCourse={toggleSaveCourse} user={user} selectedSaule={selectedSaule} setSelectedSaule={setSelectedSaule} selectedKursart={selectedKursart} setSelectedKursart={setSelectedKursart} fetchError={fetchError} onRetry={fetchCourses} setSelectedCatPath={setSelectedCatPath} radiusOrigin={radiusOrigin} setRadiusOrigin={setRadiusOrigin} radiusKm={radiusKm} setRadiusKm={setRadiusKm} radiusActive={radiusActive} radiusCantons={radiusCantons} onResetRadius={resetRadiusFilter} placesIndex={placesIndex} placesLoading={placesLoading} placesError={placesError} placesReady={Boolean(placesIndex)} onEnsurePlaces={ensurePlacesIndex} resolveCourseGeo={resolveCourseGeo} mapView={searchMapView} setMapView={setSearchMapView} />
          }
        </>
      )}

            {view === 'category-location' && (
        <ErrorBoundary>
          <CategoryLocationPage
              topicSlug={currentLocParams.topicSlug}
              locationSlug={currentLocParams.locationSlug}
              courses={publishedCourses}
              setSelectedCourse={setSelectedCourse}
              setView={setView}
              savedCourseIds={savedCourseIds}
              onToggleSaveCourse={toggleSaveCourse}
              t={t}
              getCatLabel={getCatLabel}
          />
        </ErrorBoundary>
      )}


            {view === 'success' && <SuccessView setView={setView} t={t} />}
            {view === 'lead-confirmation' && <LeadConfirmationPage setView={setView} />}
            {view === 'lead-unlock' && <LeadUnlockPage setView={setView} />}
            {view === 'lead-respond' && <LeadRespondPage setView={setView} />}

      {view === 'detail' && selectedCourse && (
        <DetailView
          course={selectedCourse}
          courses={publishedCourses}
          setView={setView}
          t={t}
          setSelectedTeacher={setSelectedTeacher}
          user={user}
          setUser={setUser}
          savedCourseIds={savedCourseIds}
          onToggleSaveCourse={toggleSaveCourse}
          showNotification={showNotification}
          refreshBookings={fetchBookings}
        />
      )}

      {!loading && view === 'detail' && !selectedCourse && (
        <div className="px-6 py-16 text-center">
          <h1 className="text-2xl font-semibold mb-3">Dieser Kurs ist nicht verfügbar.</h1>
          <p className="text-gray-600 mb-6">Bitte gehe zurück zur Suche und wähle einen anderen Kurs.</p>
          <button
            className="bg-primary text-white px-5 py-3 rounded-full hover:opacity-90"
            onClick={() => {
              window.history.pushState({}, '', '/search');
              setView('search');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            Zur Suche
          </button>
        </div>
      )}

      {view === 'teacher-hub' && <TeacherHub setView={setView} t={t} user={user} />}
      {view === 'kurs-anbieten' && <KursAnbietenPage user={user} />}
      {view === 'merkblatt-kursleiter' && <MerkblattKursleiterPage />}
      {view === 'box-wizard' && <KursInABoxWizard user={user} showNotification={showNotification} />}
      {view === 'box-course' && <BoxCoursePage key={routePath.split('?')[0]} />}
      {view === 'live-praxiskurse' && <LivePraxiskursePage />}
      {view === 'kurs-wuenschen' && <KursWuenschenPage />}
      {view === 'box-review' && <BoxReviewPage key={routePath.split('?')[0]} />}
      {view === 'teacher-profile' && selectedTeacher && ( <TeacherProfileView teacher={selectedTeacher} courses={publishedCourses} setView={setView} setSelectedCourse={setSelectedCourse} t={t} getCatLabel={getCatLabel} /> )}
      {view === 'how-it-works' && <HowItWorksPage t={t} setView={setView} />}
      {view === 'ai-search' && <AiSearchView user={user} setView={setView} />}
      {view === 'login' && <AuthView setView={setView} setUser={setUser} showNotification={showNotification} lang={lang} />}
      {view === 'set-password' && <SetPasswordView setView={setView} showNotification={showNotification} lang={lang} mode={isRecoveryMode ? 'reset' : 'request'} linkExpired={passwordLinkExpired} onLinkExpiredDismiss={() => setPasswordLinkExpired(false)} pendingResetToken={pendingResetToken} onTokenVerified={() => { setPendingResetToken(null); setIsRecoveryMode(true); }} onTokenFailed={() => { setPendingResetToken(null); setPasswordLinkExpired(true); }} />}
      {view === 'about' && <AboutPage t={t} setView={setView} />}
      {view === 'contact' && <ContactPage t={t} setView={setView} showNotification={showNotification} />}
      
      {/* --- LEGAL PAGES --- */}
      {view === 'agb' && <LegalPage pageKey="agb" lang={lang} setView={setView} />}
      {view === 'datenschutz' && <LegalPage pageKey="datenschutz" lang={lang} setView={setView} />}
      {view === 'impressum' && <LegalPage pageKey="impressum" lang={lang} setView={setView} />}
      {view === 'widerruf' && <LegalPage pageKey="widerruf" lang={lang} setView={setView} />}
      {view === 'trust' && <LegalPage pageKey="trust" lang={lang} setView={setView} />}

      {view === 'admin' && <AdminPanel t={t} courses={courses} showNotification={showNotification} fetchCourses={fetchCourses} setView={setView} user={user} onImpersonate={setImpersonatedUser} handleEditCourse={handleEditCourse} />}
      {view === 'admin-blog' && <AdminBlogManager showNotification={showNotification} setView={setView} courses={courses} />}
      {view === 'admin-theme-worlds' && (
        <AdminThemeWorldList
          showNotification={showNotification}
          setView={setView}
          setSelectedThemeWorldId={setSelectedThemeWorldId}
          onNewCreate={() => setThemeWorldCreateNonce((n) => n + 1)}
          onSessionExpired={handleAdminSessionExpired}
        />
      )}
      {view === 'admin-theme-world-form' && (
        <AdminThemeWorldForm
          key={selectedThemeWorldId ?? `new-${themeWorldCreateNonce}`}
          showNotification={showNotification}
          setView={setView}
          themeWorldId={selectedThemeWorldId}
          setSelectedThemeWorldId={setSelectedThemeWorldId}
          setSelectedScenarioId={setSelectedScenarioId}
        />
      )}
      {view === 'admin-scenario-list' && (
        <AdminScenarioList
          showNotification={showNotification}
          setView={setView}
          themeWorldId={selectedThemeWorldId}
          setSelectedScenarioId={setSelectedScenarioId}
        />
      )}
      {view === 'admin-scenario-form' && (
        <AdminScenarioForm
          showNotification={showNotification}
          setView={setView}
          themeWorldId={selectedThemeWorldId}
          scenarioId={selectedScenarioId}
          setSelectedScenarioId={setSelectedScenarioId}
        />
      )}
      {view === 'blog' && <BlogList articles={articles} setView={setView} setSelectedArticle={setSelectedArticle} />}
      {view === 'blog-detail' && <BlogDetail article={selectedArticle} setView={setView} courses={publishedCourses} />}
      {/* provider-directory view removed — /anbieter always redirects to /search?tab=anbieter */}
      {view === 'provider-profile' && <ProviderProfilePage t={t} setView={setView} setSelectedCourse={setSelectedCourse} />}
      {view === 'bereich-landing' && (
        <BereichLandingPage
          key={routePath}
          segment={bereichParams.segment}
          slug={bereichParams.slug}
          courses={publishedCourses}
          lang={lang}
          t={t}
        />
      )}
      {view === 'thema-landing' && (
        <SimpleTopicLandingPage
          key={routePath}
          segment={themaParams.segment}
          slug={themaParams.slug}
          setView={setView}
          setSearchType={setSearchType}
          setSearchArea={setSearchArea}
          publishedCourses={publishedCourses}
          setSelectedCourse={setSelectedCourse}
        />
      )}
      {view === 'teamevents-kreativ' && (
        <TeamEventLandingPage
          courses={publishedCourses}
          loading={loading}
          setView={setView}
          setSelectedCourse={setSelectedCourse}
        />
      )}
      {view === 'feriencamps' && (
        <FeriencampsPage
          courses={publishedCourses}
          loading={loading}
          cantonSlug={feriencampCantonSlug}
          setView={setView}
          setSelectedCourse={setSelectedCourse}
        />
      )}
      {view === 'campaign-landing' && (
        <CampaignLandingPage
          key={routePath}
          slug={campaignParams.slug}
          courses={publishedCourses}
          setView={setView}
          setSelectedCourse={setSelectedCourse}
        />
      )}
      {view === 'bereich-szenario' && (
        <SzenarioArtikelView
          key={routePath}
          segment={bereichParams.segment}
          slug={bereichParams.slug}
          szenarioSlug={bereichParams.szenarioSlug}
          courses={publishedCourses}
          lang={lang}
          t={t}
        />
      )}
      {view === 'ratgeber-hub' && <RatgeberHubView key={routePath} lang={lang} />}
      {view === 'ratgeber-cluster' && <RatgeberClusterView key={routePath} lang={lang} />}
      {view === 'ratgeber-artikel' && <RatgeberArtikelView key={routePath} lang={lang} />}
      {view === 'not-found' && <NotFoundPage setView={setView} />}
      {view === 'dashboard' && effectiveUser && <Dashboard user={effectiveUser} setUser={impersonatedUser ? () => {} : setUser} t={t} setView={setView} courses={courses} teacherEarnings={teacherEarnings} myBookings={myBookings} savedCourses={savedCourses} savedCourseIds={savedCourseIds} onToggleSaveCourse={toggleSaveCourse} handleDeleteCourse={handleDeleteCourse} handleEditCourse={handleEditCourse} handleDuplicateCourse={handleDuplicateCourse} handleUpdateCourseStatus={handleUpdateCourseStatus} handleCancelEvent={handleCancelEvent} showNotification={showNotification} changeLanguage={changeLanguage} setSelectedCourse={setSelectedCourse} refreshBookings={fetchBookings} refreshTeacherEarnings={fetchTeacherEarnings} isImpersonating={!!impersonatedUser} />}
      {view === 'create' && effectiveUser?.role === 'teacher' && <TeacherForm key={editingCourse?.id || 'new'} t={t} setView={setView} user={effectiveUser} fetchCourses={fetchCourses} refreshImpersonatedData={impersonatedUser ? () => loadImpersonatedData(impersonatedUser.id) : undefined} onCourseSaved={handleCourseSaved} showNotification={showNotification} setEditingCourse={setEditingCourse} initialData={editingCourse} isAdminImpersonating={!!impersonatedUser} />}
      </Suspense>
      </main>

      <Footer t={t} setView={setView} showNewsletter={view !== 'home'} />

      {/* Newsletter-Popup: nur auf der Startseite, erscheint nach 30 Sekunden. */}
      {view === 'home' && <NewsletterPopup />}
      </div>
    </ErrorBoundary>
  );
}
