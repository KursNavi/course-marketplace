import React, { useState, useEffect, useMemo } from 'react';
import { ArrowLeft, User, MapPin, Clock, CheckCircle, Calendar, Shield, ExternalLink, Mail, X, Send, Map, Info, Loader, Bookmark, BookmarkCheck, ChevronRight, AlertCircle, Compass, LogIn } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatPriceCHF, getPriceLabel } from '../lib/formatPrice';
import { useTaxonomy } from '../hooks/useTaxonomy';
import { SEGMENT_CONFIG, formatPublicLocation, formatPublicLocations } from '../lib/constants';
import { CANONICAL_BASE_URL, buildCoursePath } from '../lib/siteConfig';
import { buildCourseJsonLdList, buildCourseSeo } from '../lib/courseSeo';
import { getBereichByAreaSlug, getBereichUrl } from '../lib/bereichLandingConfig';
import { DEFAULT_COURSE_IMAGE } from '../lib/imageUtils';
import { getCourseCategoryText, isSyntheticCategory } from '../lib/courseMetadata';
import {
    createAnalyticsEventId,
    getLeadAttribution,
    trackCourseCardCta,
    trackBookingStart,
    trackCourseView,
    trackOutboundClick,
    trackLeadDelivered,
    trackLeadFormError,
    trackLeadFormStart,
    trackLeadSubmitted,
    trackPurchase,
} from '../lib/analytics';
import { GROUP_SIZE_MAX, LEAD_MESSAGE_HELP_TEXT, LEAD_PARTICIPANT_OPTIONS, LEAD_RESPONSE_TIME_TEXT, LEAD_TIMEFRAME_OPTIONS, buildLeadDetailFields, buildLeadIntentFields, isTeamEventEligible, leadServerErrorType, shouldSuggestTeamEvent, validateLeadForm } from '../lib/leadForm';
import { getRobotsPolicy } from '../lib/seoUtils';
import { getRelatedCourses } from '../lib/courseRecommendations';
import { buildLeadConfirmationPath } from '../lib/leadConfirmation';
import CourseLocationMap from './CourseLocationMap';
import LivePraxisHintBanner from './LivePraxisHintBanner';
import { isRelevantEvent } from '../lib/eventDates';
import { writeStored, readSession, removeSession } from '../lib/safeStorage';
import { shouldCountCourseDetailView } from '../lib/courseViewTracking';
import FeriencampBanner from './FeriencampBanner';
import { isKidsCourse } from '../lib/feriencamps';
import {
    MIN_INDEXABLE_CATEGORY_LOCATION_COURSES,
    filterCoursesForCategoryLocation,
    getCategoryLocationCopy,
    getCategoryLocationPathForCourse,
    resolveSwissCanton,
} from '../lib/categoryLocation';

// Kurse, deren Detailansicht in diesem Seitenaufruf schon gezählt wurde.
const trackedDetailViewIds = new Set();

/**
 * Optionale 1-Klick-Auswahl im Anfrageformular (z. B. Anzahl Personen).
 * Ein zweiter Klick auf die gewählte Option hebt die Auswahl wieder auf.
 */
function LeadChoicePills({ id, label, options, value, onChange }) {
    return (
        <fieldset id={id}>
            <legend className="block text-sm font-semibold text-gray-700 mb-2">{label} <span className="font-normal text-gray-500">(optional)</span></legend>
            <div className="flex flex-wrap gap-2">
                {options.map((option) => {
                    const selected = value === option.value;
                    return (
                        <button
                            key={option.value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onChange(option.value)}
                            className={`min-h-[40px] rounded-full border px-4 py-2 text-sm font-medium transition ${selected ? 'border-primary bg-primary text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-primary'}`}
                        >
                            {option.label}
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
}

const DetailView = ({ course, courses, setView, t, setSelectedTeacher, user, setUser, savedCourseIds, onToggleSaveCourse, showNotification, refreshBookings }) => {
    const [showLeadModal, setShowLeadModal] = useState(false);
    const [leadStatus, setLeadStatus] = useState('idle'); // idle, submitting, success
    const [leadResult, setLeadResult] = useState(null);
    const [leadEventId, setLeadEventId] = useState(null);
    const [leadTeamEvent, setLeadTeamEvent] = useState(false);
    // Optionale 1-Klick-Angaben: Anzahl Personen und Wunschzeitraum.
    const [leadParticipants, setLeadParticipants] = useState('');
    const [leadTimeframe, setLeadTimeframe] = useState('');
    // Hat die Person das Teamevent-Häkchen selbst angefasst? Dann wird es nie
    // mehr automatisch gesetzt. "Suggested" = sanft hervorgehoben.
    const [leadTeamEventTouched, setLeadTeamEventTouched] = useState(false);
    const [leadTeamEventSuggested, setLeadTeamEventSuggested] = useState(false);
    const [leadFieldErrors, setLeadFieldErrors] = useState({});
    const [leadSubmitError, setLeadSubmitError] = useState(null);
    // Teamevent-Häkchen nur bei passenden Kursen (siehe isTeamEventEligible).
    const showTeamEventOption = isTeamEventEligible(course);

    const [showSavePrompt, setShowSavePrompt] = useState(false);
    const [pendingExternalUrl, setPendingExternalUrl] = useState(null);

    // Ticket availability state (for platform/platform_flex with ticket_limit_30d)
    const [ticketAvailable, setTicketAvailable] = useState(true);
    const [ticketRemaining, setTicketRemaining] = useState(null);
    const [ticketPeriodEnd, setTicketPeriodEnd] = useState(null);

    // Booking attestation state (for platform/platform_flex bookings)
    const [guardianAttested, setGuardianAttested] = useState(false);
    const [bookingInProgress, setBookingInProgress] = useState(false);

    const { taxonomy, getTypeLabel, getAreaLabel } = useTaxonomy();

    const isSaved = (savedCourseIds || []).includes(course?.id);

    const openLeadInquiry = (placement = null) => {
        if (placement) trackCourseCardCta(course, placement);
        const nextEventId = createAnalyticsEventId('lead');
        setLeadEventId(nextEventId);
        setLeadStatus('idle');
        setLeadResult(null);
        setLeadTeamEvent(false);
        setLeadParticipants('');
        setLeadTimeframe('');
        setLeadTeamEventTouched(false);
        setLeadTeamEventSuggested(false);
        setLeadFieldErrors({});
        setLeadSubmitError(null);
        setShowLeadModal(true);
        trackLeadFormStart(course?.id, nextEventId);
    };

    useEffect(() => {
        if (!course?.id || course.booking_type !== 'lead') return;
        try {
            const pendingCourseId = readSession('kn_open_lead_course');
            if (pendingCourseId !== String(course.id)) return;
            removeSession('kn_open_lead_course');
            openLeadInquiry();
        } catch {
            // Session storage is an enhancement; the normal detail CTA remains.
        }
        // Only consume a card-to-lead handoff when the course changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [course?.id]);

    useEffect(() => {
        if (!showLeadModal) return undefined;
        const handleEscape = (event) => {
            if (event.key === 'Escape') {
                setShowLeadModal(false);
                setLeadStatus('idle');
                setLeadResult(null);
            }
        };
        window.addEventListener('keydown', handleEscape);
        return () => window.removeEventListener('keydown', handleEscape);
    }, [showLeadModal]);
    // Thema/Kanton-Seite dieses Kurses — nur wenn sie indexierbar ist (gleiche
    // Regel wie Sitemap/Prerender). Sonst würden Link und Breadcrumb Google auf
    // eine leere oder noindex-Seite schicken.
    const categoryLocationPath = getCategoryLocationPathForCourse(course);
    const categoryLocationLink = useMemo(() => {
        if (!categoryLocationPath) return null;
        const [, , topicSegment, locationSegment] = categoryLocationPath.split('/');
        return filterCoursesForCategoryLocation(courses || [], topicSegment, locationSegment).length
            >= MIN_INDEXABLE_CATEGORY_LOCATION_COURSES
            ? categoryLocationPath
            : null;
    }, [courses, categoryLocationPath]);

    const providerHomepageUrl = (() => {
        const rawUrl = String(course?.instructor_website_url || '').trim();
        if (!rawUrl) return null;

        const candidate = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
        try {
            const parsedUrl = new URL(candidate);
            return ['http:', 'https:'].includes(parsedUrl.protocol) && parsedUrl.hostname
                ? candidate
                : null;
        } catch {
            return null;
        }
    })();

    // Scroll to top when course changes
    useEffect(() => {
        window.scrollTo(0, 0);
    }, [course?.id]);

    // Track detail view. GA4 wie bisher einmal pro Kurs und Seitenaufruf.
    // Die Anbieter-Statistik (course_views) zählt nur echte Kursdetailseiten,
    // keine Bots, und pro Browser-Sitzung höchstens einmal je Kurs — siehe
    // src/lib/courseViewTracking.js (ein einziger sessionStorage-Eintrag
    // kn_cv_seen statt früher einem det_*-Eintrag pro Kurs).
    useEffect(() => {
        if (!course?.id) return;
        const courseKey = String(course.id);
        if (trackedDetailViewIds.has(courseKey)) return;
        trackedDetailViewIds.add(courseKey);
        trackCourseView(course);

        if (!shouldCountCourseDetailView(course.id)) return;

        supabase.from('course_views').insert({
            course_id: course.id,
            view_type: 'detail',
            viewer_id: user?.id || null,
            source: readSession('cv_source') || 'search'
        }).then(({ error }) => {
            if (error) console.warn('Detail view tracking failed:', error.message);
        });
    }, [course?.id]);

    // Load ticket availability for courses with ticket_limit_30d
    useEffect(() => {
        if (course?.ticket_limit_30d && (course.booking_type === 'platform' || course.booking_type === 'platform_flex')) {
            supabase.rpc('check_ticket_availability', { p_course_id: course.id })
                .then(({ data, error }) => {
                    if (!error && data?.[0]) {
                        setTicketAvailable(data[0].available);
                        setTicketRemaining(data[0].remaining);
                        setTicketPeriodEnd(data[0].period_end);
                    }
                });
        } else {
            setTicketAvailable(true);
            setTicketRemaining(null);
            setTicketPeriodEnd(null);
        }
    }, [course?.id, course?.ticket_limit_30d, course?.booking_type]);

    // Build category breadcrumb path from all_categories (primary) with flat-field fallback
    const getCategoryBreadcrumb = () => {
        if (!course) return [];
        const crumbs = [];
        const lang = 'de';

        // Prefer primary category from all_categories (sourced from taxonomy view)
        const primary = Array.isArray(course.all_categories)
            ? course.all_categories.find(c => c.is_primary) || course.all_categories[0]
            : null;

        if (primary) {
            const type = primary.category_type;
            const area = primary.category_area;
            const specialty = primary.category_specialty_label || primary.category_specialty;
            const focus = primary.category_focus_label || primary.category_focus;
            const hideLegacyAreaCrumb = isSyntheticCategory(primary) && !primary.category_area_label && (specialty || focus);

            if (type) crumbs.push({
                label: primary.category_type_label || getTypeLabel(type, lang),
                filter: { type },
                typeSlug: type
            });
            if (area && !hideLegacyAreaCrumb) crumbs.push({
                label: primary.category_area_label || getAreaLabel(type, area, lang),
                filter: { type, area }
            });
            if (specialty) crumbs.push({
                label: specialty,
                filter: { type, area, specialty: primary.category_specialty }
            });
            if (focus) crumbs.push({
                label: focus,
                filter: { type, area, specialty: primary.category_specialty, focus: primary.category_focus }
            });
        } else if (taxonomy) {
            // Fallback to flat fields on course
            if (course.category_type) crumbs.push({
                label: getTypeLabel(course.category_type, lang),
                filter: { type: course.category_type },
                typeSlug: course.category_type
            });
            if (course.category_type && course.category_area) crumbs.push({
                label: getAreaLabel(course.category_type, course.category_area, lang),
                filter: { type: course.category_type, area: course.category_area }
            });
            if (course.category_specialty) crumbs.push({
                label: course.category_specialty,
                filter: { type: course.category_type, area: course.category_area, specialty: course.category_specialty }
            });
            if (course.category_focus) crumbs.push({
                label: course.category_focus,
                filter: { type: course.category_type, area: course.category_area, specialty: course.category_specialty, focus: course.category_focus }
            });
        }

        return crumbs;
    };

    // getPriceLabel imported from '../lib/formatPrice'

    // --- SECURITY: XSS Protection & Parsing ---
    const escapeHtml = (text) => {
        if (!text) return '';
        return text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    };

    const parseInlineStyles = (text) => {
        let html = escapeHtml(text);
        html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'); 
        html = html.replace(/__(.+?)__/g, '<u>$1</u>'); 
        html = html.replace(/(^|[^*])\*(?!\*)(.+?)\*(?!\*)/g, '$1<em>$2</em>');
        return html;
    };

    // --- SEO & SCHEMA (v4.0: Critical SEO Audit Fixes) ---
    useEffect(() => {
        if (!course) return;

        const createdTags = [];

        // Titel, Description, Open Graph und JSON-LD kommen aus src/lib/courseSeo.js
        // — genau denselben reinen Funktionen, die der Build-Prerender nutzt
        // (scripts/prerender-static.mjs). Dadurch kann das erste HTML nicht von
        // den hydratisierten Werten abweichen. Canonical/og:url stammen aus dem
        // gemeinsamen Builder in courseUrl.js auf Basis der kanonischen Domain,
        // nicht aus window.location.origin.
        const seo = buildCourseSeo(course, CANONICAL_BASE_URL);
        const { canonicalUrl, description: metaDescription } = seo;

        document.title = seo.title;

        // Vom Build injizierte JSON-LD-Blöcke entfernen — sie werden gleich durch
        // die (identisch berechneten) Laufzeit-Blöcke ersetzt statt dupliziert.
        document
            .querySelectorAll('script[type="application/ld+json"][data-prerender-jsonld]')
            .forEach(tag => tag.remove());

        let metaDescTag = document.querySelector('meta[name="description"]');
        if (!metaDescTag) {
            metaDescTag = document.createElement('meta');
            metaDescTag.name = 'description';
            document.head.appendChild(metaDescTag);
            createdTags.push(metaDescTag);
        }
        metaDescTag.content = metaDescription;

        // --- FIX 2: Canonical Link Tag (HTML) ---
        let canonicalTag = document.querySelector('link[rel="canonical"]');
        if (!canonicalTag) {
            canonicalTag = document.createElement('link');
            canonicalTag.rel = 'canonical';
            document.head.appendChild(canonicalTag);
            createdTags.push(canonicalTag);
        }
        canonicalTag.href = canonicalUrl;

        // Clean up stale hreflang tags from other pages
        document.querySelectorAll('link[rel="alternate"][hreflang]').forEach(tag => tag.remove());

        // --- Robots ---
        let robotsTag = document.querySelector('meta[name="robots"]');
        if (!robotsTag) {
            robotsTag = document.createElement('meta');
            robotsTag.name = 'robots';
            document.head.appendChild(robotsTag);
            createdTags.push(robotsTag);
        }
        robotsTag.content = getRobotsPolicy();

        // --- FIX 3: Open Graph Tags (Social Sharing) ---
        const ogTags = {
            'og:title': seo.ogTitle,
            'og:description': seo.ogDescription,
            'og:url': seo.ogUrl,
            'og:image': seo.ogImage,
            'og:type': seo.ogType,
            'og:locale': 'de_CH',
            'og:site_name': 'KursNavi',
            'twitter:card': 'summary_large_image',
            'twitter:title': seo.ogTitle,
            'twitter:description': seo.ogDescription,
            'twitter:image': seo.ogImage
        };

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

        // --- Strukturierte Daten ---
        // Course (immer), EducationEvent (nur bei laufendem/zukünftigem Termin
        // mit konkretem startDate) und BreadcrumbList bleiben bewusst DREI
        // getrennte Schemas — der frühere Course/EducationEvent-Hybrid wurde
        // behoben und darf nicht wieder zusammengeführt werden. Die Berechnung
        // liegt in src/lib/courseSeo.js, damit sie im Build-Prerender identisch
        // läuft.
        const schemaScripts = buildCourseJsonLdList(course, CANONICAL_BASE_URL, { categoryLocationPath: categoryLocationLink }).map(schema => {
            const tag = document.createElement('script');
            tag.type = 'application/ld+json';
            tag.text = JSON.stringify(schema);
            document.head.appendChild(tag);
            return tag;
        });

        return () => {
            createdTags.forEach(tag => { if (tag.parentNode) tag.parentNode.removeChild(tag); });
            schemaScripts.forEach(tag => { if (tag.parentNode) tag.parentNode.removeChild(tag); });
        }
    }, [course, categoryLocationLink]);
    
    // Termin-Logik liegt gemeinsam in src/lib/eventDates.js — dieselbe Regel
    // gilt fuer JSON-LD, Empfehlungen und die Buchungs-Endpunkte.

    // --- SMART BOOKING HANDLER ---
    const handleBookingAction = async (courseEvent = null) => {
        const type = effectiveBookingType || 'platform';

        if (type === 'lead') {
            openLeadInquiry('detail_primary');
            return;
        }

        trackBookingStart(course, createAnalyticsEventId('booking'));

        // Booking attestation required for platform/platform_flex
        if (!guardianAttested) {
            showNotification && showNotification('Bitte bestätige die Buchungsbestätigung, um fortzufahren.');
            return;
        }

        // For platform: event is required
        if (type === 'platform' && !courseEvent) return;

        // For platform_flex: no event needed, but check ticket availability
        if (type === 'platform_flex' && !ticketAvailable) {
            showNotification && showNotification('Dieses Angebot ist derzeit ausgebucht. Bitte später erneut versuchen.');
            return;
        }

        if (!user) {
            writeStored('pendingCourseId', course.id);
            if (courseEvent?.id) writeStored('pendingEventId', courseEvent.id);
            writeStored('postLoginRedirectPath', `${window.location.pathname}${window.location.search}`);
            setView('login');
            return;
        }

        if (bookingInProgress) return;
        setBookingInProgress(true);

        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) {
                throw new Error('Nicht authentifiziert. Bitte erneut anmelden.');
            }

            const authHeaders = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`
            };
            const bookingBody = {
                courseId: course.id,
                courseImage: course.image_url,
                eventId: courseEvent?.id || null,
                guardianAttestation: guardianAttested
            };

            // Try create-checkout-session first (handles credit check server-side)
            const response = await fetch('/api/create-checkout-session', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify(bookingBody)
            });
            const data = await response.json();

            // Server says free booking or full credit is available — book directly
            if (data.free_booking || data.full_credit_available) {
                const creditResponse = await fetch('/api/book-with-credit', {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify(bookingBody)
                });
                const creditData = await creditResponse.json();
                if (!creditResponse.ok) throw new Error(creditData.error || 'Buchung fehlgeschlagen');

                showNotification && showNotification(data.free_booking
                    ? 'Buchung erfolgreich! Dieser Kurs ist kostenlos.'
                    : 'Buchung erfolgreich! Bezahlt mit deinem Guthaben.');
                trackPurchase(course, creditData.booking_id || creditData.id, data.free_booking ? 0 : (course.base_price || 0));

                if (typeof refreshBookings === 'function' && user?.id) {
                    await refreshBookings(user.id);
                }

                // Refresh credit balance from DB
                if (setUser && user?.id) {
                    try {
                        const { data: freshProfile } = await supabase
                            .from('profiles')
                            .select('credit_balance_cents')
                            .eq('id', user.id)
                            .single();
                        if (freshProfile) {
                            setUser(prev => prev ? { ...prev, credit_balance_cents: freshProfile.credit_balance_cents || 0 } : prev);
                        }
                    } catch (e) {
                        console.warn('Credit balance refresh after booking failed:', e);
                    }
                }

                window.history.replaceState({}, document.title, '/dashboard');
                setView('dashboard');
                return;
            }

            if (data.error) throw new Error(data.error);
            window.location.href = data.url;
        } catch (error) {
            console.warn("Checkout error:", error);
            showNotification && showNotification(error.message || 'Ein Fehler ist aufgetreten', 'error');
        } finally {
            setBookingInProgress(false);
        }
    };

    const handleLeadSubmit = async (e) => {
        e.preventDefault();
        if (leadStatus === 'submitting') return;
        const form = e.target;
        const fd = new FormData(form);
        const eventId = leadEventId || createAnalyticsEventId('lead');
        const formValues = {
            name: fd.get('name'),
            email: fd.get('email'),
            teamEvent: showTeamEventOption && leadTeamEvent,
            groupSize: fd.get('groupSize'),
        };

        // Eigene Prüfung statt Browser-Blasen: verständliche Texte direkt am
        // Feld, auf dem Handy gut lesbar, und jeder Fehler wird gezählt.
        const errors = validateLeadForm(formValues);
        setLeadFieldErrors(errors);
        setLeadSubmitError(null);
        const invalidFields = Object.keys(errors);
        if (invalidFields.length > 0) {
            invalidFields.forEach((field) => {
                trackLeadFormError(course.id, { field, errorType: errors[field].type, eventId });
            });
            const fieldIds = { name: 'lead-name', email: 'lead-email', groupSize: 'lead-group-size' };
            form.querySelector(`#${fieldIds[invalidFields[0]]}`)?.focus();
            return;
        }

        setLeadStatus('submitting');
        const consentAwareAttribution = getLeadAttribution();
        let responseStatus = 0;
        try {
            const resp = await fetch('/api/send-lead', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    courseId: course.id,
                    name: formValues.name,
                    email: String(formValues.email || '').trim(),
                    message: String(fd.get('message') || '').trim(),
                    ...buildLeadIntentFields(formValues),
                    ...buildLeadDetailFields({ participants: leadParticipants, timeframe: leadTimeframe }),
                    eventId,
                    _company: fd.get('_company') || '',
                    ...consentAwareAttribution,
                })
            });
            responseStatus = resp.status;
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || 'Anfrage konnte nicht gesendet werden.');
            setLeadStatus('success');
            setLeadResult({
                id: data.lead_id || data.leadId || data.id || null,
                responseDeadline: data.expected_response_by || data.response_deadline || data.responseDeadline || null,
                confirmationEmailSent: data.confirmation_email_sent !== false,
            });
            const confirmedEventId = data.event_id || eventId;
            trackLeadSubmitted(course.id, confirmedEventId);
            // Delivery remains a separate quality signal; the lead conversion
            // is recorded once the API has accepted the lead.
            if (data.delivery_status === 'delivered') {
                trackLeadDelivered(course.id, confirmedEventId);
            }

            // Keep only a non-sensitive reference and response deadline in the
            // URL so the confirmation remains available after a reload.
            window.history.replaceState(
                { view: 'lead-confirmation' },
                document.title,
                buildLeadConfirmationPath({
                    reference: data.lead_id || data.leadId || data.id,
                    responseDeadline: data.expected_response_by || data.response_deadline || data.responseDeadline,
                })
            );
            if (typeof setView === 'function') setView('lead-confirmation');
        } catch (err) {
            console.error('Lead submit error:', err);
            setLeadStatus('idle');
            trackLeadFormError(course.id, { field: 'form', errorType: leadServerErrorType(responseStatus), eventId });
            // Im offenen Formular sichtbar statt nur als Hinweis hinter dem Dialog.
            setLeadSubmitError(responseStatus
                ? (err.message || 'Anfrage konnte nicht gesendet werden. Bitte versuche es erneut.')
                : 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.');
        }
    };

    // Fix 2: Safety Guard (Render Check)
    if (!course) {
        return <div className="flex justify-center items-center min-h-[60vh]"><Loader className="w-8 h-8 text-primary animate-spin"/></div>;
    }

    // --- DATA PREPARATION ---
    let rawEvents = [];
    if (course.course_events && course.course_events.length > 0) {
        rawEvents = course.course_events;
    } else if (course.start_date) {
        rawEvents = [{
            id: null, 
            start_date: course.start_date,
            location: course.address || course.canton || '',
            canton: course.canton,
            schedule_description: '',
            max_participants: 0,
            bookings: [] 
        }];
    }

    // Filter out cancelled events and hide past fixed dates from learners
    const activeEvents = rawEvents.filter(ev => !ev.cancelled_at);
    // Hide past events from the public view for all booking types.
    // Uses end_date when available so a running multi-day course stays visible.
    const visibleEvents = activeEvents.filter(ev => isRelevantEvent(ev));

    const displayEvents = visibleEvents.map(ev => {
        let bookedCount = 0;
        if (Array.isArray(ev.bookings)) {
            if (ev.bookings[0] && typeof ev.bookings[0].count === 'number') {
                bookedCount = ev.bookings[0].count; 
            } else {
                bookedCount = ev.bookings.length; 
            }
        } else if (typeof ev.bookings === 'object' && ev.bookings !== null && typeof ev.bookings.count === 'number') {
            bookedCount = ev.bookings.count; 
        } else if (typeof ev.bookings === 'number') {
            bookedCount = ev.bookings; 
        }

        const max = ev.max_participants || 0; 
        const isUnlimited = max === 0;
        const spotsLeft = isUnlimited ? null : (max - bookedCount);
        const isFull = !isUnlimited && spotsLeft <= 0;

        return { ...ev, spotsLeft, isFull, isUnlimited };
    }).sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

    const hasEvents = displayEvents.length > 0;
    // Show "past event" fallback when all events are done (applies to platform + lead).
    // platform_flex uses flexible scheduling without fixed dates, so no fallback needed there.
    const isPastEventFallback = !hasEvents && activeEvents.length > 0 && course.booking_type !== 'platform_flex';
    const effectiveBookingType = isPastEventFallback ? 'lead' : course.booking_type;

    // --- RENDER HELPERS ---
    const renderDescription = (text) => {
        if (!text) return <p>{t.lbl_no_description}</p>;
        
        const lines = text.split('\n');
        const out = [];
        let listItems = []; 

        const flushList = () => {
            if (listItems.length > 0) {
                out.push(
                    <ul key={`ul-${out.length}`} className="list-disc pl-5 space-y-1 mb-4">
                        {listItems}
                    </ul>
                );
                listItems = [];
            }
        };

        lines.forEach((line, index) => {
            const content = line.trim();

            if (content.startsWith('- ') || content.startsWith('* ')) {
                const itemText = content.replace(/^[-*]\s/, '');
                listItems.push(
                    <li key={`li-${index}`} dangerouslySetInnerHTML={{ __html: parseInlineStyles(itemText) }} />
                );
                return; 
            }

            flushList();

            if (!content) {
                out.push(<br key={`br-${index}`} />);
                return;
            }

            if (content.startsWith('## ')) {
                out.push(<h2 key={`h2-${index}`} className="text-2xl font-bold text-dark mt-6 mb-2">{content.replace(/^##\s/, '')}</h2>);
                return;
            }
            if (content.startsWith('### ')) {
                out.push(<h3 key={`h3-${index}`} className="text-xl font-bold text-dark mt-4 mb-2">{content.replace(/^###\s/, '')}</h3>);
                return;
            }

            out.push(
                <p key={`p-${index}`} className="mb-2" dangerouslySetInnerHTML={{ __html: parseInlineStyles(content) }} />
            );
        });

        flushList(); 
        return out;
    };

    // --- EMPFEHLUNGSLOGIK ---
    // Ähnliche Kurse: segmentbasiert, ohne Paket-Logik im Frontend.
    // Logik ausgelagert in src/lib/courseRecommendations.js
    const currentPrimaryCat = Array.isArray(course.all_categories) && (course.all_categories.find(c => c.is_primary) || course.all_categories[0]);
    const isKinderCourse = (currentPrimaryCat?.category_type || course.category_type) === 'kinder';
    // Berufs-Kurse (IT, KI, Management …): dezenter Hinweis auf Live-Praxiskurse.
    const isProfessionalCourse = ['professionell', 'beruflich'].includes(currentPrimaryCat?.category_type || course.category_type);
    const relatedCourses = getRelatedCourses(course, courses, { maxResults: 4 });

    const fallbackImage = DEFAULT_COURSE_IMAGE;

    const chooseLeadParticipants = (value) => {
        const next = leadParticipants === value ? '' : value;
        setLeadParticipants(next);
        if (shouldSuggestTeamEvent({ participants: next, teamEventOffered: showTeamEventOption, teamEventTouched: leadTeamEventTouched })) {
            setLeadTeamEvent(true);
            setLeadTeamEventSuggested(true);
        } else if (leadTeamEventSuggested && !leadTeamEventTouched) {
            // Vorschlag zurücknehmen, wenn die Person doch weniger als 5 wählt.
            setLeadTeamEvent(false);
            setLeadTeamEventSuggested(false);
        }
    };

    const closeLeadModal = () => {
        setShowLeadModal(false);
        setLeadStatus('idle');
        setLeadResult(null);
        setLeadEventId(null);
    };

    return (
    <div className={`max-w-7xl mx-auto px-4 py-8 font-sans animate-in fade-in duration-500 ${effectiveBookingType === 'lead' ? 'pb-24 lg:pb-8' : ''}`}>
        <button onClick={() => {
            if (window.history.length > 1) {
                window.history.back();
            } else {
                window.history.pushState({ view: 'search' }, '', '/search');
            }
        }} className="flex items-center text-gray-500 hover:text-primary mb-6 transition-colors"><ArrowLeft className="w-4 h-4 mr-2"/> Zurück zur Suche</button>

        {/* Preview Banner for Draft courses (only visible to owner) */}
        {user?.id && String(course.user_id) === String(user.id) && course.status === 'draft' && (
            <div className="bg-yellow-100 border border-yellow-300 text-yellow-800 px-4 py-3 rounded-xl mb-6 flex items-center">
                <AlertCircle className="w-5 h-5 mr-3 shrink-0" />
                <span className="font-medium">Vorschau – dieser Kurs ist nicht öffentlich sichtbar.</span>
            </div>
        )}

        {/* Mobile-Reihenfolge (order-*): Titel, dann Bild/Preis/Buchung, dann Beschreibung.
            Ab lg setzen col-start/row-start das gewohnte Desktop-Layout wieder her. */}
        <div className="grid grid-cols-1 lg:grid-cols-3 lg:grid-rows-[auto_1fr] gap-8">
            {/* Kurstitel als eigenes Grid-Element: auf Mobile steht er dadurch vor Bild und
                Preisbox, auf Desktop bleibt er an gewohnter Stelle oben in der linken Spalte. */}
            <div className="order-1 lg:order-none lg:col-span-2 lg:col-start-1 lg:row-start-1 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <h1 className="text-3xl font-bold font-heading text-dark break-words hyphens-auto">{course.title}</h1>
                {course.is_pro && (
                    <span className="bg-blue-50 text-blue-700 px-3 py-1 rounded-full text-xs font-bold flex items-center self-start md:self-auto shrink-0 border border-blue-100">
                        <CheckCircle className="w-3 h-3 mr-1" /> {t.lbl_professional_filter || 'Verifiziert'}
                    </span>
                )}
            </div>

            <div className="order-3 lg:order-none lg:col-span-2 lg:col-start-1 lg:row-start-2 space-y-8">
                {isProfessionalCourse && <LivePraxisHintBanner />}
                <div className="bg-white p-8 rounded-2xl shadow-sm border border-gray-100">
                    <div className="prose max-w-none text-gray-600 custom-rich-text">
                        <h3 className="text-xl font-bold text-dark mb-4">{t.lbl_description}</h3>
                        {renderDescription(course.description)}

                        {course.objectives && course.objectives.length > 0 && (
                            <>
                                <h3 className="text-xl font-bold text-dark mb-4">{t.lbl_learn_goals}</h3>
                                <ul className="list-disc pl-5 space-y-2 mb-8">
                                    {course.objectives.map((obj, i) => <li key={i}>{obj}</li>)}
                                </ul>
                            </>
                        )}
                        
                        {course.prerequisites && (
                            <div className="bg-orange-50 p-4 rounded-xl border border-orange-100 text-sm text-orange-900 flex items-start gap-3">
                                <Info className="w-5 h-5 shrink-0 mt-0.5" />
                                <div>
                                    <span className="font-bold block mb-1">{t.lbl_prereq}</span>
                                    {course.prerequisites}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <div className="order-2 lg:order-none lg:col-span-1 lg:col-start-3 lg:row-start-1 lg:row-span-2 space-y-6">
                <div className="w-full aspect-video bg-gray-100 rounded-2xl overflow-hidden shadow-lg relative group">
                    <img
                        src={course.image_url || fallbackImage}
                        alt={`${course.title} in ${course.canton || 'Schweiz'}`}
                        loading="eager"
                        fetchPriority="high"
                        decoding="async"
                        width="600"
                        height="338"
                        className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                    />
                </div>
                <div className="bg-white p-6 rounded-2xl shadow-lg border border-gray-100 sticky top-24">
                    <div className="text-3xl font-bold text-primary font-heading mb-1">{getPriceLabel(course)}</div>
                    <p className="text-gray-400 text-xs mb-4">
                        {(effectiveBookingType === 'platform' || effectiveBookingType === 'platform_flex')
                            ? (Number(course.price) === 0 ? (course.free_reason || '') : 'pro Person inkl. MwSt.')
                            : (Number(course.price) > 0 ? 'Unverbindliche Preisangabe' : '')}
                    </p>

                    {effectiveBookingType === 'lead' && (
                        <div data-testid="lead-cta-summary" className="mb-5 rounded-2xl border-2 border-primary/20 bg-orange-50 p-4 shadow-sm">
                            <div className="flex items-start gap-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-primary shadow-sm">
                                    <Mail className="w-4 h-4" aria-hidden="true" />
                                </div>
                                <div className="min-w-0">
                                    <p className="font-bold text-dark">Kurs unverbindlich anfragen</p>
                                    <p className="mt-1 text-xs leading-relaxed text-gray-600">
                                        Schreib direkt an {course.instructor_name || 'den Anbieter'} und kläre Termin, Inhalt oder Verfügbarkeit.
                                    </p>
                                </div>
                            </div>
                            <ul className="mt-3 space-y-1.5 text-xs text-gray-700">
                                <li className="flex items-center gap-2"><CheckCircle className="w-3.5 h-3.5 shrink-0 text-green-600" aria-hidden="true" /> Keine Zahlung über KursNavi</li>
                                <li className="flex items-center gap-2"><CheckCircle className="w-3.5 h-3.5 shrink-0 text-green-600" aria-hidden="true" /> Antwort direkt vom Anbieter</li>
                                {course.instructor_verified && (
                                    <li className="flex items-center gap-2"><Shield className="w-3.5 h-3.5 shrink-0 text-green-600" aria-hidden="true" /> Anbieter verifiziert</li>
                                )}
                            </ul>
                            <button
                                type="button"
                                data-testid="lead-inquiry-cta"
                                onClick={() => handleBookingAction()}
                                className="mt-4 w-full rounded-xl bg-primary py-3.5 text-base font-bold text-white shadow-md transition hover:bg-orange-700 hover:shadow-lg active:scale-[.99] focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                            >
                                <Mail className="mr-2 inline-block h-5 w-5" aria-hidden="true" /> Kurs unverbindlich anfragen
                            </button>
                        </div>
                    )}

                    <div className="border-t border-gray-100 pt-4 mb-4 space-y-3">
                        <button
                            data-testid="instructor-profile-btn"
                            onClick={async (e) => {
                                const openInNewTab = e.ctrlKey || e.metaKey || e.shiftKey;
                                const newTab = openInNewTab ? window.open('', '_blank') : null;
                                const { data } = await supabase.from('public_teacher_profiles').select('*').eq('id', course.user_id).single();
                                if (!data) { newTab?.close(); return; }
                                // Jeder Anbieter mit Slug hat eine Profilseite unter /anbieter/…
                                // (Basic ohne externe Links, bezahlte Pakete mit Links).
                                const hasPublicProfile = Boolean(data.slug);
                                if (hasPublicProfile && newTab) {
                                    newTab.location.href = `/anbieter/${data.slug}`;
                                } else {
                                    newTab?.close();
                                    if (hasPublicProfile) {
                                        window.history.pushState({}, '', `/anbieter/${data.slug}`);
                                        setView('provider-profile');
                                    } else {
                                        const profileUrlPart = data.slug || (data.full_name || 'anbieter')
                                            .toLowerCase()
                                            .replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
                                            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
                                        window.history.pushState({}, '', `/profil/${profileUrlPart}`);
                                        setSelectedTeacher(data);
                                        setView('teacher-profile');
                                    }
                                    window.scrollTo(0, 0);
                                }
                            }}
                            className="flex items-center text-gray-700 hover:text-primary transition-colors w-full group"
                        >
                            <User className="w-5 h-5 mr-3 text-gray-400 shrink-0"/>
                            <span className="font-medium group-hover:underline">{course.instructor_name}</span>
                        </button>
                        {course.is_prio && providerHomepageUrl && (
                            <a
                                data-testid="prio-course-homepage-link"
                                href={providerHomepageUrl}
                                target="_blank"
                                rel={course.instructor_homepage_link_rel || 'nofollow noopener'}
                                onClick={() => trackOutboundClick({ providerSlug: course.instructor_slug, linkUrl: providerHomepageUrl, placement: 'course_detail' })}
                                className="flex items-center text-primary hover:text-orange-700 transition-colors group"
                            >
                                <ExternalLink className="w-5 h-5 mr-3 text-primary shrink-0" />
                                <span className="font-medium group-hover:underline">Zur Anbieterhomepage</span>
                            </a>
                        )}
                        {(() => {
                            const presenceEvents = Array.isArray(course.course_events)
                                ? course.course_events.filter(ev =>
                                    ev.start_date && ev.canton &&
                                    ev.canton !== 'Online' && ev.canton !== 'Ausland')
                                : [];
                            const presenceLocs = Array.isArray(course.course_locations)
                                ? course.course_locations
                                    .filter(l => l.location_type === 'presence')
                                    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
                                : [];

                            let locationText;
                            if (presenceEvents.length > 0) {
                                // Events are authoritative when concrete dates exist.
                                locationText = formatPublicLocations(presenceEvents);
                            } else if (!Array.isArray(course.course_events) || course.course_events.length === 0) {
                                // Fixed locations use the same public city-only format.
                                locationText = formatPublicLocations(presenceLocs);
                            }
                            // Final fallback to courses-table fields
                            if (!locationText) {
                                locationText = formatPublicLocation({
                                    city: course.city,
                                    canton: course.canton,
                                    location: course.address
                                });
                            }
                            if (!locationText) return null;
                            return (
                                <div className="flex items-center text-gray-700">
                                    <MapPin className="w-5 h-5 mr-3 text-gray-400 shrink-0"/>
                                    <span>{locationText}</span>
                                </div>
                            );
                        })()}
                        {course.session_length && (
                            <div className="flex items-center text-gray-700">
                                <Clock className="w-5 h-5 mr-3 text-gray-400 shrink-0"/>
                                <span>{course.session_count ? `${course.session_count}x ` : ''}{course.session_length}</span>
                            </div>
                        )}
                        {course.min_age && (
                            <div className="flex items-center text-gray-700">
                                <Info className="w-5 h-5 mr-3 text-gray-400 shrink-0"/>
                                <span>Ab {course.min_age} Jahren</span>
                            </div>
                        )}
                        {getCategoryBreadcrumb().length > 0 && (() => {
                            const crumbs = getCategoryBreadcrumb();
                            const firstCrumb = crumbs[0];
                            const segConfig = firstCrumb?.typeSlug ? SEGMENT_CONFIG[firstCrumb.typeSlug] : null;
                            const SegIcon = segConfig?.icon;
                            // Skip Level 1 in the text chain (it's now the row icon)
                            const textCrumbs = SegIcon ? crumbs.slice(1) : crumbs;
                            return (
                            <div className="flex items-start text-gray-700">
                                {SegIcon ? (
                                    <a
                                        href={`/search?${new URLSearchParams(firstCrumb.filter).toString()}`}
                                        onClick={(e) => {
                                            if (e.ctrlKey || e.metaKey) return;
                                            e.preventDefault();
                                            const params = new URLSearchParams(firstCrumb.filter).toString();
                                            window.history.pushState({ view: 'search', ...firstCrumb.filter }, '', `/search?${params}`);
                                            window.dispatchEvent(new PopStateEvent('popstate'));
                                        }}
                                        title={firstCrumb.label}
                                        className={`inline-flex items-center justify-center w-5 h-5 rounded-full ${segConfig.bgSolid} hover:opacity-80 transition-opacity mr-3 shrink-0 mt-0.5`}
                                    >
                                        <SegIcon className="w-3 h-3 text-white" />
                                    </a>
                                ) : (
                                    <span className="w-5 h-5 mr-3 text-gray-400 shrink-0 flex items-center justify-center">📚</span>
                                )}
                                <div className="flex flex-wrap items-center gap-1">
                                    {textCrumbs.map((crumb, idx, arr) => (
                                        <span key={idx} className="flex items-center">
                                            <a
                                                href={`/search?${new URLSearchParams(crumb.filter).toString()}`}
                                                onClick={(e) => {
                                                    if (e.ctrlKey || e.metaKey) return;
                                                    e.preventDefault();
                                                    const params = new URLSearchParams(crumb.filter).toString();
                                                    window.history.pushState({ view: 'search', ...crumb.filter }, '', `/search?${params}`);
                                                    window.dispatchEvent(new PopStateEvent('popstate'));
                                                }}
                                                className="hover:text-primary hover:underline transition-colors"
                                            >
                                                {crumb.label}
                                            </a>
                                            {idx < arr.length - 1 && (
                                                <ChevronRight className="w-3 h-3 mx-1 text-gray-400" />
                                            )}
                                        </span>
                                    ))}
                                </div>
                            </div>
                            );
                        })()}
                    </div>

                    {/* Interner Link auf die lokale Thema/Kanton-Seite (nur wenn indexierbar). */}
                    {categoryLocationLink && (() => {
                        const topicSegment = categoryLocationLink.split('/')[2];
                        const cantonLabel = resolveSwissCanton(course.canton)?.label || course.canton;
                        const copy = getCategoryLocationCopy(topicSegment);
                        const primaryCategory = Array.isArray(course.all_categories)
                            ? course.all_categories.find(c => c.is_primary) || course.all_categories[0]
                            : null;
                        const linkText = copy
                            ? `Alle ${copy.linkLabel} in ${cantonLabel}`
                            : `Weitere ${primaryCategory?.category_area_label || 'passende'} Kurse in ${cantonLabel}`;
                        return (
                            <a
                                href={categoryLocationLink}
                                data-testid="course-category-location-link"
                                onClick={(e) => {
                                    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                                    e.preventDefault();
                                    window.history.pushState({ view: 'category-location' }, '', categoryLocationLink);
                                }}
                                className="mb-6 flex items-center text-sm font-medium text-primary hover:text-orange-700 hover:underline"
                            >
                                <MapPin className="w-4 h-4 mr-2 shrink-0" aria-hidden="true" />
                                {linkText}
                            </a>
                        );
                    })()}

                    {/* Dezenter Hinweis auf /feriencamps bei Kinder- und Jugendkursen. */}
                    {isKidsCourse(course) && <FeriencampBanner compact className="mb-6" />}

                    {/* Standortkarte: steht bewusst direkt unter der Ortsangabe
                        in der Faktenliste. Lädt sich selbst erst, wenn sie in
                        den sichtbaren Bereich scrollt, und erscheint gar nicht
                        bei Onlinekursen oder ohne zuordenbaren Ort. */}
                    <CourseLocationMap course={course} />

                    <button
                        type="button"
                        onClick={() => onToggleSaveCourse && onToggleSaveCourse(course)}
                        className={`w-full font-bold py-3 rounded-lg transition shadow-sm flex items-center justify-center mb-6
                            ${isSaved ? 'bg-green-100 text-green-800 border border-green-200' : 'bg-white border border-gray-200 text-dark hover:border-primary/40 hover:bg-orange-50'}`}
                    >
                        {isSaved ? <BookmarkCheck className="w-4 h-4 mr-2" /> : <Bookmark className="w-4 h-4 mr-2" />}
                        {isSaved ? 'Gemerkt' : 'Kurs merken'}
                    </button>

                    {/* Provider cannot book courses (not shown for lead/inquiry courses) */}
                    {user?.role === 'teacher' && effectiveBookingType !== 'lead' ? (
                        <div className="mb-4 p-4 rounded-lg border border-amber-200 bg-amber-50 text-center">
                            <Info className="w-5 h-5 text-amber-600 mx-auto mb-2" />
                            <p className="text-sm font-medium text-amber-800">Als Kursanbieter kannst du keine Kurse buchen.</p>
                            <p className="text-xs text-amber-600 mt-1">Melde dich mit einem Teilnehmer-Konto an, um Kurse zu buchen.</p>
                        </div>
                    ) : (<>
                    {/* Booking attestation checkbox for event-based bookings */}
                    {effectiveBookingType === 'platform' && (
                        <div className="mb-4 p-3 rounded-lg border border-gray-200 bg-gray-50">
                            <label className="flex items-start cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={guardianAttested}
                                    onChange={(e) => setGuardianAttested(e.target.checked)}
                                    className="mt-0.5 mr-2.5 accent-primary shrink-0"
                                />
                                <span className="text-xs text-gray-700 leading-relaxed">
                                    {isKinderCourse
                                        ? 'Ich bestätige, dass ich mindestens 18 Jahre alt bin, diese Buchung als erziehungsberechtigte Person vornehme und als buchende Person Vertragspartner/in sowie zahlungspflichtig bin.'
                                        : 'Ich bestätige, dass ich mindestens 18 Jahre alt bin und diese Buchung für mich selbst oder mit Einverständnis der teilnehmenden Person vornehme. Mir ist bewusst, dass ich als buchende Person Vertragspartner/in und zahlungspflichtig bin.'}
                                </span>
                            </label>
                            {isKinderCourse && (
                                <p className="text-xs text-amber-700 mt-2 pl-5 font-medium">
                                    Hinweis: Dieser Kurs richtet sich an Minderjährige. Die Buchung muss durch eine erziehungsberechtigte Person erfolgen.
                                </p>
                            )}
                        </div>
                    )}

                    {hasEvents ? (
                        <>
                            <h3 className="font-bold text-dark mb-3 flex items-center"><Calendar className="w-4 h-4 mr-2"/> Termine</h3>
                            {effectiveBookingType === 'lead' ? (
                                <>
                                <div className="mb-4">
                                    {displayEvents.map((ev, i) => {
                                        const startStr = ev.start_date ? new Date(ev.start_date).toLocaleDateString('de-CH') : '';
                                        const endStr = ev.end_date ? new Date(ev.end_date).toLocaleDateString('de-CH') : '';
                                        const dateLabel = startStr
                                            ? (endStr && endStr !== startStr ? `${startStr} – ${endStr}` : startStr)
                                            : 'Termin nach Absprache';
                                        const locationLabel = formatPublicLocation(ev);
                                        const secondLine = [ev.schedule_description, locationLabel].filter(Boolean).join(' · ');
                                        return (
                                            <div key={i} className="py-2 border-b border-gray-100 last:border-0 text-sm">
                                                <span className="font-medium text-dark">{dateLabel}</span>
                                                {secondLine && <div className="text-gray-500 mt-0.5">{secondLine}</div>}
                                            </div>
                                        );
                                    })}
                                </div>
                                </>
                            ) : (
                                <div className="space-y-3 mb-6 max-h-96 overflow-y-auto pr-1 custom-scrollbar">
                                    {displayEvents.map((ev, i) => (
                                        <div key={i} className={`p-4 rounded-xl border transition ${ev.isFull ? 'bg-gray-50 border-gray-200 opacity-60' : 'bg-white border-gray-200 hover:border-primary/30 hover:shadow-md'}`}>
                                            <div className="flex justify-between items-start mb-3">
                                                <div>
                                                    <div className="font-bold text-dark">
                                                        {ev.start_date ? new Date(ev.start_date).toLocaleDateString('de-CH') : 'Termin nach Absprache'}
                                                    </div>
                                                    {ev.schedule_description && <div className="text-xs text-gray-500 mt-1">{ev.schedule_description}</div>}
                                                </div>
                                                {effectiveBookingType === 'platform' && (
                                                    ev.isUnlimited
                                                    ? <span className="text-[10px] font-bold bg-gray-100 text-gray-700 px-2 py-1 rounded">Unbegrenzt</span>
                                                    : ev.isFull
                                                        ? <span className="text-[10px] font-bold bg-red-100 text-red-600 px-2 py-1 rounded">VOLL</span>
                                                        : <span className="text-[10px] font-bold bg-green-100 text-green-700 px-2 py-1 rounded">{ev.spotsLeft} frei</span>
                                                )}
                                            </div>
                                            {!user ? (
                                                <div className="w-full">
                                                    <button
                                                        onClick={() => {
                                                            writeStored('pendingCourseId', course.id);
                                                            if (ev?.id) writeStored('pendingEventId', ev.id);
                                                            writeStored('postLoginRedirectPath', `${window.location.pathname}${window.location.search}`);
                                                            setView('login');
                                                        }}
                                                        className="w-full py-2.5 rounded-lg font-bold text-sm transition flex items-center justify-center bg-primary text-white hover:bg-orange-600 shadow-sm hover:shadow active:scale-95"
                                                    >
                                                        <LogIn className="w-4 h-4 mr-2" />
                                                        Anmelden & buchen
                                                    </button>
                                                    <p className="text-[11px] text-gray-500 text-center mt-1.5">Zum Buchen ist ein Konto erforderlich</p>
                                                </div>
                                            ) : (
                                                <button
                                                    onClick={() => !ev.isFull && !bookingInProgress && handleBookingAction(ev)}
                                                    disabled={(ev.isFull && effectiveBookingType === 'platform') || !guardianAttested || bookingInProgress}
                                                    className={`w-full py-2.5 rounded-lg font-bold text-sm transition flex items-center justify-center
                                                        ${(ev.isFull && effectiveBookingType === 'platform') || !guardianAttested || bookingInProgress
                                                            ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                                                            : 'bg-primary text-white hover:bg-orange-600 shadow-sm hover:shadow active:scale-95'}`}
                                                >
                                                    {bookingInProgress ? (
                                                        <><div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-2"></div> Wird gebucht...</>
                                                    ) : (
                                                        <>{(ev.isFull && effectiveBookingType === 'platform') ? 'Ausgebucht' : (t.btn_book || 'Jetzt Buchen')}</>
                                                    )}
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="bg-gray-50 rounded-xl p-5 border border-gray-200 mb-6 text-center">
                            <Map className="w-8 h-8 text-gray-400 mx-auto mb-3" />
                            <h3 className="font-bold text-dark text-sm mb-2">
                                {isPastEventFallback ? 'Keine aktuellen Termine' : effectiveBookingType === 'platform_flex' ? 'Flexibler Termin' : 'Flexible Verfügbarkeit'}
                            </h3>
                            <p className="text-xs text-gray-500 mb-4">
                                {isPastEventFallback
                                    ? 'Alle früheren Termine sind vorbei. Sende eine Anfrage, um über neue Termine informiert zu werden.'
                                    : effectiveBookingType === 'platform_flex'
                                        ? 'Bitte vereinbare den Termin direkt mit dem Anbieter.'
                                        : 'Dieser Kurs hat keine festen Termine oder findet an flexiblen Orten statt.'}
                            </p>
                            {course.address && course.address.length > 2 && (
                                <div className="text-xs font-medium text-gray-700 bg-white p-2 rounded border border-gray-200 mb-4">
                                    {(effectiveBookingType === 'platform_flex' || isPastEventFallback) ? 'Ort: ' : 'Regionen: '}{course.address}
                                </div>
                            )}

                            {/* Ticket availability info for platform_flex */}
                            {effectiveBookingType === 'platform_flex' && course.ticket_limit_30d && (
                                <div className={`text-xs p-2 rounded border mb-4 ${ticketAvailable ? 'bg-green-50 border-green-200 text-green-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
                                    {ticketAvailable
                                        ? (ticketRemaining !== null ? `Noch ${ticketRemaining} Plätze verfügbar` : 'Plätze verfügbar')
                                        : 'Derzeit ausgebucht'}
                                    {ticketPeriodEnd && ticketAvailable && (
                                        <span className="block text-[10px] mt-1">
                                            Reset am {new Date(ticketPeriodEnd).toLocaleDateString('de-CH')}
                                        </span>
                                    )}
                                </div>
                            )}

                            {effectiveBookingType === 'platform_flex' && user && (
                                <div className="mb-4 p-3 rounded-lg border border-gray-200 bg-white text-left">
                                    <label className="flex items-start cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={guardianAttested}
                                            onChange={(e) => setGuardianAttested(e.target.checked)}
                                            className="mt-0.5 mr-2.5 accent-primary shrink-0"
                                        />
                                        <span className="text-xs text-gray-700 leading-relaxed">
                                            {isKinderCourse
                                                ? 'Ich best\u00e4tige, dass ich mindestens 18 Jahre alt bin, diese Buchung als erziehungsberechtigte Person vornehme und als buchende Person Vertragspartner/in sowie zahlungspflichtig bin.'
                                                : 'Ich best\u00e4tige, dass ich mindestens 18 Jahre alt bin und diese Buchung f\u00fcr mich selbst oder mit Einverst\u00e4ndnis der teilnehmenden Person vornehme. Mir ist bewusst, dass ich als buchende Person Vertragspartner/in und zahlungspflichtig bin.'}
                                        </span>
                                    </label>
                                    {isKinderCourse && (
                                        <p className="text-xs text-amber-700 mt-2 pl-5 font-medium">
                                            Hinweis: Dieser Kurs richtet sich an Minderj\u00e4hrige. Die Buchung muss durch eine erziehungsberechtigte Person erfolgen.
                                        </p>
                                    )}
                                </div>
                            )}

                            {effectiveBookingType !== 'lead' && (
                                <>
                                {!user ? (
                                    <div className="w-full">
                                    <button
                                        onClick={() => {
                                            writeStored('pendingCourseId', course.id);
                                            writeStored('postLoginRedirectPath', `${window.location.pathname}${window.location.search}`);
                                            setView('login');
                                        }}
                                        className="w-full font-bold py-3 rounded-lg transition shadow-sm flex items-center justify-center bg-primary text-white hover:bg-orange-600 active:scale-95"
                                    >
                                        <LogIn className="w-4 h-4 mr-2" />
                                        Anmelden & buchen
                                    </button>
                                    <p className="text-[11px] text-gray-500 text-center mt-1.5">Zum Buchen ist ein Konto erforderlich</p>
                            {effectiveBookingType === 'platform_flex' && user && (
                                <div className="mb-4 p-3 rounded-lg border border-gray-200 bg-white text-left">
                                    <label className="flex items-start cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={guardianAttested}
                                            onChange={(e) => setGuardianAttested(e.target.checked)}
                                            className="mt-0.5 mr-2.5 accent-primary shrink-0"
                                        />
                                        <span className="text-xs text-gray-700 leading-relaxed">
                                            {isKinderCourse
                                                ? 'Ich best\u00e4tige, dass ich mindestens 18 Jahre alt bin, diese Buchung als erziehungsberechtigte Person vornehme und als buchende Person Vertragspartner/in sowie zahlungspflichtig bin.'
                                                : 'Ich best\u00e4tige, dass ich mindestens 18 Jahre alt bin und diese Buchung f\u00fcr mich selbst oder mit Einverst\u00e4ndnis der teilnehmenden Person vornehme. Mir ist bewusst, dass ich als buchende Person Vertragspartner/in und zahlungspflichtig bin.'}
                                        </span>
                                    </label>
                                    {isKinderCourse && (
                                        <p className="text-xs text-amber-700 mt-2 pl-5 font-medium">
                                            Hinweis: Dieser Kurs richtet sich an Minderj\u00e4hrige. Die Buchung muss durch eine erziehungsberechtigte Person erfolgen.
                                        </p>
                                    )}
                                </div>
                            )}

                                    </div>
                                ) : (
                                <button
                                    onClick={() => !bookingInProgress && (effectiveBookingType === 'platform_flex' || effectiveBookingType === 'lead') && handleBookingAction()}
                                    disabled={effectiveBookingType === 'platform' || (effectiveBookingType === 'platform_flex' && (!ticketAvailable || !guardianAttested)) || bookingInProgress}
                                    className={`w-full font-bold py-3 rounded-lg transition shadow-sm flex items-center justify-center
                                        ${effectiveBookingType === 'platform' || (effectiveBookingType === 'platform_flex' && (!ticketAvailable || !guardianAttested)) || bookingInProgress
                                            ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                            : 'bg-primary text-white hover:bg-orange-600'}`}
                                >
                                    {bookingInProgress ? (
                                        <><div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-2"></div> Wird gebucht...</>
                                    ) : (
                                        effectiveBookingType === 'platform'
                                            ? 'Derzeit nicht buchbar'
                                            : effectiveBookingType === 'platform_flex'
                                                ? (ticketAvailable ? `Jetzt buchen (${getPriceLabel(course)})` : 'Ausgebucht')
                                                : <><Mail className="w-4 h-4 mr-2"/> Kurs unverbindlich anfragen</>
                                    )}
                                </button>
                                )}
                                {user?.credit_balance_cents > 0 && course.price > 0 && (() => {
                                const priceCents = Math.round(Number(course.price) * 100);
                                const credit = user.credit_balance_cents;
                                if (credit >= priceCents) {
                                    return <p className="text-xs text-green-700 text-center mt-2">Mit Guthaben bezahlbar (CHF {(credit / 100).toFixed(2)} verfügbar)</p>;
                                }
                                return <p className="text-xs text-green-700 text-center mt-2">CHF {(Math.min(credit, priceCents) / 100).toFixed(2)} Guthaben wird verrechnet</p>;
                            })()}
                                </>
                            )}
                        </div>
                    )}
                    </>)}

                    {course.instructor_verified && (
                        <div className="space-y-3 text-xs text-gray-500 border-t pt-4">
                            <div className="flex items-center"><Shield className="w-4 h-4 mr-3 text-green-600"/> Verifizierter Anbieter</div>
                        </div>
                    )}
                </div>
            </div>
        </div>

        {relatedCourses.length > 0 && (
            <div className="mt-16 pt-10 border-t border-gray-200">
                <h2 className="text-2xl font-bold font-heading text-dark mb-2">Ähnliche Kurse</h2>
                <p className="text-gray-500 mb-6">Entdecke weitere Kurse, die thematisch oder regional zu diesem Angebot passen.</p>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {relatedCourses.map(rel => (
                         <a key={rel.id}
                              href={buildCoursePath(rel)}
                              onClick={(e) => {
                                  if (e.ctrlKey || e.metaKey) return;
                                  e.preventDefault();
                                  window.location.href = buildCoursePath(rel);
                              }}
                              className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden hover:shadow-md cursor-pointer group transition-all"
                              style={{textDecoration: 'none', color: 'inherit'}}
                         >
                            <div className="aspect-video overflow-hidden relative">
                                <img
                                    src={rel.image_url || fallbackImage}
                                    alt={`${rel.title} - Kurs in ${rel.canton}`}
                                    loading="lazy"
                                    decoding="async"
                                    width="400"
                                    height="225"
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                />
                                <span className="absolute bottom-2 left-2 bg-white/90 px-2 py-0.5 rounded text-xs font-bold text-gray-700 flex items-center shadow-sm">
                                    <MapPin className="w-3 h-3 mr-1 text-primary"/> {rel.canton}
                                </span>
                            </div>
                            <div className="p-4">
                                <h4 className="font-bold text-dark text-sm line-clamp-2 h-10 mb-2 font-heading group-hover:text-primary transition-colors">{rel.title}</h4>
                                <div className="flex justify-between items-center text-xs text-gray-500">
                                    <span>{getCourseCategoryText(rel)}</span>
                                    <span className="font-bold text-primary">{getPriceLabel(rel)}</span>
                                </div>
                            </div>
                         </a>
                    ))}
                </div>
            </div>
        )}

        {/* Ratgeber hint banner — shown when a Bereichs-Landingpage exists for this course's area */}
        {(() => {
            const areaSlug = currentPrimaryCat?.category_area || course.category_area;
            const bereichConfig = areaSlug ? getBereichByAreaSlug(areaSlug) : null;
            if (!bereichConfig) return null;
            const segConfig = SEGMENT_CONFIG[bereichConfig.typeKey] || SEGMENT_CONFIG.beruflich;
            return (
                <div className={`max-w-4xl mx-auto mt-8 ${segConfig.bgLight} border ${segConfig.border} rounded-xl p-5 flex items-center gap-4`}>
                    <div className={`p-2.5 rounded-lg ${segConfig.bgLight}`}>
                        <Compass className={`w-6 h-6 ${segConfig.text}`} />
                    </div>
                    <div className="flex-1">
                        <p className="text-sm font-bold text-gray-800">Noch unsicher, ob dieser Kurs der richtige ist?</p>
                        <p className="text-xs text-gray-500 mt-0.5">Unser Ratgeber hilft dir bei der Orientierung im Bereich {bereichConfig.title?.de?.split('—')[0]?.trim() || 'diesem Bereich'}.</p>
                    </div>
                    <button
                        onClick={() => {
                            window.scrollTo(0, 0);
                            window.history.pushState({ view: 'bereich-landing' }, '', getBereichUrl(bereichConfig));
                        }}
                        className={`${segConfig.text} hover:underline text-sm font-bold whitespace-nowrap flex items-center gap-1`}
                    >
                        Zum Ratgeber
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
            );
        })()}

        {showSavePrompt && (
            <div className="fixed inset-0 bg-dark/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4 animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-labelledby="save-prompt-title">
                <div className="bg-white rounded-2xl p-6 max-w-md w-full relative shadow-2xl">
                    <button
                        onClick={() => { setShowSavePrompt(false); setPendingExternalUrl(null); }}
                        className="absolute top-4 right-4 text-gray-400 hover:text-dark transition-colors"
                        aria-label="Schliessen"
                    >
                        <X className="w-6 h-6" aria-hidden="true" />
                    </button>

                    <h3 id="save-prompt-title" className="text-xl font-bold mb-2 font-heading">Kurs merken?</h3>
                    <p className="text-sm text-gray-600">
                        Möchtest du <span className="font-bold">«{course.title}»</span> in deine Merkliste aufnehmen?
                    </p>

                    <div className="mt-6 flex flex-col sm:flex-row gap-3">
                        <button
                            type="button"
                            onClick={async () => {
                                // Wenn eingeloggt: direkt speichern
                                if (user && onToggleSaveCourse) {
                                    await onToggleSaveCourse(course);
                                } else {
                                    // Wenn ausgeloggt: für später merken, aber User nicht blockieren
                                    writeStored('pendingSavedCourseId', String(course.id));
                                    if (showNotification) showNotification("Kurs wird nach Login gemerkt.");
                                }

                                setShowSavePrompt(false);

                                if (pendingExternalUrl) {
                                    window.open(pendingExternalUrl, '_blank');
                                }
                                setPendingExternalUrl(null);
                            }}
                            className="flex-1 bg-primary text-white font-bold py-3 rounded-lg hover:bg-orange-600 transition flex items-center justify-center"
                        >
                            <Bookmark className="w-4 h-4 mr-2" /> Ja, merken
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setShowSavePrompt(false);
                                if (pendingExternalUrl) window.open(pendingExternalUrl, '_blank');
                                setPendingExternalUrl(null);
                            }}
                            className="flex-1 bg-white border border-gray-200 text-dark font-bold py-3 rounded-lg hover:bg-gray-50 transition"
                        >
                            Nein, weiter
                        </button>
                    </div>
                </div>
            </div>
        )}
        {showLeadModal && (
            <div className="fixed inset-0 bg-dark/60 backdrop-blur-sm z-[100] flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-labelledby="lead-modal-title">
                {/* 100dvh: auf dem Handy bleibt der Dialog auch bei eingeblendeter
                    Tastatur bzw. Browserleiste vollständig scrollbar. */}
                <div className="bg-white rounded-2xl p-5 sm:p-6 max-w-md w-full max-h-[calc(100vh-1.5rem)] supports-[height:100dvh]:max-h-[calc(100dvh-1.5rem)] overflow-y-auto overscroll-contain relative shadow-2xl">
                    <button onClick={closeLeadModal} className="absolute top-4 right-4 text-gray-400 hover:text-dark transition-colors" aria-label="Schliessen"><X className="w-6 h-6" aria-hidden="true" /></button>
                    {leadStatus === 'success' ? (
                        <div className="text-center py-6 animate-in zoom-in duration-300">
                            <div className="w-16 h-16 bg-green-100 text-green-500 rounded-full flex items-center justify-center mx-auto mb-4"><CheckCircle className="w-8 h-8" /></div>
                            <h3 id="lead-modal-title" className="text-xl font-bold font-heading mb-2">Anfrage erfolgreich übermittelt</h3>
                            <p className="text-gray-600">Deine Anfrage wurde an {course.instructor_name} weitergeleitet.</p>
                            <div className="mt-5 rounded-xl bg-gray-50 p-4 text-left text-sm text-gray-700 space-y-2">
                                <p><strong>Antwort erwartet:</strong>{' '}
                                    {leadResult?.responseDeadline
                                        ? new Date(leadResult.responseDeadline).toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric' })
                                        : LEAD_RESPONSE_TIME_TEXT}
                                </p>
                                {leadResult?.id && <p><strong>Referenz:</strong> <span className="break-all">{leadResult.id}</span></p>}
                                <p>{leadResult?.confirmationEmailSent ? 'Du erhältst zusätzlich eine Bestätigung per E-Mail.' : 'Notiere dir bitte die Referenznummer für Rückfragen.'}</p>
                                <p>Keine Antwort erhalten? Schreibe uns an <a href="mailto:info@kursnavi.ch" className="font-semibold text-primary hover:underline">info@kursnavi.ch</a>.</p>
                            </div>

                            {!isSaved && (
                                <div className="mt-6">
                                    <p className="text-sm text-gray-600 mb-3">Möchtest du den Kurs für später merken?</p>
                                    <button
                                        type="button"
                                        onClick={() => onToggleSaveCourse && onToggleSaveCourse(course)}
                                        className="w-full bg-primary text-white font-bold py-3 rounded-lg hover:bg-orange-600 transition flex items-center justify-center"
                                    >
                                        <Bookmark className="w-4 h-4 mr-2" /> Kurs merken
                                    </button>
                                </div>
                            )}
                            <button type="button" onClick={closeLeadModal} className="mt-4 w-full border border-gray-200 text-gray-700 font-bold py-3 rounded-lg hover:bg-gray-50 transition">Schliessen</button>
                        </div>
                    ) : (
                        <>
                            <h3 id="lead-modal-title" className="text-xl font-bold mb-1 font-heading">Kurs unverbindlich anfragen</h3>
                            <p className="text-sm text-gray-600 mb-1">Deine Anfrage geht direkt an {course.instructor_name}.</p>
                            <p id="lead-form-help" className="text-xs text-gray-500 mb-5">Nur Name und E-Mail sind erforderlich. Eine Nachricht ist optional.</p>
                            {/* noValidate: eigene, verständliche Fehlermeldungen am Feld
                                (siehe handleLeadSubmit) statt Browser-Blasen. */}
                            <form onSubmit={handleLeadSubmit} noValidate className="space-y-4" aria-describedby="lead-form-help">
                                {/* Honeypot: fuer Menschen unsichtbar, Bots fuellen es aus.
                                    Gleiches Feld wie im Kontaktformular. */}
                                <input type="text" name="_company" style={{ display: 'none' }} tabIndex="-1" autoComplete="off" aria-hidden="true" />
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1" htmlFor="lead-name">Name</label>
                                    <input id="lead-name" name="name" required autoFocus autoComplete="name" defaultValue={user?.user_metadata?.full_name || user?.user_metadata?.name || ''} placeholder="Vor- und Nachname" aria-invalid={leadFieldErrors.name ? 'true' : undefined} aria-describedby={leadFieldErrors.name ? 'lead-name-error' : undefined} onInput={() => leadFieldErrors.name && setLeadFieldErrors(({ name: _removed, ...rest }) => rest)} className={`w-full p-3 text-base bg-gray-50 rounded-lg border focus:bg-white focus:border-primary outline-none transition ${leadFieldErrors.name ? 'border-red-500' : 'border-transparent'}`} />
                                    {leadFieldErrors.name && <p id="lead-name-error" className="mt-1 text-sm text-red-600">{leadFieldErrors.name.message}</p>}
                                </div>
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1" htmlFor="lead-email">E-Mail-Adresse</label>
                                    <input id="lead-email" name="email" type="email" inputMode="email" required autoComplete="email" autoCapitalize="none" spellCheck="false" defaultValue={user?.email || ''} placeholder="deine@email.ch" aria-invalid={leadFieldErrors.email ? 'true' : undefined} aria-describedby={leadFieldErrors.email ? 'lead-email-error' : undefined} onInput={() => leadFieldErrors.email && setLeadFieldErrors(({ email: _removed, ...rest }) => rest)} className={`w-full p-3 text-base bg-gray-50 rounded-lg border focus:bg-white focus:border-primary outline-none transition ${leadFieldErrors.email ? 'border-red-500' : 'border-transparent'}`} />
                                    {leadFieldErrors.email && <p id="lead-email-error" className="mt-1 text-sm text-red-600">{leadFieldErrors.email.message}</p>}
                                </div>
                                <LeadChoicePills
                                    id="lead-participants"
                                    label="Anzahl Personen"
                                    options={LEAD_PARTICIPANT_OPTIONS}
                                    value={leadParticipants}
                                    onChange={chooseLeadParticipants}
                                />
                                <LeadChoicePills
                                    id="lead-timeframe"
                                    label="Wunschzeitraum"
                                    options={LEAD_TIMEFRAME_OPTIONS}
                                    value={leadTimeframe}
                                    onChange={(value) => setLeadTimeframe((current) => (current === value ? '' : value))}
                                />
                                <div>
                                    <label className="block text-sm font-semibold text-gray-700 mb-1" htmlFor="lead-message">Nachricht <span className="font-normal text-gray-500">(optional)</span></label>
                                    <p id="lead-message-help" className="mb-2 text-xs text-gray-500">{LEAD_MESSAGE_HELP_TEXT}</p>
                                    <textarea id="lead-message" name="message" rows="3" aria-describedby="lead-message-help" placeholder="z. B. Wunschdatum, für wen der Kurs ist oder deine Frage" className="w-full p-3 text-base bg-gray-50 rounded-lg border border-transparent focus:bg-white focus:border-primary outline-none transition"></textarea>
                                </div>
                                {showTeamEventOption && (
                                <div>
                                    <label htmlFor="lead-team-event" data-suggested={leadTeamEventSuggested && leadTeamEvent ? 'true' : undefined} className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer hover:bg-gray-50 transition ${leadTeamEventSuggested && leadTeamEvent ? 'border-primary bg-orange-50' : 'border-gray-200'}`}>
                                        <input id="lead-team-event" name="teamEvent" type="checkbox" checked={leadTeamEvent} onChange={(event) => { setLeadTeamEvent(event.target.checked); setLeadTeamEventTouched(true); setLeadTeamEventSuggested(false); if (!event.target.checked) setLeadFieldErrors(({ groupSize: _removed, ...rest }) => rest); }} className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 accent-primary" />
                                        <span className="text-sm text-gray-700">Anfrage für Firmen-Teamevent / Privatgruppe (ab 5 Personen)</span>
                                    </label>
                                    {leadTeamEvent && (
                                        <div className="mt-3">
                                            <label className="block text-sm font-semibold text-gray-700 mb-1" htmlFor="lead-group-size">Ungefähre Gruppengrösse <span className="font-normal text-gray-500">(optional)</span></label>
                                            <input id="lead-group-size" name="groupSize" type="number" inputMode="numeric" min="1" max={GROUP_SIZE_MAX} step="1" placeholder="z. B. 12" aria-invalid={leadFieldErrors.groupSize ? 'true' : undefined} aria-describedby={leadFieldErrors.groupSize ? 'lead-group-size-error' : undefined} onInput={() => leadFieldErrors.groupSize && setLeadFieldErrors(({ groupSize: _removed, ...rest }) => rest)} className={`w-full p-3 text-base bg-gray-50 rounded-lg border focus:bg-white focus:border-primary outline-none transition ${leadFieldErrors.groupSize ? 'border-red-500' : 'border-transparent'}`} />
                                            {leadFieldErrors.groupSize && <p id="lead-group-size-error" className="mt-1 text-sm text-red-600">{leadFieldErrors.groupSize.message}</p>}
                                        </div>
                                    )}
                                </div>
                                )}
                                {leadSubmitError && (
                                    <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                                        <span>{leadSubmitError}</span>
                                    </div>
                                )}
                                <div>
                                    <p className="mb-2 text-center text-xs text-gray-600">Unverbindlich &amp; kostenlos · Antwort direkt vom Anbieter {LEAD_RESPONSE_TIME_TEXT}</p>
                                    <button type="submit" disabled={leadStatus === 'submitting'} className="w-full bg-primary text-white font-bold py-3 rounded-lg hover:bg-orange-600 transition flex items-center justify-center disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed">
                                        {leadStatus === 'submitting'
                                            ? <><Loader className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> Wird gesendet …</>
                                            : <><Send className="w-4 h-4 mr-2" aria-hidden="true" /> Anfrage absenden</>}
                                    </button>
                                </div>
                            </form>
                        </>
                    )}
                </div>
            </div>
        )}
        {effectiveBookingType === 'lead' && !showLeadModal && (
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 p-3 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] backdrop-blur lg:hidden">
                <button
                    type="button"
                    onClick={() => openLeadInquiry('mobile_sticky')}
                    className="mx-auto flex w-full max-w-md items-center justify-center rounded-xl bg-primary px-4 py-3.5 text-base font-bold text-white shadow-md transition hover:bg-orange-700 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
                >
                    <Mail className="mr-2 h-5 w-5" aria-hidden="true" />
                    Kurs unverbindlich anfragen
                </button>
            </div>
        )}
    </div>
    );
};

export default DetailView;
