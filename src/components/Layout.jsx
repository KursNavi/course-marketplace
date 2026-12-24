import React, { useState, useEffect, useRef } from 'react';
import { Menu, X, Globe, LogOut, LayoutDashboard, ChevronDown, Mail, ArrowRight, Check, Loader2, Shield, Users } from 'lucide-react';
import { SEGMENT_CONFIG } from '../lib/constants';
import { CareerIcon, PrivateHobbyIcon, ChildrenYouthIcon } from '../lib/segmentIcons';
import { shouldHandleClientNavigation } from '../lib/navigation';
import { getOfferPath, isKursInABoxEnabled, KURS_IN_A_BOX_PATHS } from '../lib/kursInABox';
import { BOX_OVERVIEW_PATH } from '../lib/boxCoursePublic';
import { trackNewsletterSignup } from '../lib/analytics';
import { trackContentsquareNewsletterSuccess } from '../lib/contentsquare';
import { subscribeToNewsletter, suppressNewsletterPopupForever } from '../lib/newsletter';

// BRANDING: The "Compass & Book" Logo [Source: 9]
// Recreated as SVG: A 4-point star (compass) floating above an abstract open book.
export const KursNaviLogo = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" className={className}>
    {/* The 4-Point Star (Compass) */}
    <path d="M12 2L13.5 7L18.5 8.5L13.5 10L12 15L10.5 10L5.5 8.5L10.5 7L12 2Z" />
    {/* The Book (Left Page) */}
    <path d="M3 12L11 15V20L3 17V12Z" opacity="0.9" />
    {/* The Book (Right Page) */}
    <path d="M13 15L21 12V17L13 20V15Z" opacity="0.9" />
  </svg>
);

export const Navbar = ({ t, user, lang = 'de', setLang, setView, handleLogout, setShowResults, setSelectedCatPath }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [activeSegment, setActiveSegment] = useState(null);
  const [activePath, setActivePath] = useState(window.location.pathname);
  const [activeTab, setActiveTab] = useState(() => new URLSearchParams(window.location.search).get('tab'));
  const [discoverMenuOpen, setDiscoverMenuOpen] = useState(false);
  const discoverTimeoutRef = useRef(null);

  // Detect active segment from URL
  useEffect(() => {
    const updateActiveSegment = () => {
      const params = new URLSearchParams(window.location.search);
      const type = params.get('type');
      const path = window.location.pathname;

      setActivePath(path);
      setActiveTab(params.get('tab'));

      // Only show active segment on search page
      if (path === '/search' && type) {
        setActiveSegment(type);
      } else {
        setActiveSegment(null);
      }
    };

    updateActiveSegment();
    window.addEventListener('popstate', updateActiveSegment);

    // Also listen for pushState (custom event approach)
    const originalPushState = window.history.pushState;
    window.history.pushState = function(...args) {
      originalPushState.apply(this, args);
      updateActiveSegment();
    };

    return () => {
      window.removeEventListener('popstate', updateActiveSegment);
      window.history.pushState = originalPushState;
    };
  }, []);

  // «Kurse entdecken»: drei Segmente plus Teamevents. Das Segment führt direkt
  // in die Kurssuche, «Übersicht» auf die bestehende Segment-Landingpage.
  // Sprint 4: «Live-Praxiskurse» steht mit Schalter als 2. Hauptpunkt daneben.
  const discoverItems = [
    { key: 'beruflich', label: t.nav_professional, Icon: CareerIcon, config: SEGMENT_CONFIG.beruflich, href: '/search?type=beruflich', overviewHref: '/professional' },
    { key: 'privat_hobby', label: t.nav_private, Icon: PrivateHobbyIcon, config: SEGMENT_CONFIG.privat_hobby, href: '/search?type=privat_hobby', overviewHref: '/private' },
    { key: 'kinder_jugend', label: t.nav_kids, Icon: ChildrenYouthIcon, config: SEGMENT_CONFIG.kinder_jugend, href: '/search?type=kinder_jugend', overviewHref: '/children' },
    { key: 'teamevents', label: 'Teamevents', Icon: Users, config: SEGMENT_CONFIG.privat_hobby, href: '/teamevents-kreativ', overviewHref: null },
  ];
  const isAnbieterActive = activePath === '/search' && activeTab === 'anbieter';
  const isDiscoverActive = (activePath === '/search' && Boolean(activeSegment) && !isAnbieterActive) || activePath === '/teamevents-kreativ';
  const isOfferActive = activePath === '/teacher-hub' || activePath === '/kurs-anbieten';
  // Kurs-in-a-Box (nur mit Schalter): «Kurs anbieten» führt zur Anbieter-Weiche.
  const offerPath = getOfferPath();
  const offerView = offerPath === '/teacher-hub' ? 'teacher-hub' : 'kurs-anbieten';
  const showLivePraxis = isKursInABoxEnabled();
  const isLivePraxisActive = activePath === BOX_OVERVIEW_PATH || activePath.startsWith('/k/');

  // Using text codes instead of flags for Windows compatibility
  const languages = [
    { code: 'de', label: 'Deutsch', short: 'DE' },
    { code: 'fr', label: 'Français', short: 'FR' },
    { code: 'it', label: 'Italiano', short: 'IT' },
    { code: 'en', label: 'English', short: 'EN' },
  ];

  // Helper: Convert view name to URL path
  const getUrlForView = (viewName) => {
    const urlMap = {
      'home': '/',
      'search': '/search',
      'landing-private': '/private',
      'landing-prof': '/professional',
      'landing-kids': '/children',
      'how-it-works': '/how-it-works',
      'ai-search': '/ki-suche',
      'blog': '/blog',
      'teacher-hub': '/teacher-hub',
      'contact': '/contact',
      'about': '/about',
      'agb': '/agb',
      'datenschutz': '/datenschutz',
      'impressum': '/impressum',
      'widerruf': '/widerruf-storno',
      'trust': '/vertrauen-sicherheit',
      'login': '/login',
      'dashboard': '/dashboard',
      'create': '/create-course',
      'admin': '/control-room-2025',
      'admin-blog': '/admin-blog',
      'provider-directory': '/anbieter',
      'bereich-landing': '/bereich'
    };
    return urlMap[viewName] || '/';
  };

  const navTo = (viewName, catPath = []) => {
    const url = getUrlForView(viewName);
    if (setSelectedCatPath) setSelectedCatPath(catPath);
    setMobileMenuOpen(false);
    window.scrollTo(0, 0);
    // Use pushState - syncFromUrl in App.jsx will handle setView
    window.history.pushState({ view: viewName }, '', url);
  };

  // Echte Links (crawlbar, Mittelklick öffnet neuen Tab); normaler Klick
  // navigiert ohne Neuladen.
  const navToHref = (event, href, state = {}) => {
    if (event && !shouldHandleClientNavigation(event)) return;
    event?.preventDefault();
    setDiscoverMenuOpen(false);
    setMobileMenuOpen(false);
    window.scrollTo(0, 0);
    window.history.pushState(state, '', href);
    window.dispatchEvent(new Event('locationchange'));
  };

  return (
    <>
    <a href="#main-content" className="skip-to-content">Zum Inhalt springen</a>
    <nav className="bg-beige border-b border-borderSubtle sticky top-0 z-50" aria-label="Hauptnavigation">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between h-20">

          {/* LOGO & MAIN LINKS */}
          <div className="flex items-center">
            <button type="button" onClick={() => navTo('home')} className="flex-shrink-0 flex items-center cursor-pointer group bg-transparent border-none p-0" aria-label="KursNavi — Zur Startseite">
              <KursNaviLogo className="h-10 w-10 text-primary group-hover:scale-110 transition-transform duration-300" />
              <span className="ml-2 text-2xl font-heading font-bold tracking-tighter text-dark">
                Kurs<span className="text-primary">Navi</span>
              </span>
            </button>

            <div className="hidden lg:ml-10 lg:flex lg:items-center lg:gap-7">
              {/* 1) Kurse entdecken */}
              <div
                className="relative"
                onMouseEnter={() => { if (discoverTimeoutRef.current) clearTimeout(discoverTimeoutRef.current); setDiscoverMenuOpen(true); }}
                onMouseLeave={() => { discoverTimeoutRef.current = setTimeout(() => setDiscoverMenuOpen(false), 150); }}
              >
                <button
                  type="button"
                  data-testid="nav-discover"
                  aria-haspopup="true"
                  aria-expanded={discoverMenuOpen}
                  onClick={() => setDiscoverMenuOpen((open) => !open)}
                  onKeyDown={(e) => { if (e.key === 'Escape') setDiscoverMenuOpen(false); }}
                  className={`flex items-center py-2 text-sm font-semibold transition-colors font-sans whitespace-nowrap ${isDiscoverActive ? 'text-primary' : 'text-gray-700 hover:text-primary'}`}
                >
                  Kurse entdecken
                  <ChevronDown className={`w-3.5 h-3.5 ml-1 transition-transform duration-200 ${discoverMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {discoverMenuOpen && (
                  <div data-testid="discover-dropdown" className="absolute left-0 top-full mt-1 w-72 bg-white rounded-xl shadow-2xl border border-gray-100 py-2 z-50 animate-in fade-in slide-in-from-top-2 duration-200">
                    {discoverItems.map(({ key, label, Icon, config, href, overviewHref }) => (
                      <div key={key} className={`flex items-center ${config.hoverBg} transition-colors`}>
                        <a
                          href={href}
                          data-testid={`nav-discover-${key}`}
                          onClick={(e) => navToHref(e, href, { view: key === 'teamevents' ? 'team-events' : 'search' })}
                          className="flex-1 px-4 py-3 flex items-center gap-3"
                        >
                          <span className={`p-1.5 rounded-lg ${config.bgLight}`}>
                            <Icon className={`w-4 h-4 ${config.text}`} />
                          </span>
                          <span className="text-gray-800 text-sm font-medium">{label}</span>
                        </a>
                        {overviewHref && (
                          <a
                            href={overviewHref}
                            onClick={(e) => navToHref(e, overviewHref)}
                            className="mr-3 text-xs text-gray-400 hover:text-gray-700 underline-offset-2 hover:underline"
                          >
                            Übersicht
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 2) Live-Praxiskurse (nur mit Kurs-in-a-Box-Schalter) */}
              {showLivePraxis && (
                <a
                  href={BOX_OVERVIEW_PATH}
                  data-testid="nav-live-praxiskurse"
                  onClick={(e) => navToHref(e, BOX_OVERVIEW_PATH, { view: 'live-praxiskurse' })}
                  className={`text-sm transition-colors font-sans whitespace-nowrap ${isLivePraxisActive ? 'text-primary font-semibold' : 'text-gray-700 font-semibold hover:text-primary'}`}
                >
                  Live-Praxiskurse
                </a>
              )}

              {/* 3) Anbieter */}
              <a
                href="/search?tab=anbieter"
                data-testid="nav-anbieter"
                onClick={(e) => navToHref(e, '/search?tab=anbieter', { view: 'search' })}
                className={`text-sm transition-colors font-sans whitespace-nowrap ${isAnbieterActive ? 'text-primary font-semibold' : 'text-gray-700 font-semibold hover:text-primary'}`}
              >
                Anbieter
              </a>

              {/* 4) Kurs anbieten (ab Sprint 1: /kurs-anbieten) */}
              <a
                href={offerPath}
                data-testid="nav-kurs-anbieten"
                onClick={(e) => navToHref(e, offerPath, { view: offerView })}
                className={`text-sm transition-colors font-sans whitespace-nowrap ${isOfferActive ? 'text-orange-600 font-bold' : 'text-gray-700 font-semibold hover:text-primary'}`}
              >
                Kurs anbieten
              </a>
            </div>
          </div>

          {/* RIGHT SIDE */}
          <div className="hidden lg:flex items-center">
            {/* Language switcher temporarily hidden for launch (German only)
            <div className="relative">
                <button onClick={() => setLangMenuOpen(!langMenuOpen)} className="flex items-center space-x-1 text-gray-500 hover:text-primary p-2 rounded-full transition hover:bg-primaryLight">
                    <Globe className="w-5 h-5" />
                    <span className="font-bold text-xs uppercase font-sans">{lang}</span>
                    <ChevronDown className="w-3 h-3" />
                </button>

                {langMenuOpen && (
                    <>
                    <div className="fixed inset-0 z-10" onClick={() => setLangMenuOpen(false)}></div>
                    <div className="absolute right-0 mt-2 w-48 bg-white rounded-xl shadow-xl border border-gray-100 py-2 z-20 animate-in fade-in zoom-in-95 duration-200">
                        {languages.map((l) => (
                            <button key={l.code} onClick={() => { setLang(l.code); setLangMenuOpen(false); }} className={`block w-full text-left px-4 py-3 text-sm hover:bg-primaryLight hover:text-primary transition flex items-center ${lang === l.code ? 'font-bold text-primary bg-primaryLight' : 'text-gray-700'}`}>
                                <span className={`mr-3 font-bold w-6 ${lang === l.code ? 'text-primary' : 'text-gray-400'}`}>{l.short}</span>{l.label}
                            </button>
                        ))}
                    </div>
                    </>
                )}
            </div>
            */}

            {/* Divider between nav and user area */}
            <div className="h-8 w-px bg-gray-200 mx-3"></div>

            {user ? (
              <div className="flex items-center space-x-3">
                <button onClick={() => navTo('dashboard')} className="flex items-center gap-2 bg-gray-50 hover:bg-primaryLight text-gray-700 hover:text-primary pl-3 pr-4 py-2 rounded-full text-sm font-semibold transition-colors border border-gray-200 hover:border-primary/30 font-sans">
                  <LayoutDashboard className="w-4 h-4" />{t.nav_dashboard}
                </button>
                {user.role === 'admin' && (
                  <button onClick={() => navTo('admin')} className="flex items-center text-purple-600 hover:text-purple-700 font-bold font-sans"><Shield className="w-4 h-4 mr-1" /> Admin</button>
                )}
                <button onClick={handleLogout} className="flex items-center text-gray-400 hover:text-red-500 p-1.5 rounded-full hover:bg-red-50 transition-colors"><LogOut className="w-4 h-4" /></button>
              </div>
            ) : (
              <button onClick={() => navTo('login')} className="bg-petrol text-white px-6 py-2.5 rounded-lg text-sm font-bold hover:bg-petrolDark transition-colors duration-200 shadow-sm font-heading">{t.nav_login}</button>
            )}
          </div>

          {/* MOBILE MENU BUTTON */}
          <div className="flex items-center lg:hidden">
            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Menü schliessen' : 'Menü öffnen'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="text-gray-500 hover:text-primary p-2"
            >
              {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* MOBILE MENU */}
      {mobileMenuOpen && (
        <div className="lg:hidden bg-white border-t border-gray-100 absolute w-full left-0 shadow-xl h-screen overflow-y-auto pb-20">
          <div className="pt-2 pb-3">
            <p className="px-5 pt-2 pb-1 text-xs font-bold text-gray-400 uppercase tracking-wide font-heading">Kurse entdecken</p>
            <div className="px-2 space-y-1">
              {discoverItems.map(({ key, label, Icon, config, href }) => (
                <a
                  key={key}
                  href={href}
                  data-testid={`mobile-nav-discover-${key}`}
                  onClick={(e) => navToHref(e, href, { view: key === 'teamevents' ? 'team-events' : 'search' })}
                  className={`flex items-center gap-3 w-full text-left px-3 py-2.5 rounded-md text-base font-medium text-gray-700 font-sans ${config.hoverBg}`}
                >
                  <Icon className={`w-5 h-5 ${config.text}`} />
                  {label}
                </a>
              ))}
            </div>
            <div className="px-2 space-y-1 mt-2 border-t border-gray-100 pt-2">
              {showLivePraxis && (
                <a
                  href={BOX_OVERVIEW_PATH}
                  data-testid="mobile-nav-live-praxiskurse"
                  onClick={(e) => navToHref(e, BOX_OVERVIEW_PATH, { view: 'live-praxiskurse' })}
                  className={`block w-full text-left px-3 py-2.5 rounded-md text-base font-sans ${isLivePraxisActive ? 'font-bold text-primary' : 'font-medium text-gray-700 hover:bg-primaryLight hover:text-primary'}`}
                >
                  Live-Praxiskurse
                </a>
              )}
              <a
                href="/search?tab=anbieter"
                onClick={(e) => navToHref(e, '/search?tab=anbieter', { view: 'search' })}
                className="block w-full text-left px-3 py-2.5 rounded-md text-base font-medium text-gray-700 hover:bg-primaryLight hover:text-primary font-sans"
              >
                Anbieter
              </a>
              <a
                href={offerPath}
                onClick={(e) => navToHref(e, offerPath, { view: offerView })}
                className={`block w-full text-left px-3 py-2.5 rounded-md text-base font-sans ${isOfferActive ? 'font-bold text-orange-600' : 'font-medium text-gray-700 hover:bg-primaryLight hover:text-primary'}`}
              >
                Kurs anbieten
              </a>
            </div>

            {/* Language switcher temporarily hidden for launch (German only)
            <div className="border-t border-gray-100 my-2 pt-2">
                <p className="px-3 text-xs font-bold text-gray-400 uppercase mb-2 font-heading">Language</p>
                <div className="grid grid-cols-2 gap-2 px-3">
                    {languages.map((l) => (
                        <button key={l.code} onClick={() => { setLang(l.code); setMobileMenuOpen(false); }} className={`flex items-center justify-center py-2 rounded-lg border text-sm ${lang === l.code ? 'border-primary text-primary bg-primaryLight font-bold' : 'border-gray-200 text-gray-600'}`}>
                            <span className="mr-2 font-bold">{l.short}</span>{l.label}
                        </button>
                    ))}
                </div>
            </div>
            */}

            <div className="border-t border-gray-100 my-2 pt-2">
                {user ? (
                    <>
                        <button onClick={() => navTo('dashboard')} className="block w-full text-left px-3 py-2 rounded-md text-base font-medium text-gray-700 hover:bg-gray-50 font-sans">{t.nav_dashboard}</button>
                        {user.role === 'admin' && (
                        <button onClick={() => navTo('admin')} className="block w-full text-left px-3 py-2 rounded-md text-base font-bold text-purple-600 hover:bg-purple-50 font-sans">Admin Panel</button>
                    )}
                    <button onClick={handleLogout} className="block w-full text-left px-3 py-2 rounded-md text-base font-medium text-red-500 hover:bg-red-50 font-sans">{t.nav_logout}</button>
                    </>
                ) : (
                    <button onClick={() => navTo('login')} className="block w-full text-left px-3 py-2 rounded-md text-base font-medium text-petrol font-bold font-sans">{t.nav_login}</button>
                )}
            </div>
          </div>
        </div>
      )}
    </nav>
    </>
  );
};

// Newsletter-Anmeldekarte. Eigenstaendige Komponente, weil sie an zwei Stellen
// gebraucht wird: im Footer (alle Seiten) und als eigener Abschnitt auf der
// Startseite (dort blendet der Footer seine eigene Karte aus, siehe `showNewsletter`).
export const NewsletterSignup = ({ t, className = '' }) => {
  const [email, setEmail] = useState('');
  // Honeypot: fuer Menschen unsichtbar, Bots fuellen es aus.
  const [company, setCompany] = useState('');
  const [status, setStatus] = useState('idle'); // idle, loading, success, already, error

  const handleSubscribe = async (e) => {
    e.preventDefault();
    if (!email) return;

    setStatus('loading');
    const result = await subscribeToNewsletter(email, company);

    if (result.status === 'success' || result.status === 'already') {
      // Wer sich hier anmeldet, soll das Startseiten-Popup nicht mehr sehen.
      suppressNewsletterPopupForever();
      if (result.status === 'success') {
        trackNewsletterSignup();
        trackContentsquareNewsletterSuccess();
      }
      setEmail('');
    }
    setStatus(result.status);
  };

  return (
    <div className={`bg-petrol rounded-2xl p-8 flex flex-col md:flex-row items-center justify-between gap-8 shadow-xl relative overflow-hidden ${className}`}>
      {/* Abstract Background Decoration */}
      <div className="absolute top-0 right-0 w-64 h-64 bg-primary opacity-10 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none"></div>

      <div className="relative z-10 max-w-lg">
        <h3 className="text-2xl font-bold text-white font-heading mb-2">Verpasse keine neuen Kurse!</h3>
        <p className="text-gray-300 text-sm">Erhalte regelmässig handverlesene Kurs-Empfehlungen, exklusive Angebote und interessante Informationen direkt in dein Postfach.</p>
      </div>

      <div className="relative z-10 w-full max-w-md">
                  {(status === 'success' || status === 'already') ? (
           <div
             className={`px-4 py-3 rounded-xl flex items-center justify-center animate-in fade-in border ${
               status === 'success'
                 ? 'bg-green-500/20 border-green-500/50 text-green-400'
                 : 'bg-blue-500/20 border-blue-500/50 text-blue-200'
             }`}
           >
              <Check className="w-5 h-5 mr-2" />
              <span className="font-bold">
                {status === 'success'
                  ? (t?.msg_newsletter_success || 'Erfolgreich angemeldet!')
                  : (t?.msg_newsletter_already || 'Du bist bereits angemeldet.')}
              </span>
           </div>
        ) : (
          <form onSubmit={handleSubscribe} className="flex gap-2">
            <input
              type="text"
              name="_company"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              style={{ display: 'none' }}
              tabIndex="-1"
              autoComplete="off"
              aria-hidden="true"
            />
            <div className="relative flex-grow">
              <Mail className="absolute left-3 top-3.5 text-gray-500 w-5 h-5" aria-hidden="true" />
              <input
                type="email"
                required
                aria-label="E-Mail-Adresse für Newsletter"
                placeholder="Deine E-Mail Adresse"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary focus:bg-white/20 transition"
              />
            </div>
            <button
              type="submit"
              disabled={status === 'loading'}
              aria-label="Newsletter abonnieren"
              className="bg-primary hover:bg-orange-600 text-white px-6 py-3 rounded-xl font-bold transition flex items-center disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed"
            >
              {status === 'loading' ? <Loader2 className="w-5 h-5 animate-spin" /> : <ArrowRight className="w-5 h-5" />}
            </button>
          </form>
        )}
        {status === 'error' && (
          <p className="text-red-400 text-xs mt-2 ml-1">
            {t?.msg_newsletter_error || 'Hoppla, das hat nicht geklappt. Versuch es später noch einmal.'}
          </p>
        )}

      </div>
    </div>
  );
};

export const Footer = ({ t, setView, showNewsletter = true }) => {
  // Helper: Convert view name to URL path (same as in Navbar)
  const getUrlForView = (viewName) => {
    const urlMap = {
      'home': '/',
      'search': '/search',
      'landing-private': '/private',
      'landing-prof': '/professional',
      'landing-kids': '/children',
      'how-it-works': '/how-it-works',
      'ai-search': '/ki-suche',
      'blog': '/blog',
      'teacher-hub': '/teacher-hub',
      'contact': '/contact',
      'about': '/about',
      'agb': '/agb',
      'datenschutz': '/datenschutz',
      'impressum': '/impressum',
      'widerruf': '/widerruf-storno',
      'trust': '/vertrauen-sicherheit',
      'login': '/login',
      'dashboard': '/dashboard',
      'provider-directory': '/anbieter',
      'bereich-landing': '/bereich'
    };
    return urlMap[viewName] || '/';
  };

  const navTo = (viewName) => {
    const url = getUrlForView(viewName);
    window.scrollTo(0, 0);
    // Use pushState - syncFromUrl in App.jsx will handle setView
    window.history.pushState({ view: viewName }, '', url);
  };

  const showBoxFooter = isKursInABoxEnabled();
  const footerGo = (e, path) => {
    e.preventDefault();
    window.scrollTo(0, 0);
    window.history.pushState({}, '', path);
  };

  return (
  <footer className="bg-beige border-t border-grey py-12 font-sans" role="contentinfo">
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

      {/* NEWSLETTER SECTION — ausgeblendet, wenn die Seite (z.B. Startseite) bereits einen eigenen Newsletter-Bereich zeigt */}
      {showNewsletter && <NewsletterSignup t={t} className="mb-12" />}

      <div className={`grid grid-cols-1 gap-8 mb-8 ${showBoxFooter ? 'sm:grid-cols-2 md:grid-cols-5' : 'md:grid-cols-4'}`}>
        <div className="col-span-1 md:col-span-1">
          <div className="flex items-center mb-4 text-dark font-heading font-bold text-xl">
            <KursNaviLogo className="h-6 w-6 text-primary mr-2" /> KursNavi
          </div>
          <p className="text-gray-500 text-sm font-sans">{t.footer_madein}</p>
        </div>
        <div>
          <h4 className="font-heading font-bold text-dark mb-4">{t.footer_discover}</h4>
          <ul className="space-y-2 text-sm text-gray-500 font-sans">
            <li><a href="/professional" onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({}, '', '/professional'); window.dispatchEvent(new Event('locationchange')); }} className="hover:text-primary transition-colors">{t.nav_professional}</a></li>
            <li><a href="/private" onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({}, '', '/private'); window.dispatchEvent(new Event('locationchange')); }} className="hover:text-primary transition-colors">{t.nav_private}</a></li>
            <li><a href="/children" onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({}, '', '/children'); window.dispatchEvent(new Event('locationchange')); }} className="hover:text-primary transition-colors">{t.nav_kids}</a></li>
            <li><a href="/blog" onClick={(e) => { e.preventDefault(); navTo('blog'); }} className="hover:text-primary transition-colors">{t.nav_news}</a></li>
            <li><a href="/teamevents-kreativ" onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({}, '', '/teamevents-kreativ'); window.dispatchEvent(new Event('locationchange')); }} className="hover:text-primary transition-colors">Kreative Teamevents</a></li>
            <li><a href="/search?tab=anbieter" onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({ view: 'search' }, '', '/search?tab=anbieter'); window.dispatchEvent(new Event('locationchange')); }} className="hover:text-primary transition-colors">{t.nav_providers || 'Anbieter finden'}</a></li>
            {!showBoxFooter && (
              <li><a href={getOfferPath()} onClick={(e) => { e.preventDefault(); window.scrollTo(0, 0); window.history.pushState({}, '', getOfferPath()); }} className="hover:text-primary transition-colors">Kurs anbieten</a></li>
            )}
          </ul>
        </div>
        {/* Für Kursleitende (nur mit Kurs-in-a-Box): starke interne Links auf Landingpage und Merkblatt */}
        {showBoxFooter && (
          <div data-testid="footer-offer">
            <h4 className="font-heading font-bold text-dark mb-4">Für Kursleitende</h4>
            <ul className="space-y-2 text-sm text-gray-500 font-sans">
              <li><a href={KURS_IN_A_BOX_PATHS.offer} onClick={(e) => footerGo(e, KURS_IN_A_BOX_PATHS.offer)} className="hover:text-primary transition-colors">Kurs anbieten</a></li>
              <li><a href={KURS_IN_A_BOX_PATHS.merkblatt} onClick={(e) => footerGo(e, KURS_IN_A_BOX_PATHS.merkblatt)} className="hover:text-primary transition-colors">Merkblatt für Kursleitende</a></li>
              <li><a href={BOX_OVERVIEW_PATH} onClick={(e) => footerGo(e, BOX_OVERVIEW_PATH)} className="hover:text-primary transition-colors">Live-Praxiskurse</a></li>
            </ul>
          </div>
        )}
        <div>
          <h4 className="font-heading font-bold text-dark mb-4">{t.footer_support}</h4>
          <ul className="space-y-2 text-sm text-gray-500 font-sans">
            <li><a href="/how-it-works" onClick={(e) => { e.preventDefault(); navTo('how-it-works'); }} className="hover:text-primary transition-colors">{t.nav_howitworks}</a></li>
            <li><a href="/contact" onClick={(e) => { e.preventDefault(); navTo('contact'); }} className="hover:text-primary transition-colors">{t.nav_contact}</a></li>
            <li><a href="/about" onClick={(e) => { e.preventDefault(); navTo('about'); }} className="hover:text-primary transition-colors">{t.nav_about}</a></li>
          </ul>
        </div>
        <div>
          <h4 className="font-heading font-bold text-dark mb-4">{t.footer_legal_header}</h4>
          <ul className="space-y-2 text-sm text-gray-500 font-sans">
            <li><a href="/agb" onClick={(e) => { e.preventDefault(); navTo('agb'); }} className="hover:text-primary transition-colors">{t.legal_agb}</a></li>
            <li><a href="/datenschutz" onClick={(e) => { e.preventDefault(); navTo('datenschutz'); }} className="hover:text-primary transition-colors">{t.footer_privacy}</a></li>
            <li><a href="/impressum" onClick={(e) => { e.preventDefault(); navTo('impressum'); }} className="hover:text-primary transition-colors">{t.footer_legal}</a></li>
          </ul>
        </div>
      </div>
      <div className="border-t border-gray-100 pt-8 flex flex-col md:flex-row justify-between items-center">
        <p className="text-gray-400 text-sm font-sans">&copy; LifeSkills360 GmbH. {t.footer_rights}</p>
      </div>
    </div>
  </footer>
  );
};
