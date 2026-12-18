import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { ArrowLeft, Loader, Calendar, Plus, Trash2, MapPin, Lightbulb, X, Send, ChevronDown, ChevronUp, Images, Check, Upload, Sparkles, Search } from 'lucide-react';
import { KursNaviLogo } from './Layout';
import { SWISS_CANTONS, NEW_TAXONOMY, CATEGORY_TYPES, COURSE_LEVELS, COURSE_LANGUAGES, TYPE_DISPLAY_LABELS } from '../lib/constants';
import { PRIVAT_KURSART_GROUPS, KINDER_KURSART_GROUPS, BERUF_KURSART_GROUPS, isKursartGroupActive, selectKursartGroup, toggleSaeulenGroup } from '../lib/kursartGroups';
import { searchCategoryEntries, generateFallbackKeywords, normalizeSearchText, objectivesToText, trimKeywordList } from '../lib/courseFormAssist';
import { supabase } from '../lib/supabase';
import { useTaxonomy } from '../hooks/useTaxonomy';
import { computeImageHash, getExistingImageByHash, uploadImageWithHash, getUserCourseImages, deleteImageFromLibrary, isUnsplashUrl, importUnsplashImage, DEFAULT_COURSE_IMAGE } from '../lib/imageUtils';
import imageCompression from 'browser-image-compression';
import { refreshCoursesAfterMutation } from '../lib/courseRefresh';
import { getNormalizedDeliveryTypes, normalizeCategoryType } from '../lib/courseMetadata';
import { isEventPast } from '../lib/eventDates';

// --- Image Compression Helper ---
const compressImage = async (file) => {
    // Nur Bilder komprimieren, die grösser als 500KB sind
    if (file.size <= 500 * 1024) {
        return file;
    }

    const options = {
        maxSizeMB: 0.5,           // Max 500KB
        maxWidthOrHeight: 1200,   // Max 1200px Breite/Höhe
        useWebWorker: true,
        fileType: 'image/jpeg'    // Konvertiert zu JPEG für bessere Komprimierung
    };

    try {
        return await imageCompression(file, options);
    } catch (error) {
        console.warn('Bildkomprimierung fehlgeschlagen, Original wird verwendet:', error);
        return file;
    }
};

// --- Category Suggestion Modal Component ---
const CategorySuggestionModal = ({ isOpen, onClose, showNotification, courseTitle, courseDescription, onSubmitSuggestion }) => {
    const [message, setMessage] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const resetForm = () => setMessage('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        const trimmedMessage = message.trim();

        setIsSubmitting(true);
        try {
            const accepted = await onSubmitSuggestion({
                subject: `Kategorie-Vorschlag: ${courseTitle || 'Kurs'}`,
                message: trimmedMessage
            });

            if (accepted === false) return;
            resetForm();
            onClose();
        } catch (err) {
            console.error('Category suggestion error:', err);
            showNotification(err.message || 'Der Vorschlag konnte nicht gesendet werden. Bitte versuche es erneut.', 'error');
        } finally {
            setIsSubmitting(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto">
                <div className="bg-gradient-to-r from-purple-100 to-indigo-50 p-6 border-b sticky top-0">
                    <div className="flex justify-between items-start">
                        <div className="flex items-center gap-3">
                            <div className="bg-white p-2 rounded-full shadow-sm">
                                <Lightbulb className="w-6 h-6 text-purple-600" />
                            </div>
                            <div>
                                <h2 className="text-xl font-bold text-dark font-heading">Passende Kategorie vorschlagen</h2>
                                <p className="text-gray-600 text-sm mt-1">Du kannst gerne eine konkrete Kategorie nennen. Wenn dir keine einfällt, beschreibe einfach kurz deinen Kurs.</p>
                            </div>
                        </div>
                        <button type="button" onClick={() => { resetForm(); onClose(); }} aria-label="Schliessen" className="text-gray-400 hover:text-gray-600 text-2xl leading-none p-1">
                            <X className="w-6 h-6" />
                        </button>
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="p-6 space-y-5">
                    <div className="rounded-xl border-2 border-purple-200 bg-purple-50 p-4">
                        <p className="text-xs font-bold uppercase tracking-wide text-purple-700">Dein Vorschlag gehört zu diesem Kurs</p>
                        <p className="mt-1 text-lg font-bold text-purple-950">{courseTitle || 'Dein neuer Kurs'}</p>
                        {courseDescription && <p className="mt-2 text-sm text-purple-900 line-clamp-3">{courseDescription}</p>}
                    </div>

                    <div>
                        <label htmlFor="category-suggestion-message" className="block text-sm font-bold text-gray-700 mb-2">Welche Kategorie wünschst du dir? <span className="font-normal text-gray-500">(optional)</span></label>
                        <textarea
                            id="category-suggestion-message"
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            rows={7}
                            autoFocus
                            placeholder="z.B. «Kreativkurse für Erwachsene» oder: «In meinem Kurs lernen Teilnehmende ...»"
                            className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-purple-500 outline-none resize-y"
                        />
                        <p className="text-xs text-gray-500 mt-2">Wenn dir keine konkrete Kategorie einfällt, reicht eine kurze Beschreibung deines Kurses. Wir berücksichtigen deine Wünsche soweit wie möglich.</p>
                    </div>

                    <div className="flex gap-3 pt-1">
                        <button
                            type="button"
                            onClick={() => { resetForm(); onClose(); }}
                            className="flex-1 px-6 py-3 border border-gray-300 rounded-xl font-semibold text-gray-700 hover:bg-gray-50 transition"
                        >
                            Abbrechen
                        </button>
                        <button
                            type="submit"
                            disabled={isSubmitting}
                            className="flex-1 px-6 py-3 bg-purple-600 text-white rounded-xl font-semibold hover:bg-purple-700 transition flex items-center justify-center disabled:opacity-50"
                        >
                            {isSubmitting ? <Loader className="w-5 h-5 animate-spin" /> : <><Send className="w-4 h-4 mr-2" />Vorschlag senden &amp; Entwurf speichern</>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

// === Zeichenlimits für die Kurseingabe ===
const COURSE_FIELD_LIMITS = {
    title: 100,
    description: 2000,
    keywords: 250,
    priceInfo: 60,
    freeReason: 150,
    sessionLength: 80,
    objectives: 1000,
    prerequisites: 400,
    scheduleDescription: 80,
};

// Format-Auswahl (delivery_types). Eine Auswahl für den ganzen Kurs — der Ort
// wird darunter nur noch einmal erfasst, nicht mehr pro Standort-Karte.
const FORMAT_OPTIONS = [
    { key: 'presence', label: 'Vor Ort (Präsenz)' },
    { key: 'online_live', label: 'Online Live (Zoom, etc.)' },
    { key: 'self_study', label: 'Selbststudium' },
];

// Bezahlte Pakete: Nur dort wird die Kurs-Webseite öffentlich verlinkt.
const PAID_TIERS = ['pro', 'premium', 'enterprise'];

const parsePackageTier = (value) => {
    const v = (value || '').toString().toLowerCase().trim();
    if (!v) return 'basic';
    if (v.includes('enterprise')) return 'enterprise';
    if (v.includes('premium')) return 'premium';
    if (v === 'pro' || v.startsWith('pro')) return 'pro';
    return 'basic';
};

const isBlankPresenceLocation = (loc) => loc?.type === 'presence' && !loc.street?.trim() && !loc.city?.trim() && !loc.canton;

// Kompakte Auswahl-Buttons (Kursart, Format) im Stil der Kurssprache: echte
// (visuell versteckte) Radio-/Checkbox-Felder, damit Tastatur, Screenreader und
// sofortiges Speichern nach dem Klick zuverlässig funktionieren.
const ChoiceChip = ({ active, onChange, children, testId, type = 'radio', name }) => (
    <label className={`inline-flex items-center px-4 py-2 rounded-full border cursor-pointer text-sm transition focus-within:ring-2 focus-within:ring-primary/40 ${active ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'}`}>
        <input type={type} name={name} checked={active} onChange={onChange} data-testid={testId} className="sr-only" />
        {children}
    </label>
);

// Kleiner Zeichenzähler, der unter Felder angezeigt wird
const CharCount = ({ value, max }) => {
    const len = (value || '').length;
    const over = len > max;
    const warn = !over && len > max * 0.85;
    return (
        <span className={`text-xs ${over ? 'text-red-500 font-semibold' : warn ? 'text-amber-500' : 'text-gray-400'}`}>
            {len}/{max}
        </span>
    );
};

const TeacherForm = ({ t, setView, user, initialData, fetchCourses, refreshImpersonatedData, onCourseSaved, showNotification, setEditingCourse, isAdminImpersonating = false }) => {
    // Stripe Connect: Auszahlung eingerichtet?
    const payoutReady = user?.stripe_connect_onboarding_complete === true;

    // --- LIMITS REMOVED: Unbegrenzte Kurse für alle ---

    // Load taxonomy from DB (with fallback to constants.js)
    const { taxonomy, types, areas, specialties, focuses, getFocuses, isV2, getSpecialtyObjects } = useTaxonomy();

    // Draft persistence key - unique per course and user
    // Include user.id to prevent drafts from being shared between different providers
    const draftKey = `teacherForm_draft_${user?.id || 'unknown'}_${initialData?.id || 'new'}`;

    // Helper to load draft from sessionStorage
    const loadDraft = () => {
        // Only load drafts for existing courses being edited
        // For new courses (initialData === null), always start with a fresh form
        // This prevents old drafts from interfering when creating new courses
        if (!initialData?.id) {
            // Clear any stale 'new' draft to ensure clean state
            try {
                sessionStorage.removeItem(draftKey);
            } catch (e) {
                console.warn('Failed to clear stale draft:', e);
            }
            return null;
        }

        try {
            const saved = sessionStorage.getItem(draftKey);
            if (saved) {
                const parsed = JSON.parse(saved);
                // Only use draft if it's for the same course
                if (parsed.courseId === initialData.id) {
                    return parsed;
                }
            }
        } catch (e) {
            console.warn('Failed to load draft:', e);
        }
        return null;
    };

    // Load draft on initial render
    const draft = loadDraft();

    // Track unsaved changes - start with false, only set true when user actually makes changes
    const [isDirty, setIsDirty] = useState(false);

    // Modal for unsaved changes warning
    const [showUnsavedChangesModal, setShowUnsavedChangesModal] = useState(false);

    // Booking & Link State
    // Neue Kurse starten standardmässig mit "Anfrage" — sicherste Option, kein Stripe nötig.
    // Bestehende Kurse laden ihre bookingType über den initialData-useEffect.
    const [bookingType, setBookingType] = useState(draft?.bookingType || 'lead'); // 'platform', 'platform_flex', or 'lead'
    const [ticketLimit30d, setTicketLimit30d] = useState(draft?.ticketLimit30d || '');

    // Form Field State (controlled inputs to preserve data on validation errors / tab switches)
    const [title, setTitle] = useState(draft?.title || '');
    const [description, setDescription] = useState(draft?.description || '');
    const [objectives, setObjectives] = useState(draft?.objectives || '');
    const [keywords, setKeywords] = useState(draft?.keywords || '');
    const [prerequisites, setPrerequisites] = useState(draft?.prerequisites || '');
    const [price, setPrice] = useState(draft?.price || '');
    const [priceInfo, setPriceInfo] = useState(draft?.priceInfo || '');
    const [freeReason, setFreeReason] = useState(draft?.freeReason || '');
    const [sessionCount, setSessionCount] = useState(draft?.sessionCount || '');
    const [sessionLength, setSessionLength] = useState(draft?.sessionLength || '');
    const [providerUrl, setProviderUrl] = useState(draft?.providerUrl || '');
    // «Preis auf Anfrage» (nur Anfrage-Kurse). In der DB: price NULL — bzw.
    // bei bestehenden Kursen unverändert price 0 ohne free_reason.
    const [priceOnRequest, setPriceOnRequest] = useState(draft?.priceOnRequest || false);
    const [packageTier, setPackageTier] = useState(null);

    // KI-Hilfe (optional). Neue Kurse zeigen die Box offen, bestehende zugeklappt.
    const [aiQuickOpen, setAiQuickOpen] = useState(!initialData?.id);
    const [aiQuickText, setAiQuickText] = useState('');
    const [aiBusy, setAiBusy] = useState(null); // 'prefill' | 'describe' | null
    const [categoryQuery, setCategoryQuery] = useState('');

    // Taxonomy State (Mehrfach-Kategorien)
    const CATEGORY_ROW_LIMITS = { basic: 1, pro: 3, premium: 3, enterprise: 5, free: 1 };

    const [categories, setCategories] = useState(draft?.categories || [{ type: 'privat', area: '', specialty: '', focus: '' }]);
    const [maxCategories, setMaxCategories] = useState(1);


    // Metadata State
    const [selectedLevel, setSelectedLevel] = useState(draft?.selectedLevel || 'all_levels');
    const [courseLanguages, setCourseLanguages] = useState(draft?.courseLanguages || ['Deutsch']);
    const [deliveryTypes, setDeliveryTypes] = useState(draft?.deliveryTypes || ['presence']);
    const [berufSaeulen, setBerufSaeulen] = useState(draft?.berufSaeulen || []);
    const [privatKursart, setPrivatKursart] = useState(draft?.privatKursart || '');
    const [kinderKursart, setKinderKursart] = useState(draft?.kinderKursart || '');
    const [minAge, setMinAge] = useState(draft?.minAge || '');
    const [requiresGuardianBooking, setRequiresGuardianBooking] = useState(draft?.requiresGuardianBooking || false);

    const [isSubmitting, setIsSubmitting] = useState(false);

    // Course Status (draft/published)
    const [courseStatus, setCourseStatus] = useState(draft?.courseStatus || 'draft'); // Default: new courses start as draft

    // Image Preview State (for showing newly selected image before save)
    const [imagePreview, setImagePreview] = useState(null);

    // Cleanup image preview URL on unmount to prevent memory leaks
    useEffect(() => {
        return () => {
            if (imagePreview) {
                URL.revokeObjectURL(imagePreview);
            }
        };
    }, [imagePreview]);

    // Schedule State
    const [events, setEvents] = useState(draft?.events || [{ id: null, bookingCount: 0, type: 'presence', start_date: '', end_date: '', street: '', city: '', max_participants: 0, canton: '', schedule_description: '', location_abroad: '' }]);

    // Fallback Regions
    const [fallbackCantons, setFallbackCantons] = useState(draft?.fallbackCantons || []);

    // Locations for lead/flex courses (array: multiple locations per course)
    const [locations, setLocations] = useState(draft?.locations || [{ type: 'presence', street: '', city: '', canton: '', location_abroad: '' }]);

    // Category Suggestion Modal State
    const [showCategorySuggestionModal, setShowCategorySuggestionModal] = useState(false);

    // UX section states
    // locationMode: 'locations' = Feste Standort(e), 'events' = Konkrete Termine
    const [locationMode, setLocationMode] = useState(draft?.locationMode || 'locations');
    // Keep the latest mode available to the submit handler even when a user
    // switches the mode and clicks save before React has rendered the update.
    const locationModeRef = useRef(locationMode);
    // A legacy course can contain a presence location without a canton. Do not
    // let that unrelated, pre-existing data block edits to course metadata.
    // Once the provider edits the locations section, the normal canton
    // validation applies again.
    const locationFieldsDirtyRef = useRef(false);
    useLayoutEffect(() => {
        locationModeRef.current = locationMode;
    }, [locationMode]);
    const [showOptionalDetails, setShowOptionalDetails] = useState(false);

    // Image Library State (for reusing existing images)
    const [showImageLibrary, setShowImageLibrary] = useState(false);
    const [existingImages, setExistingImages] = useState([]);
    const [loadingImages, setLoadingImages] = useState(false);
    const [selectedExistingImage, setSelectedExistingImage] = useState(null);
    const [imageToDelete, setImageToDelete] = useState(null);
    const [isDeletingImage, setIsDeletingImage] = useState(false);

    // Flag to track if form has been initialized (to prevent initialData from overwriting user changes)
    // Using useRef so the flag persists across re-renders without triggering updates
    // This is set to true after draft is loaded OR after initialData is loaded
    const hasInitializedRef = useRef(false);
    const skipCourseTypeDefaultRef = useRef(false);

    // Track which course ID was initialized
    const initializedCourseIdRef = useRef(null);

    // Scroll to top when editing a different course
    useEffect(() => {
        window.scrollTo(0, 0);
    }, [initialData?.id]);

    // Ref to hold current form data for cleanup
    const formDataRef = useRef(null);

    // Track if initial data loading is complete (to avoid saving draft during initialization)
    const initCompleteRef = useRef(false);

    // Store profile Hauptstandort for pre-filling new events
    const profileLocationRef = useRef(null);

    // Refs for two-button submit (draft / publish)
    const pendingStatusRef = useRef(null);
    const pendingCategorySuggestionRef = useRef(null);
    const formRef = useRef(null);

    // ID eines in dieser Formular-Sitzung neu angelegten Kurses.
    // Das Speichern schreibt den Kurs zuerst und danach Termine, Standorte und
    // Kategorien. Bricht einer dieser Folgeschritte ab, bleibt der Kurs bestehen.
    // Ohne diese Merkung würde der nächste Speicherversuch erneut einen Kurs
    // anlegen statt den vorhandenen zu aktualisieren (doppelte Kurse).
    const createdCourseIdRef = useRef(null);

    // Beim Wechsel auf einen anderen Kurs (oder ein leeres Formular) verfällt die Merkung.
    useEffect(() => {
        createdCourseIdRef.current = null;
    }, [initialData?.id]);

    // Use useLayoutEffect to update ref SYNCHRONOUSLY after render (before unmount cleanup runs)
    // This ensures formDataRef always has the latest values when the component unmounts
    useLayoutEffect(() => {
        const draftData = {
            courseId: initialData?.id || 'new',
            bookingType,
            ticketLimit30d,
            title,
            description,
            objectives,
            keywords,
            prerequisites,
            price,
            freeReason,
            sessionCount,
            sessionLength,
            providerUrl,
            categories,
            selectedLevel,
            courseLanguages,
            deliveryTypes,
            courseStatus,
            events,
            fallbackCantons,
            locations,
            berufSaeulen,
            privatKursart,
            kinderKursart,
            locationMode,
            priceOnRequest
        };

        // Always update the ref synchronously so cleanup can use it
        formDataRef.current = { draftKey, draftData, isDirty };

        // Save draft immediately when dirty AND initialization is complete
        // This prevents saving during the initial data loading phase
        if (isDirty && initCompleteRef.current) {
            try {
                sessionStorage.setItem(draftKey, JSON.stringify(draftData));
            } catch (e) {
                console.warn('Failed to save draft:', e);
            }
        }
    }, [isDirty, draftKey, bookingType, ticketLimit30d, title, description, objectives, keywords, prerequisites, price, freeReason, sessionCount, sessionLength, providerUrl, categories, selectedLevel, courseLanguages, deliveryTypes, courseStatus, events, fallbackCantons, locations, berufSaeulen, privatKursart, kinderKursart, locationMode, priceOnRequest, initialData?.id]);

    // Save draft on unmount (safety net for fast tab switches)
    useEffect(() => {
        return () => {
            if (formDataRef.current?.isDirty) {
                try {
                    sessionStorage.setItem(formDataRef.current.draftKey, JSON.stringify(formDataRef.current.draftData));
                } catch (e) {
                    console.warn('Failed to save draft on unmount:', e);
                }
            }
        };
    }, []);

    useEffect(() => {
        let isMounted = true; // Prevent state updates on unmounted component

        // Limits entfernt: kein Gatekeeping mehr noetig

        const currentCourseId = initialData?.id || 'new';

        // Skip loading initialData if form has already been initialized FOR THIS COURSE
        // Reset if we're editing a different course
        if (hasInitializedRef.current && initializedCourseIdRef.current === currentCourseId) {
            // Already initialized for this course, skip loading
            initCompleteRef.current = true;
            return;
        }

        // Reset for new course
        if (initializedCourseIdRef.current !== currentCourseId) {
            hasInitializedRef.current = false;
        }

        // 1. Load Initial Data if editing
        if (initialData) {
            // Do not let the category-based default overwrite a persisted
            // course format during the same render cycle as initial hydration.
            if (initialData.privat_kursart || initialData.kinder_kursart || (Array.isArray(initialData.beruf_saeulen) && initialData.beruf_saeulen.length > 0)) {
                skipCourseTypeDefaultRef.current = true;
            }
            if (initialData.booking_type) setBookingType(initialData.booking_type);
            if (initialData.ticket_limit_30d !== undefined && initialData.ticket_limit_30d !== null) setTicketLimit30d(String(initialData.ticket_limit_30d));

            // Initialize controlled form fields from existing course data
            if (initialData.title) setTitle(initialData.title);
            if (initialData.description) setDescription(initialData.description);
            if (initialData.objectives) setObjectives(initialData.objectives.join('\n'));
            if (initialData.keywords) setKeywords(initialData.keywords);
            if (initialData.prerequisites) setPrerequisites(initialData.prerequisites);
            if (initialData.price !== undefined && initialData.price !== null) setPrice(String(initialData.price));
            if (initialData.free_reason) setFreeReason(initialData.free_reason);
            // Anfrage-Kurs ohne Preis bzw. mit 0 ohne Begründung = «Preis auf
            // Anfrage» (gleiche Regel wie getPriceLabel / leadUnlockPriceCents).
            {
                const loadedType = initialData.booking_type || 'lead';
                const rawPrice = initialData.price;
                const noPrice = rawPrice === null || rawPrice === undefined || rawPrice === '';
                const zeroWithoutReason = !noPrice && Number(rawPrice) === 0 && !String(initialData.free_reason || '').trim();
                setPriceOnRequest(loadedType === 'lead' && (noPrice || zeroWithoutReason));
            }
            // Merge session_count + session_length into one display field (sessionLength)
            if (initialData.session_count || initialData.session_length) {
                const parts = [initialData.session_count, initialData.session_length].filter(Boolean);
                setSessionLength(parts.length === 2 ? `${parts[0]} à ${parts[1]}` : parts[0]);
            }
            if (initialData.price_info) setPriceInfo(initialData.price_info);
            if (initialData.provider_url) setProviderUrl(initialData.provider_url);

            // Kategorie(n) wiederherstellen (primary + optional)
            if (Array.isArray(initialData.category_paths) && initialData.category_paths.length > 0) {
                setCategories(initialData.category_paths.map(c => ({
                    type: normalizeCategoryType(c?.type) || 'privat',
                    area: c?.area || '',
                    specialty: c?.specialty || '',
                    focus: c?.focus || ''
                })));
            } else {
                setCategories([{
                    type: normalizeCategoryType(initialData.category_type) || 'privat',
                    area: initialData.category_area || '',
                    specialty: initialData.category_specialty || '',
                    focus: initialData.category_focus || ''
                }]);
            }

            if (initialData.level) setSelectedLevel(initialData.level);
            if (Array.isArray(initialData.beruf_saeulen)) setBerufSaeulen(initialData.beruf_saeulen);
            if (initialData.privat_kursart) setPrivatKursart(initialData.privat_kursart);
            if (initialData.kinder_kursart) setKinderKursart(initialData.kinder_kursart);
            if (initialData.min_age != null) setMinAge(String(initialData.min_age));
            if (initialData.requires_guardian_booking) setRequiresGuardianBooking(true);
            // Support both old 'language' (string) and new 'languages' (array) field
            if (initialData.languages && Array.isArray(initialData.languages) && initialData.languages.length > 0) {
                setCourseLanguages(initialData.languages);
            } else if (initialData.language) {
                setCourseLanguages([initialData.language]);
            }
            // Support both old 'delivery_type' (string) and new 'delivery_types' (array) field
            if (initialData.delivery_types && Array.isArray(initialData.delivery_types) && initialData.delivery_types.length > 0) {
                setDeliveryTypes(initialData.delivery_types);
            } else if (initialData.delivery_type) {
                setDeliveryTypes([initialData.delivery_type]);
            }
            // Load course status (default to 'published' for existing courses without status)
            setCourseStatus(initialData.status || 'published');


            // Load course_locations for lead/flex courses
            if (initialData.booking_type !== 'platform') {
                if (initialData.course_locations && initialData.course_locations.length > 0) {
                    const sorted = [...initialData.course_locations].sort((a, b) => a.sort_order - b.sort_order);
                    setLocations(sorted.map(loc => ({
                        id: loc.id,
                        type: loc.location_type || 'presence',
                        street: loc.location_type === 'presence' ? (loc.street || '') : '',
                        city: loc.city || '',
                        canton: loc.location_type === 'presence' ? (loc.canton || '') : '',
                        location_abroad: loc.location_type === 'ausland' ? (loc.street || '') : ''
                    })));
                } else if (initialData.canton) {
                    // Legacy: old course with just a canton field
                    setLocations([{ type: 'presence', street: '', city: '', canton: initialData.canton }]);
                }
            }

            // Legacy fallback: if no course_events but has address, use address for fallback cantons
            if ((!initialData.course_events || initialData.course_events.length === 0)) {
                if (initialData.address) {
                    const parts = initialData.address.split(',').map(s => s.trim()).filter(Boolean);
                    const allAreCantons = parts.length > 0 && parts.every(p => SWISS_CANTONS.includes(p));
                    if (allAreCantons) setFallbackCantons(parts);
                    else if (initialData.canton) setFallbackCantons([initialData.canton]);
                } else if (initialData.canton) {
                    setFallbackCantons([initialData.canton]);
                }
            }

            
            // Reconstruct Events & Address Split
            if (initialData.course_events && initialData.course_events.length > 0) {
                // Hauptort des Kurses (erster Präsenz-Standort). Termine am
                // selben Ort übernehmen ihn im Formular automatisch und zeigen
                // keine eigenen Adressfelder; abweichende Orte bleiben offen.
                const loadedDeliveryTypes = Array.isArray(initialData.delivery_types) && initialData.delivery_types.length > 0
                    ? initialData.delivery_types
                    : (initialData.delivery_type ? [initialData.delivery_type] : ['presence']);
                const loadedHasPresence = loadedDeliveryTypes.includes('presence');
                const sortedLocations = Array.isArray(initialData.course_locations)
                    ? [...initialData.course_locations].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
                    : [];
                const mainLocation = sortedLocations.find(loc => (loc.location_type || 'presence') === 'presence') || null;
                const sameAsMain = (type, street, city, canton) => {
                    if (initialData.booking_type === 'platform') return false;
                    if (type === 'online') return !loadedHasPresence;
                    if (type !== 'presence' || !loadedHasPresence || !mainLocation) return false;
                    return (street || '') === (mainLocation.street || '')
                        && (city || '') === (mainLocation.city || '')
                        && (canton || '') === (mainLocation.canton || '');
                };
                setEvents(initialData.course_events.map(e => {
                    // Detect location type from legacy data
                    let type = 'presence';
                    let location_abroad = '';
                    if (e.canton === 'Online' || e.location === 'Online') {
                        type = 'online';
                    } else if (e.canton === 'Ausland') {
                        type = 'ausland';
                        location_abroad = e.location || '';
                    }

                    const loc = type === 'presence' ? (e.location || '') : '';
                    const lastComma = loc.lastIndexOf(',');
                    let street = '', city = loc;
                    if (lastComma !== -1) {
                        street = loc.substring(0, lastComma).trim();
                        city = loc.substring(lastComma + 1).trim();
                    }
                    const canton = type === 'presence' ? (e.canton || initialData.canton || '') : '';
                    return {
                        id: e.id || null,
                        bookingCount: Array.isArray(e.bookings) ? (e.bookings[0]?.count || 0) : (e.bookings?.count || 0),
                        type,
                        start_date: e.start_date ? e.start_date.split('T')[0] : '',
                        end_date: e.end_date ? e.end_date.split('T')[0] : '',
                        street,
                        city,
                        max_participants: e.max_participants,
                        canton,
                        schedule_description: e.schedule_description || '',
                        location_abroad,
                        showLoc: !sameAsMain(type, street, city, canton) && (type !== 'presence' || !!(canton || city || street))
                    };
                }));
            }

            // Set locationMode based on existing data (backward compat)
            // If course_events exist → events mode; otherwise → locations mode
            const hasEvents = Array.isArray(initialData.course_events) && initialData.course_events.some(ev => ev.start_date);
            if (initialData.booking_type === 'platform') {
                setLocationMode('events'); // platform always uses events
            } else {
                setLocationMode(hasEvents ? 'events' : 'locations');
            }

            // «Weitere Details (optional)» bleibt beim Öffnen bewusst zugeklappt —
            // auch bei bestehenden Kursen. Die Werte bleiben im State erhalten
            // und werden unverändert mitgespeichert.

        } else if (user && user.id) {
             supabase.from('profiles').select('preferred_language, street, city, canton').eq('id', user.id).single()
             .then(({ data }) => {
                 if (!isMounted || formDataRef.current?.isDirty) return;
                 // Pre-fill course language from profile preference
                 if (data?.preferred_language) {
                    const map = { de: 'Deutsch', fr: 'Französisch', it: 'Italienisch', en: 'Englisch' };
                    if (map[data.preferred_language]) setCourseLanguages([map[data.preferred_language]]);
                 }
                 // Store profile location so addEvent can use it for pre-filling
                 if (data?.canton) {
                    profileLocationRef.current = {
                        street: data.street || '',
                        city: data.city || '',
                        canton: data.canton || ''
                    };
                 }
                 // Pre-fill first location (lead/flex) and first event (platform) from profile Hauptstandort
                 if (!draft && data?.canton) {
                    const profileLoc = { type: 'presence', street: data.street || '', city: data.city || '', canton: data.canton || '', location_abroad: '' };
                    setLocations([profileLoc]);
                    setEvents([{ id: null, bookingCount: 0, ...profileLoc, start_date: '', max_participants: 0, schedule_description: '', showLoc: false }]);
                 }
             });
             // Set default Kursart for new courses based on default segment (privat → Wochenkurs)
             if (!draft) {
                 setPrivatKursart(curr => curr || 'wochenkurs');
             }
        }

        // Mark form as initialized to prevent re-loading initialData on prop changes
        hasInitializedRef.current = true;
        initializedCourseIdRef.current = initialData?.id || 'new';

        // Mark initialization as complete after initial data loading
        // This is set synchronously at the end of the effect, after all state updates have been queued
        // The useLayoutEffect that saves drafts runs AFTER the re-render, so this is safe
        initCompleteRef.current = true;

        return () => {
            isMounted = false;
        }; // CLEANUP
    }, [initialData, user]);

    // Paket -> wie viele Kategorien sind erlaubt?
    useEffect(() => {
        let isMounted = true;
        if (!user?.id) return;

        supabase
            .from('profiles')
            .select('package_tier')
            .eq('id', user.id)
            .single()
            .then(({ data, error }) => {
                if (!isMounted) return;

                if (error) {
                    setMaxCategories(1);
                    return;
                }

                const resolvedTier = parsePackageTier(data?.package_tier);
                setPackageTier(resolvedTier);
                const limit = CATEGORY_ROW_LIMITS[resolvedTier] ?? 1;
                setMaxCategories(limit);

                // Falls jemand downgradet hat: überzählige Reihen abschneiden
                setCategories(prev => prev.slice(0, limit));
            });

        return () => { isMounted = false; };
    }, [user?.id]);

    // Auto-set Kursart defaults when segment type changes (only if kursart not yet set)
    useEffect(() => {
        if (skipCourseTypeDefaultRef.current) {
            skipCourseTypeDefaultRef.current = false;
            return;
        }
        if (!hasInitializedRef.current) return; // skip during initialization
        const type = categories[0]?.type;
        if (!type) return;
        if ((type === 'kinder' || type === 'kinder_jugend') && !kinderKursart) {
            setKinderKursart('freizeitkurs');
        } else if ((type === 'privat' || type === 'privat_hobby') && !privatKursart) {
            setPrivatKursart('wochenkurs');
        } else if ((type === 'professionell' || type === 'beruflich') && berufSaeulen.length === 0) {
            setBerufSaeulen(['fachkurs']);
        }
    }, [categories[0]?.type]); // eslint-disable-line react-hooks/exhaustive-deps

    // Warn user when leaving with unsaved changes (browser back/close)
    // Also attempt to save draft before unload
    useEffect(() => {
        const handleBeforeUnload = (e) => {
            if (formDataRef.current?.isDirty) {
                // Attempt to save draft before page unload
                try {
                    sessionStorage.setItem(formDataRef.current.draftKey, JSON.stringify(formDataRef.current.draftData));
                } catch (err) {
                    // Ignore errors during unload
                }
                e.preventDefault();
                e.returnValue = '';
            }
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, []);

    // Handle back navigation with unsaved changes warning
    const handleBack = () => {
        if (isDirty) {
            setShowUnsavedChangesModal(true);
            return;
        }
        setEditingCourse(null);
        sessionStorage.setItem('dashOpenTab', 'kursangebot');
        setView('dashboard');
    };

    // Confirm discard changes and navigate back
    const confirmDiscardChanges = () => {
        try {
            sessionStorage.removeItem(draftKey);
        } catch (e) {
            console.warn('Failed to clear draft:', e);
        }
        setShowUnsavedChangesModal(false);
        setEditingCourse(null);
        sessionStorage.setItem('dashOpenTab', 'kursangebot');
        setView('dashboard');
    };

    // Mark form as dirty when any field changes
    const markDirty = () => {
        if (!isDirty) setIsDirty(true);
    };

    // Helpers - use taxonomy from DB (via hook) with fallback to constants
    const getAreasLocal = (type) => {
        if (!taxonomy || !type || !taxonomy[type]) {
            return type && NEW_TAXONOMY[type] ? Object.keys(NEW_TAXONOMY[type]) : [];
        }

        const typeData = taxonomy[type];

        // Use pre-sorted _areaIds if available (no duplicates, already sorted)
        if (typeData._areaIds) {
            return typeData._areaIds;
        }

        // Fallback: filter out special keys, avoid duplicates, sort alphabetically
        const seen = new Set();
        const areaKeys = Object.keys(typeData).filter(k => {
            if (k === '_meta' || k === 'label' || k === '_areaIds') return false;
            // Get the canonical ID to avoid duplicates (slug vs numeric ID)
            const meta = typeData[k]?._meta;
            const canonicalId = meta?.id ?? k;
            if (seen.has(canonicalId)) return false;
            seen.add(canonicalId);
            return true;
        });

        // Sort by label alphabetically
        return areaKeys.sort((a, b) => {
            const labelA = typeData[a]?.label?.de || '';
            const labelB = typeData[b]?.label?.de || '';
            return labelA.localeCompare(labelB, 'de');
        });
    };
    const getSpecialtiesLocal = (type, area) => {
        if (taxonomy && type && area && taxonomy[type]?.[area]) {
            return taxonomy[type][area].specialties || [];
        }
        return type && area && NEW_TAXONOMY[type]?.[area] ? NEW_TAXONOMY[type][area].specialties : [];
    };
    const getFocusOptions = (type, area, specialty) => {
        return getFocuses(type, area, specialty);
    };

    // Helper: Get numeric IDs for a category (v2/consolidated schema)
    const getCategoryIds = (typeKey, areaKey, specialtyLabel, focusLabel) => {
        if (!isV2) return { type_id: null, area_id: null, specialty_id: null, focus_id: null, level3_id: null, level4_id: null };

        // Type ID - typeKey may be numeric ID (number or string) or slug
        // Dropdown values are always strings, so also compare with Number() conversion
        const typeId = typeof typeKey === 'number' ? typeKey :
            types.find(t => t.id === typeKey || t.id === Number(typeKey) || t.slug === typeKey)?.id || null;

        // Area ID - areaKey may be numeric ID (number or string) or slug
        const areaId = typeof areaKey === 'number' ? areaKey :
            areas.find(a => a.id === areaKey || a.id === Number(areaKey) || a.slug === areaKey)?.id || null;

        // Specialty ID (Level 3) - find by label in the area
        let specialtyId = null;
        if (areaId && specialtyLabel) {
            // Check both area_id and level2_id for compatibility
            const spec = specialties.find(s =>
                (s.area_id === areaId || s.level2_id === areaId) &&
                (s.label_de === specialtyLabel || s.name === specialtyLabel)
            );
            specialtyId = spec?.id || null;
        }

        // Focus ID (Level 4) - find by label in the specialty
        let focusId = null;
        if (specialtyId && focusLabel) {
            // Check both specialty_id and level3_id for compatibility
            const focus = focuses.find(f =>
                (f.specialty_id === specialtyId || f.level3_id === specialtyId) &&
                (f.label_de === focusLabel || f.name === focusLabel)
            );
            focusId = focus?.id || null;
        }

        return {
            type_id: typeId,
            area_id: areaId,
            specialty_id: specialtyId,
            focus_id: focusId,
            // Consolidated schema aliases
            level3_id: specialtyId,
            level4_id: focusId
        };
    };

    const addCategoryRow = () => {
        if (categories.length >= maxCategories) return;
        setCategories([...categories, { type: '', area: '', specialty: '', focus: '' }]);
        markDirty();
    };

    const removeCategoryRow = (index) => {
        if (index === 0) return; // erste Kategorie ist Pflicht
        setCategories(categories.filter((_, i) => i !== index));
        markDirty();
    };

    const updateCategoryRow = (index, field, value) => {
        setCategories(prev => {
            const next = [...prev];
            const row = { ...next[index] };

            if (field === 'type') {
                row.type = value;
                row.area = '';
                row.specialty = '';
                row.focus = '';
                // Reset beruf_saeulen when primary category type changes away from professionell
                if (index === 0 && value !== 'professionell' && value !== 'beruflich') {
                    setBerufSaeulen([]);
                }
                if (index === 0 && value !== 'privat') setPrivatKursart('');
                if (index === 0 && value !== 'kinder') setKinderKursart('');
            } else if (field === 'area') {
                row.area = value;
                row.specialty = '';
                row.focus = '';
            } else if (field === 'specialty') {
                row.specialty = value;
                row.focus = '';
            } else {
                row[field] = value;
            }

            next[index] = row;
            return next;
        });
        markDirty();
    };

    const addEvent = () => {
        const loc = profileLocationRef.current;
        // For Direktbuchung (platform) the street is required and meaningful,
        // so pre-fill from profile. For lead/flex events the profile street must
        // NOT be pre-filled: the event location is a town/venue, not the office address.
        // When editing an existing course, the profile location ref is not
        // populated. Reuse the first complete presence event in that case so a
        // newly added date row does not look filled in but get filtered out of
        // validEvents just before saving.
        setEvents(previousEvents => {
            // Anfrage-Kurse: Der Termin übernimmt beim Speichern den oben
            // gewählten Ort (Format & Ort). Eigener Ort nur über «Anderer Ort
            // für diesen Termin».
            if (bookingType !== 'platform') {
                return [...previousEvents, {
                    id: null,
                    bookingCount: 0,
                    type: 'presence',
                    start_date: '',
                    end_date: '',
                    street: '',
                    city: '',
                    max_participants: 0,
                    canton: '',
                    schedule_description: '',
                    location_abroad: '',
                    showLoc: false
                }];
            }
            const existingPresence = previousEvents.find(event => (
                event.type === 'presence' && event.street && event.city && event.canton
            ));
            const profileLocationIsComplete = loc?.street && loc?.city && loc?.canton;
            const fallbackLocation = profileLocationIsComplete ? loc : (existingPresence || loc);
            const prefillStreet = bookingType === 'platform' ? (fallbackLocation?.street || '') : '';
            const prefillCity = fallbackLocation?.city || '';
            const prefillCanton = fallbackLocation?.canton || '';
            return [...previousEvents, {
                id: null,
                bookingCount: 0,
                type: 'presence',
                start_date: '',
                end_date: '',
                street: prefillStreet,
                city: prefillCity,
                max_participants: 0,
                canton: prefillCanton,
                schedule_description: '',
                location_abroad: '',
                showLoc: !!prefillCanton
            }];
        });
        markDirty();
    };
    const removeEvent = (index) => {
        setEvents(previousEvents => {
            if ((previousEvents[index]?.bookingCount || 0) > 0) return previousEvents;
            return previousEvents.filter((_, i) => i !== index);
        });
        markDirty();
    };
    // Shared handler for every event field, including the native date inputs.
    // It must use a functional update: input[type="date"] can emit several change
    // events within one React batch, and a handler that read `events` from its
    // render closure would write a stale snapshot back — the picked date stayed
    // visible in the input but never reached `events`, so `validEvents` dropped it
    // on save. The nested event object is copied instead of mutated in place, so
    // no earlier state snapshot (draft autosave, derived lists) is altered.
    const updateEvent = (index, field, value) => {
        setEvents(previousEvents => {
            const target = previousEvents[index];
            if (!target) return previousEvents;
            if ((target.bookingCount || 0) > 0) return previousEvents;
            if (target[field] === value) return previousEvents;
            const nextEvents = [...previousEvents];
            nextEvents[index] = { ...target, [field]: value };
            return nextEvents;
        });
        markDirty();
    };

    const addLocation = () => {
        locationFieldsDirtyRef.current = true;
        setLocations([...locations, { type: 'presence', street: '', city: '', canton: '', location_abroad: '' }]);
        markDirty();
    };
    const removeLocation = (index) => {
        if (locations.length > 1) {
            locationFieldsDirtyRef.current = true;
            setLocations(locations.filter((_, i) => i !== index));
            markDirty();
        }
    };
    const updateLocation = (index, field, value) => {
        locationFieldsDirtyRef.current = true;
        const updated = [...locations];
        updated[index] = { ...updated[index], [field]: value };
        setLocations(updated);
        markDirty();
    };

    // --- Format & Ort: EIN Hauptort für den ganzen Kurs ---------------------
    // Der Hauptort ist der erste Präsenz-Standort. Weitere (bestehende)
    // Standorte bleiben erhalten und erscheinen kompakt darunter.
    const mainLocationIndex = locations.findIndex(loc => loc.type === 'presence');
    const mainLocation = mainLocationIndex >= 0 ? locations[mainLocationIndex] : { type: 'presence', street: '', city: '', canton: '', location_abroad: '' };
    const hasPresenceFormat = deliveryTypes.includes('presence');

    const updateMainLocation = (field, value) => {
        locationFieldsDirtyRef.current = true;
        setLocations(prev => {
            const idx = prev.findIndex(loc => loc.type === 'presence');
            if (idx === -1) {
                return [{ type: 'presence', street: '', city: '', canton: '', location_abroad: '', [field]: value }, ...prev];
            }
            const next = [...prev];
            next[idx] = { ...next[idx], [field]: value };
            return next;
        });
        markDirty();
    };

    const toggleDeliveryType = (key) => {
        locationFieldsDirtyRef.current = true;
        setDeliveryTypes(prev => prev.includes(key) ? prev.filter(d => d !== key) : [...prev, key]);
        markDirty();
    };

    // «Konkrete Daten angeben?» (Aus = Laufend oder auf Anfrage)
    const setConcreteDates = (enabled) => {
        const mode = enabled ? 'events' : 'locations';
        locationFieldsDirtyRef.current = true;
        locationModeRef.current = mode;
        setLocationMode(mode);
        if (enabled) {
            setEvents(prev => (prev.length > 0 ? prev : [{ id: null, bookingCount: 0, type: 'presence', start_date: '', end_date: '', street: '', city: '', max_participants: 0, canton: '', schedule_description: '', location_abroad: '', showLoc: false }]));
        }
        markDirty();
    };

    // «Anderer Ort für diesen Termin»: beim Öffnen mit dem Hauptort vorbelegen.
    const toggleEventOwnLocation = (index) => {
        setEvents(prev => {
            const target = prev[index];
            if (!target || (target.bookingCount || 0) > 0) return prev;
            const next = [...prev];
            if (target.showLoc) {
                next[index] = { ...target, showLoc: false };
            } else {
                const isEmpty = !target.street && !target.city && !target.canton;
                next[index] = {
                    ...target,
                    showLoc: true,
                    ...(isEmpty && hasPresenceFormat ? { type: 'presence', street: mainLocation.street || '', city: mainLocation.city || '', canton: mainLocation.canton || '' } : {}),
                };
            }
            return next;
        });
        markDirty();
    };

    // --- Kursart (vereinfachte Gruppen, bestehende DB-Werte bleiben) --------
    const choosePrivatGroup = (group) => { setPrivatKursart(curr => selectKursartGroup(group, curr)); markDirty(); };
    const chooseKinderGroup = (group) => { setKinderKursart(curr => selectKursartGroup(group, curr)); markDirty(); };
    const toggleBerufGroup = (group) => { setBerufSaeulen(curr => toggleSaeulenGroup(group, curr)); markDirty(); };

    // Setzt die Hauptkategorie in einem Schritt (Schnellsuche, KI-Vorschlag).
    const applyPrimaryCategory = ({ type, area = '', specialty = '', focus = '' }) => {
        const previousType = categories[0]?.type;
        const nextType = normalizeCategoryType(type) || type;
        if (previousType !== type) {
            if (nextType !== 'professionell') setBerufSaeulen([]);
            if (nextType !== 'privat') setPrivatKursart('');
            if (nextType !== 'kinder') setKinderKursart('');
        }
        setCategories(prev => [{ type, area, specialty, focus }, ...prev.slice(1)]);
        markDirty();
    };

    // --- Kategorie-Schnellsuche ----------------------------------------------
    const categoryTypeOptions = (types.length > 0 ? types : Object.keys(CATEGORY_TYPES).map(id => ({ id, slug: id, label_de: CATEGORY_TYPES[id].de })));
    const getAreaLabelLocal = (type, area) => taxonomy?.[type]?.[area]?.label?.de || NEW_TAXONOMY[type]?.[area]?.label?.de || area;
    const categoryIndex = useMemo(() => {
        const entries = [];
        const seen = new Set();
        categoryTypeOptions.forEach(typeOption => {
            const type = typeOption.slug || typeOption.id;
            const typeLabel = TYPE_DISPLAY_LABELS[typeOption.slug] || typeOption.label_de || String(type);
            getAreasLocal(type).forEach(area => {
                const areaLabel = getAreaLabelLocal(type, area);
                getSpecialtiesLocal(type, area).forEach(specialty => {
                    const key = `${normalizeCategoryType(type)}|${areaLabel}|${specialty}`;
                    if (seen.has(key)) return;
                    seen.add(key);
                    entries.push({ type, typeLabel, area, areaLabel, specialty, focus: '' });
                    (getFocusOptions(type, area, specialty) || []).forEach(focus => {
                        entries.push({ type, typeLabel, area, areaLabel, specialty, focus });
                    });
                });
            });
        });
        return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [taxonomy, types]);
    const categoryMatches = useMemo(() => searchCategoryEntries(categoryIndex, categoryQuery), [categoryIndex, categoryQuery]);

    const pickCategoryMatch = (match) => {
        applyPrimaryCategory({ type: match.type, area: match.area, specialty: match.specialty, focus: match.focus || '' });
        setCategoryQuery('');
    };

    // --- KI-Hilfe ---------------------------------------------------------------
    const callCourseAssist = async (payload) => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) throw new Error('Bitte melde dich erneut an.');
        const response = await fetch('/api/provider', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
            body: JSON.stringify({ action: 'course-assist', ...payload })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.suggestion) {
            throw new Error(data?.error || 'Die KI hat gerade nicht geantwortet. Bitte versuche es erneut.');
        }
        return data.suggestion;
    };

    const findCategoryForSuggestion = (suggestion) => {
        const segment = suggestion.segment;
        const candidates = segment
            ? categoryIndex.filter(entry => normalizeCategoryType(entry.type) === segment)
            : categoryIndex;
        for (const term of suggestion.categoryTerms || []) {
            const [best] = searchCategoryEntries(candidates, term, 1);
            if (best) return best;
        }
        return null;
    };

    const applyKursartSuggestion = (segment, kursart) => {
        if (!kursart) return;
        if (segment === 'privat') {
            const group = PRIVAT_KURSART_GROUPS.find(g => g.key === kursart);
            if (group) setPrivatKursart(curr => selectKursartGroup(group, curr));
        } else if (segment === 'kinder') {
            const group = KINDER_KURSART_GROUPS.find(g => g.key === kursart);
            if (group) setKinderKursart(curr => selectKursartGroup(group, curr));
        } else if (segment === 'professionell') {
            const group = BERUF_KURSART_GROUPS.find(g => g.key === kursart);
            if (group) setBerufSaeulen(curr => (curr.some(v => group.values.includes(v)) ? curr : [group.key]));
        }
    };

    const handleAiPrefill = async () => {
        const text = aiQuickText.trim();
        if (text.length < 10) {
            showNotification('Bitte beschreibe deinen Kurs in mindestens einem kurzen Satz.', 'error');
            return;
        }
        setAiBusy('prefill');
        try {
            const suggestion = await callCourseAssist({ mode: 'prefill', text });
            if (suggestion.title) setTitle(suggestion.title.slice(0, COURSE_FIELD_LIMITS.title));
            if (suggestion.description) setDescription(suggestion.description.slice(0, COURSE_FIELD_LIMITS.description));
            if (suggestion.keywords?.length) setKeywords(trimKeywordList(suggestion.keywords, COURSE_FIELD_LIMITS.keywords));
            if (suggestion.objectives?.length && !objectives.trim()) {
                setObjectives(objectivesToText(suggestion.objectives).slice(0, COURSE_FIELD_LIMITS.objectives));
            }
            const match = findCategoryForSuggestion(suggestion);
            if (match) {
                applyPrimaryCategory({ type: match.type, area: match.area, specialty: match.specialty, focus: match.focus || '' });
            } else if (suggestion.segment) {
                const typeOption = categoryTypeOptions.find(option => normalizeCategoryType(option.slug || option.id) === suggestion.segment);
                if (typeOption) applyPrimaryCategory({ type: typeOption.slug || typeOption.id });
            }
            applyKursartSuggestion(suggestion.segment, suggestion.kursart);
            markDirty();
            setAiQuickOpen(false);
            showNotification(match
                ? 'Vorschläge übernommen. Bitte prüfe Titel, Beschreibung und Kategorie.'
                : 'Vorschläge übernommen. Bitte prüfe die Angaben und wähle die Kategorie aus.');
        } catch (err) {
            showNotification(err.message || 'Die KI hat gerade nicht geantwortet.', 'error');
        } finally {
            setAiBusy(null);
        }
    };

    const handleAiDescribe = async () => {
        if (title.trim().length < 3) {
            showNotification('Bitte gib zuerst einen Kurstitel ein.', 'error');
            return;
        }
        setAiBusy('describe');
        try {
            const suggestion = await callCourseAssist({ mode: 'describe', title: title.trim(), description: description.trim() });
            if (suggestion.description) setDescription(suggestion.description.slice(0, COURSE_FIELD_LIMITS.description));
            if (suggestion.keywords?.length && !keywords.trim()) {
                setKeywords(trimKeywordList(suggestion.keywords, COURSE_FIELD_LIMITS.keywords));
            }
            markDirty();
            showNotification('Beschreibung vorgeschlagen. Bitte prüfe und passe sie bei Bedarf an.');
        } catch (err) {
            showNotification(err.message || 'Die KI hat gerade nicht geantwortet.', 'error');
        } finally {
            setAiBusy(null);
        }
    };

    const toggleFallbackCanton = (c) => {
        if (fallbackCantons.includes(c)) setFallbackCantons(fallbackCantons.filter(x => x !== c));
        else setFallbackCantons([...fallbackCantons, c]);
        markDirty();
    }

    // Handle image file selection - show preview immediately
    const handleImageChange = (e) => {
        const file = e.target.files?.[0];
        if (file) {
            // Revoke previous preview URL to avoid memory leaks
            if (imagePreview) {
                URL.revokeObjectURL(imagePreview);
            }
            const previewUrl = URL.createObjectURL(file);
            setImagePreview(previewUrl);
            setSelectedExistingImage(null); // Clear any selected existing image
            markDirty();
        }
    };

    // Load existing images from user's courses for reuse
    const loadExistingImages = async () => {
        setLoadingImages(true);
        try {
            const currentUserId = user?.id || initialData?.user_id;

            // Hole alle Bilder die in Kursen des Users verwendet werden
            const userImages = await getUserCourseImages(currentUserId);

            const imagesWithUrls = userImages.map(img => ({
                name: img.url.split('/').pop(), // Extrahiere Dateiname aus URL
                url: img.url,
                usedBy: img.usedBy // Anzahl Kurse die dieses Bild verwenden
            }));

            setExistingImages(imagesWithUrls);
        } catch (err) {
            console.error('Fehler:', err);
            showNotification('Fehler beim Laden der Bilder');
        } finally {
            setLoadingImages(false);
        }
    };

    // Open image library modal
    const openImageLibrary = () => {
        setShowImageLibrary(true);
        loadExistingImages();
    };

    // Select an existing image
    const selectExistingImage = (image) => {
        setSelectedExistingImage(image.url);
        setImagePreview(null); // Clear any new image preview
        setShowImageLibrary(false);
        markDirty();
    };

    // Confirm image deletion
    const confirmDeleteImage = async () => {
        if (!imageToDelete) return;

        setIsDeletingImage(true);
        try {
            const result = await deleteImageFromLibrary(imageToDelete.url, imageToDelete.courseIds || []);

            if (result.success) {
                // Remove from local state
                setExistingImages(prev => prev.filter(img => img.url !== imageToDelete.url));

                // If the deleted image was selected, clear the selection
                if (selectedExistingImage === imageToDelete.url) {
                    setSelectedExistingImage(null);
                }

                if (result.updatedCourses > 0) {
                    showNotification(`Bild gelöscht. ${result.updatedCourses} Kurs${result.updatedCourses > 1 ? 'e verwenden' : ' verwendet'} jetzt das Standardbild.`);
                } else {
                    showNotification('Bild erfolgreich gelöscht.');
                }
            } else {
                showNotification('Fehler beim Löschen: ' + (result.error || 'Unbekannter Fehler'));
            }
        } catch (error) {
            console.error('Error deleting image:', error);
            showNotification('Fehler beim Löschen des Bildes.');
        } finally {
            setIsDeletingImage(false);
            setImageToDelete(null);
        }
    };

    // UX Logic: Has the user entered a Valid Date?
    const hasDatedEvents = events.some(ev => !!ev.start_date);
    const archivedBookedEvents = events.filter(ev => (ev.bookingCount || 0) > 0 && isEventPast(ev.start_date));
    const visibleEvents = events.filter(ev => !((ev.bookingCount || 0) > 0 && isEventPast(ev.start_date)));

    const saveCourseViaAdmin = async ({ coursePayload, courseId, validEvents, categories, locations, bookingType, locationMode }) => {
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
            body: JSON.stringify({
                action: 'save-course',
                userId: user?.id,
                courseId,
                course: coursePayload,
                validEvents,
                categories,
                // These were previously dropped here, so /api/admin fell back to
                // bookingType '' and locations [] and wiped the saved standorte.
                locations,
                bookingType,
                locationMode
            })
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || 'Admin-Kursspeicherung fehlgeschlagen');
        }

        return data;
    };

    const sendCategorySuggestion = async ({ courseId, subject, message }) => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) {
            throw new Error('Nicht eingeloggt');
        }

        const response = await fetch('/api/contact', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`
            },
            body: JSON.stringify({
                type: 'category-suggestion',
                courseId,
                subject,
                message,
                email: user?.email || ''
            })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || 'Kategorie-Vorschlag konnte nicht gesendet werden');
        }
        return data;
    };

    const clearPendingCategorySuggestion = () => {
        pendingCategorySuggestionRef.current = null;
    };

    const handleCategorySuggestionSubmit = ({ subject, message }) => {
        const form = formRef.current;
        if (!form) {
            showNotification('Das Formular ist nicht verfügbar. Bitte öffne den Kurs erneut.', 'error');
            return false;
        }
        // The main form performs its own validation in handlePublishCourse. Native
        // constraint validation would otherwise prevent requestSubmit() from
        // reaching that handler and leave the modal workflow without a result.
        pendingCategorySuggestionRef.current = { subject, message };
        pendingStatusRef.current = 'draft-and-suggest';
        form.requestSubmit();
        return true;
    };

    const handlePublishCourse = async (e) => {
        e.preventDefault();

        // 0. Safety Check for Lost Session
        if (!initialData && !user?.id) {
            showNotification("Fehler: Bitte einloggen, um fortzufahren.");
            clearPendingCategorySuggestion();
            setIsSubmitting(false);
            return;
        }

        const formData = new FormData(e.target);

        // Resolve submit intent from pending ref (set by action buttons) or fall back to state
        const requestedStatus = pendingStatusRef.current ?? courseStatus;
        const isDraftAndSuggest = requestedStatus === 'draft-and-suggest';
        const finalStatus = isDraftAndSuggest ? 'draft' : requestedStatus;
        const activeLocationMode = locationModeRef.current;
        pendingStatusRef.current = null;

        // Metadata (use controlled state values)
        const titleVal = title;
        const descriptionVal = description;
        const objectivesList = objectives.split('\n').filter(line => line.trim() !== '');
        const prerequisitesVal = prerequisites;

        // Taxonomy (Mehrfach-Kategorien)
        const partialExtraCategory = categories.slice(1).some(c =>
            (c.type || c.area || c.specialty) && !(c.type && c.area && c.specialty)
        );
        if (partialExtraCategory && finalStatus === 'published') {
            window.alert("Bitte fuelle Zusatz-Kategorien vollständig aus oder entferne die Zeile.");
            clearPendingCategorySuggestion();
            return;
        }

        const cleanedCategories = categories
            .map(c => ({
                type: normalizeCategoryType((c.type || '').toString()),
                area: (c.area || '').toString(),
                specialty: (c.specialty || '').toString(),
                focus: (c.focus || '').toString()
            }))
            // erste Kategorie ist Pflicht; weitere nur, wenn komplett
            .filter((c, idx) => idx === 0 || (c.type && c.area && c.specialty));

        const primaryCategory = cleanedCategories[0] || { type: '', area: '', specialty: '', focus: '' };
        const catType = primaryCategory.type;
        const catArea = primaryCategory.area;
        const catSpec = primaryCategory.specialty;
        const catFocus = primaryCategory.focus;

        // Suchbegriffe sind kein Pflichtfeld mehr. Fehlen sie, entstehen 5–8
        // Begriffe aus Kategorie, Titel und Beschreibung — die Suche (Titel +
        // Suchbegriffe) bleibt so treffsicher wie bisher.
        const keywordsVal = keywords.trim() || generateFallbackKeywords({
            title: titleVal,
            description: descriptionVal,
            categoryLabels: [catSpec, catFocus, catType && catArea ? getAreaLabelLocal(catType, catArea) : ''],
        });

        const level = selectedLevel; // use state directly (select may be in collapsible section)

        if (isSubmitting) {
            clearPendingCategorySuggestion();
            return;
        }

        // 1. Core Validation
        if (!titleVal || !descriptionVal) { window.alert("Titel und Beschreibung sind erforderlich."); clearPendingCategorySuggestion(); return; }
        if (finalStatus === 'published' && (!catType || !catArea || !catSpec)) {
            window.alert("Bitte wählen Sie eine vollständige Kategorie aus.");
            clearPendingCategorySuggestion();
            return;
        }

        // 1a. Feldlängen prüfen (auch bei bestehenden Kursen beim nächsten Speichern)
        if (titleVal.length > COURSE_FIELD_LIMITS.title) { window.alert(`Der Titel darf maximal ${COURSE_FIELD_LIMITS.title} Zeichen lang sein (aktuell: ${titleVal.length} Zeichen). Bitte kürze den Titel.`); clearPendingCategorySuggestion(); return; }
        if (descriptionVal.length > COURSE_FIELD_LIMITS.description) { window.alert(`Die Beschreibung darf maximal ${COURSE_FIELD_LIMITS.description} Zeichen lang sein (aktuell: ${descriptionVal.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (keywordsVal.length > COURSE_FIELD_LIMITS.keywords) { window.alert(`Die Suchbegriffe dürfen maximal ${COURSE_FIELD_LIMITS.keywords} Zeichen lang sein (aktuell: ${keywordsVal.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (priceInfo.length > COURSE_FIELD_LIMITS.priceInfo) { window.alert(`Die Preis-Beschreibung darf maximal ${COURSE_FIELD_LIMITS.priceInfo} Zeichen lang sein (aktuell: ${priceInfo.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (freeReason.length > COURSE_FIELD_LIMITS.freeReason) { window.alert(`Die Begründung für den kostenlosen Kurs darf maximal ${COURSE_FIELD_LIMITS.freeReason} Zeichen lang sein (aktuell: ${freeReason.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (sessionLength.length > COURSE_FIELD_LIMITS.sessionLength) { window.alert(`«Dauer & Umfang» darf maximal ${COURSE_FIELD_LIMITS.sessionLength} Zeichen lang sein (aktuell: ${sessionLength.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (objectives.length > COURSE_FIELD_LIMITS.objectives) { window.alert(`Die Lernziele dürfen maximal ${COURSE_FIELD_LIMITS.objectives} Zeichen lang sein (aktuell: ${objectives.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        if (prerequisites.length > COURSE_FIELD_LIMITS.prerequisites) { window.alert(`Die Voraussetzungen dürfen maximal ${COURSE_FIELD_LIMITS.prerequisites} Zeichen lang sein (aktuell: ${prerequisites.length} Zeichen).`); clearPendingCategorySuggestion(); return; }
        const tooLongEvent = events.find(ev => (ev.schedule_description || '').length > COURSE_FIELD_LIMITS.scheduleDescription);
        if (tooLongEvent) { window.alert(`«Zeit / Details» eines Termins darf maximal ${COURSE_FIELD_LIMITS.scheduleDescription} Zeichen lang sein.`); clearPendingCategorySuggestion(); return; }

        // 1b. Payout Validation — Direkt-/Flex-Buchung nur mit Stripe Connect
        if (!payoutReady && bookingType !== 'lead') {
            window.alert("Direktbuchungen und flexible Buchungen sind erst möglich, wenn Sie Ihre Auszahlung eingerichtet haben. Bitte wählen Sie «Anfrage (Lead)» oder richten Sie zuerst Ihre Auszahlung ein.");
            clearPendingCategorySuggestion();
            return;
        }

        // 2. Booking Specific Validation
        // Anfrage-Kurse: Termine ohne eigenen Ort übernehmen den Hauptort aus
        // «Format & Ort» (bzw. «Online», wenn der Kurs nicht vor Ort stattfindet).
        // Gebuchte Termine und alte Direktbuchungs-Kurse bleiben unverändert.
        const presenceMain = locations.find(loc => loc.type === 'presence' && (loc.canton || loc.city?.trim() || loc.street?.trim()));
        const resolvedEvents = events.map(ev => {
            const ownLocationIsBlank = (ev.type || 'presence') === 'presence' && !ev.street?.trim() && !ev.city?.trim() && !ev.canton;
            if (bookingType === 'platform' || (ev.showLoc && !ownLocationIsBlank) || (ev.bookingCount || 0) > 0) return ev;
            if (deliveryTypes.includes('presence')) {
                if (!presenceMain) return ev;
                return { ...ev, type: 'presence', street: presenceMain.street || '', city: presenceMain.city || '', canton: presenceMain.canton || '', location_abroad: '' };
            }
            return { ...ev, type: 'online', street: '', city: '', canton: '', location_abroad: '' };
        });

        let potentialEvents = resolvedEvents.map(ev => ({
            ...ev,
            location: ev.type === 'online' ? 'Online'
                    : ev.type === 'ausland' ? (ev.location_abroad?.trim() || 'Ausland')
                    : (ev.street && ev.city) ? `${ev.street}, ${ev.city}` : (ev.city || ev.street || '')
        }));

        let validEvents = potentialEvents.filter(ev => {
            if (!ev.start_date) return false;
            if (bookingType === 'platform' && (!ev.type || ev.type === 'presence')) return ev.city && ev.street && ev.canton;
            return true;
        });

        // Do not silently discard a dated row that is incomplete for a direct
        // booking. Without this check, the date remains visible in the input,
        // but the row never reaches /api/admin or course_events.
        if (bookingType === 'platform') {
            const incompleteEvent = potentialEvents.find(ev => (
                ev.start_date && (!ev.type || ev.type === 'presence') && (!ev.city || !ev.street || !ev.canton)
            ));
            if (incompleteEvent) {
                window.alert("Für jeden Präsenz-Termin benötigen wir Strasse, Ort und Kanton.");
                clearPendingCategorySuggestion();
                return;
            }
        }

        if (bookingType === 'platform') {
            if (validEvents.length === 0) { window.alert("Für Direktbuchungen benötigen wir mindestens einen Termin mit Datum. Präsenz-Termine benötigen zusätzlich Strasse, Ort und Kanton."); clearPendingCategorySuggestion(); return; }
        }

        // Standorte, die gespeichert werden. Ein bestehender Kurs, bei dem
        // «Format & Ort» nicht angefasst wurde, behält seine Standorte exakt.
        // Sonst gilt: Vor Ort → Hauptort (+ weitere erfasste Standorte, leere
        // Zusatzzeilen fallen weg); nur Online/Selbststudium → kein Ort.
        const locationSectionTouched = !initialData?.id || locationFieldsDirtyRef.current;
        let effectiveLocations = locations;
        if (locationSectionTouched && bookingType !== 'platform') {
            if (deliveryTypes.includes('presence')) {
                const firstPresence = locations.findIndex(loc => loc.type === 'presence');
                const keepOnline = deliveryTypes.includes('online_live');
                effectiveLocations = locations.filter((loc, i) => (
                    (loc.type !== 'online' || keepOnline) && (i === firstPresence || !isBlankPresenceLocation(loc))
                ));
            } else {
                effectiveLocations = [{ type: 'online', street: '', city: '', canton: '', location_abroad: '' }];
            }
        }

        if ((bookingType === 'platform_flex' || bookingType === 'lead') && activeLocationMode === 'locations') {
            if (effectiveLocations.length === 0) {
                window.alert("Bitte gib mindestens einen Standort an.");
                clearPendingCategorySuggestion();
                return;
            }
            if (locationSectionTouched) {
                if (deliveryTypes.includes('presence') && !effectiveLocations.some(loc => loc.type === 'presence')) {
                    window.alert("Bitte gib für deinen Kursort mindestens den Kanton an.");
                    clearPendingCategorySuggestion();
                    return;
                }
                for (const loc of effectiveLocations) {
                    if (loc.type === 'presence' && !loc.canton) {
                        window.alert("Bitte wähle für jeden Präsenz-Standort einen Kanton aus.");
                        clearPendingCategorySuggestion();
                        return;
                    }
                }
            }
        }

        if (deliveryTypes.length === 0 && locationSectionTouched) {
            window.alert("Bitte wähle aus, ob der Kurs vor Ort, online live oder im Selbststudium stattfindet.");
            clearPendingCategorySuggestion();
            return;
        }

        if ((bookingType === 'platform_flex' || bookingType === 'lead') && activeLocationMode === 'events') {
            if (validEvents.length === 0) {
                window.alert("Bitte gib mindestens einen Termin mit Datum an.");
                clearPendingCategorySuggestion();
                return;
            }
            // Vor-Ort-Kurs mit Terminen: ohne Kanton fehlt er in der Regionssuche.
            if (locationSectionTouched && deliveryTypes.includes('presence')
                && !validEvents.some(ev => (ev.type || 'presence') !== 'presence' || ev.canton)) {
                window.alert("Bitte gib für deinen Kursort mindestens den Kanton an.");
                clearPendingCategorySuggestion();
                return;
            }
        }

        // Fixed-location courses deliberately have no concrete Termine. When
        // switching an existing course from event mode, omit the old event
        // rows from every persistence path so they are removed instead of
        // being written back alongside the new location mode.
        const eventsForPersistence = (
            activeLocationMode === 'locations' && bookingType !== 'platform'
        ) ? [] : validEvents;

        // Preis: bei Direktbuchung/Flex ist ein Preis erforderlich
        if ((bookingType === 'platform' || bookingType === 'platform_flex') && !price) {
            window.alert("Bitte gib einen Preis ein. Für kostenlose Kurse trage 0 ein und begründe dies.");
            clearPendingCategorySuggestion();
            setIsSubmitting(false);
            return;
        }
        // Kostenloser Kurs: free_reason ist Pflicht
        if ((bookingType === 'platform' || bookingType === 'platform_flex') && Number(price) === 0 && !freeReason.trim()) {
            window.alert("Bitte gib an, warum dieser Kurs kostenlos ist.");
            clearPendingCategorySuggestion();
            setIsSubmitting(false);
            return;
        }

        // Anfrage-Kurs mit Preis 0 (nicht «auf Anfrage»): kurze Begründung.
        if (bookingType === 'lead' && !priceOnRequest && price !== '' && Number(price) === 0 && !freeReason.trim()) {
            window.alert("Bitte gib kurz an, warum der Kurs kostenlos ist – oder wähle «Preis auf Anfrage».");
            clearPendingCategorySuggestion();
            return;
        }

        // Kinder-Kurs: Mindestalter ist Pflicht
        const primaryType = cleanedCategories[0]?.type;
        if ((primaryType === 'kinder' || primaryType === 'kinder_jugend') && !minAge) {
            window.alert("Für Kinder-Kurse ist das Mindestalter erforderlich.");
            clearPendingCategorySuggestion();
            return;
        }

        setIsSubmitting(true);
        let savedCourseForDashboard = null;

        // 3. Image Upload (mit automatischer Komprimierung) oder bestehendes Bild verwenden
        let imageUrl = initialData?.image_url || DEFAULT_COURSE_IMAGE;

        // Priorität: 1. Neues hochgeladenes Bild, 2. Aus Bibliothek gewähltes Bild, 3. Bestehendes Bild
        if (selectedExistingImage) {
            // Bestehendes Bild aus Bibliothek verwenden (spart Speicherplatz!)
            imageUrl = selectedExistingImage;
        } else {
            const imageFile = formData.get('courseImage');
            if (imageFile && imageFile.size > 0) {
                // Neues Bild komprimieren
                const compressedFile = await compressImage(imageFile);

                // Hash berechnen für Deduplizierung
                const imageHash = await computeImageHash(compressedFile);

                // Prüfen ob Bild mit diesem Hash bereits existiert
                const existingUrl = await getExistingImageByHash(imageHash);
                if (existingUrl) {
                    // Bild existiert bereits - wiederverwenden
                    imageUrl = existingUrl;
                } else {
                    // Neues Bild mit Hash als Dateiname hochladen
                    try {
                        imageUrl = await uploadImageWithHash(compressedFile, imageHash);
                    } catch (uploadError) {
                        showNotification("Bild-Upload fehlgeschlagen: " + uploadError.message);
                        clearPendingCategorySuggestion();
                        setIsSubmitting(false);
                        return;
                    }
                }
            }
        }

        // Unsplash-Bild in eigenen Storage importieren (Datenschutz)
        if (isUnsplashUrl(imageUrl)) {
            try {
                imageUrl = await importUnsplashImage(imageUrl);
            } catch (importErr) {
                console.warn('Unsplash-Import fehlgeschlagen:', importErr);
            }
        }

        // 4. Determine Main Location/Date (public label)
let publicLocationLabel = "";
let mainCanton = "";
let mainDate = null;

if (bookingType === 'platform' || activeLocationMode === 'events') {
    const sortedEvents = [...eventsForPersistence].sort((a, b) => a.start_date.localeCompare(b.start_date));
    const firstEvent = sortedEvents[0];
    if (firstEvent) {
        mainDate = firstEvent.start_date;
        mainCanton = firstEvent.canton || (fallbackCantons.length > 0 ? fallbackCantons[0] : '');
        publicLocationLabel = firstEvent.city || mainCanton || "";
    }
    if (!publicLocationLabel && fallbackCantons.length > 0) {
        mainCanton = mainCanton || fallbackCantons[0];
        publicLocationLabel = fallbackCantons.join(', ');
    }
} else {
    // lead/flex in locations mode: derive public label from first presence location
    const firstPresence = effectiveLocations.find(l => l.type === 'presence');
    const firstLoc = firstPresence || effectiveLocations[0];
    if (firstLoc?.type === 'presence') {
        mainCanton = firstLoc.canton || '';
        publicLocationLabel = firstLoc.city || firstLoc.canton || '';
    } else if (firstLoc?.type === 'online') {
        mainCanton = '';
        publicLocationLabel = 'Online';
    } else if (firstLoc?.type === 'ausland') {
        mainCanton = 'Ausland';
        publicLocationLabel = 'Ausland';
    }
    mainDate = null;
}


        // 5. Build Object - Safe access guards
        // Get numeric IDs for v2 schema
        const primaryIds = getCategoryIds(catType, catArea, catSpec, catFocus);
        if (isV2 && !primaryIds.level3_id && finalStatus === 'published') {
            window.alert("Die Kategorie konnte nicht eindeutig der aktuellen Taxonomie zugeordnet werden. Bitte wähle die Kategorie erneut aus und warte, bis die Taxonomie geladen ist.");
            clearPendingCategorySuggestion();
            setIsSubmitting(false);
            return;
        }

        const normalizedDeliveryTypes = getNormalizedDeliveryTypes({
            delivery_types: deliveryTypes,
            canton: mainCanton,
            address: publicLocationLabel,
    course_events: eventsForPersistence
        });

        const normalizedCategoryType = normalizeCategoryType(catType);

        // «Preis auf Anfrage»: neu gewählt → price NULL. Ein bestehender Kurs,
        // der mit price 0 (ohne Begründung) geladen wurde und dessen Preisfeld
        // unberührt blieb, behält seinen gespeicherten Wert 0.
        const isPriceOnRequest = bookingType === 'lead' && priceOnRequest;
        const priceValue = isPriceOnRequest
            ? (price !== '' && Number(price) === 0 ? 0 : null)
            : (price !== '' ? Number(price) : null);
        const freeReasonValue = !isPriceOnRequest && priceValue === 0 && freeReason.trim()
            ? freeReason.trim()
            : null;

        const newCourse = {
            title: titleVal,
            instructor_name: user?.name || initialData?.instructor_name || '',
            price: priceValue,
            languages: courseLanguages, // Array of languages
            rating: initialData?.rating || 0,
            category: catType && catArea ? `${catType} | ${catArea}` : null,
            // Legacy text fields (keep for backward compatibility)
            category_type: normalizedCategoryType,
            category_area: catArea || null,
            category_specialty: catSpec || null,
            category_focus: catFocus || null,
            // V2 numeric ID fields (legacy v2 schema)
            category_type_id: primaryIds.type_id,
            category_area_id: primaryIds.area_id,
            category_specialty_id: primaryIds.specialty_id,
            category_focus_id: primaryIds.focus_id,
            // Consolidated schema fields (new)
            category_level3_id: primaryIds.level3_id,
            category_level4_id: primaryIds.level4_id,
            category_paths: cleanedCategories,
            booking_type: bookingType,
            ticket_limit_30d: ticketLimit30d ? Number(ticketLimit30d) : null,
            external_link: null,
            level: level,
            delivery_types: normalizedDeliveryTypes,
            target_age_groups: [],
            canton: mainCanton,
            address: publicLocationLabel, // öffentliche "Label"-Location (ohne Strasse)
            start_date: mainDate,
            image_url: imageUrl,
            description: descriptionVal,
            keywords: keywordsVal,
            objectives: objectivesList,
            prerequisites: prerequisitesVal,
            // The editor currently presents count and length as one combined
            // field. Keep an existing structured count when the legacy count
            // state is empty, otherwise an unrelated edit silently erased it.
            session_count: sessionCount || initialData?.session_count || null,
            session_length: sessionLength || null,
            price_info: priceInfo || null,
            provider_url: providerUrl,
            user_id: user?.id || initialData?.user_id,
            is_pro: user?.is_professional ?? initialData?.is_pro ?? false,
            status: finalStatus,
            beruf_saeulen: (catType === 'professionell' || catType === 'beruflich') && berufSaeulen.length > 0 ? berufSaeulen : null,
            // Always send these fields explicitly. This updates a changed
            // value reliably and also handles legacy category values such as
            // `privat_hobby` after normalization.
            privat_kursart: normalizedCategoryType === 'privat' ? (privatKursart || null) : null,
            kinder_kursart: normalizedCategoryType === 'kinder' ? (kinderKursart || null) : null,
            min_age: minAge ? Number(minAge) : null,
            requires_guardian_booking: requiresGuardianBooking,
            // Direktbuchung/Flex wie bisher; neu auch für Anfrage-Kurse mit
            // ausdrücklichem Preis 0 (Grundlage der Lead-Freischaltungsstaffel).
            free_reason: (bookingType === 'platform' || bookingType === 'platform_flex')
                ? ((Number(price) === 0 || !price) ? freeReason.trim() : null)
                : freeReasonValue
        };

        const consolidatedCategories = cleanedCategories
            .map((cat, idx) => {
                const catIds = getCategoryIds(cat.type, cat.area, cat.specialty, cat.focus);
                return {
                    level3_id: catIds.level3_id,
                    level4_id: catIds.level4_id || null,
                    is_primary: idx === 0
                };
            })
            .filter(cat => cat.level3_id != null);

        // 6. DB Operations
        let activeCourseId = initialData?.id ?? createdCourseIdRef.current;
        let error;

        if (isAdminImpersonating) {
            try {
                const result = await saveCourseViaAdmin({
                    coursePayload: newCourse,
                    courseId: activeCourseId,
                    validEvents: eventsForPersistence,
                    categories: consolidatedCategories,
                    locations: effectiveLocations,
                    bookingType,
                    locationMode: activeLocationMode
                });
                activeCourseId = result.courseId;
                createdCourseIdRef.current = activeCourseId;
                savedCourseForDashboard = result.course || { id: activeCourseId, ...newCourse };
                onCourseSaved?.(savedCourseForDashboard);
                showNotification(activeCourseId && initialData?.id ? "Kurs aktualisiert!" : t.success_msg);
            } catch (adminError) {
                error = adminError;
            }
        } else if (activeCourseId) {
            const { data: updatedCourse, error: err } = await supabase
                .from('courses')
                .update(newCourse)
                .eq('id', activeCourseId)
                .select('id')
                .maybeSingle();
            error = err || (!updatedCourse
                ? new Error('Der Kurs konnte nicht aktualisiert werden. Bitte prüfe deine Berechtigung für diesen Kurs und versuche es erneut.')
                : null);
        } else {
            const { data: inserted, error: err } = await supabase
                .from('courses')
                .insert([newCourse])
                .select('id')
                .maybeSingle();
            if (inserted) {
                activeCourseId = inserted.id;
                // Sofort merken: schlägt ein Folgeschritt fehl, aktualisiert der
                // nächste Speicherversuch diesen Kurs, statt einen zweiten anzulegen.
                createdCourseIdRef.current = activeCourseId;
            }
            error = err || (!inserted
                ? new Error('Der Kurs konnte nicht erstellt werden. Bitte versuche es erneut.')
                : null);
        }

        if (error) { 
            console.error(error); 
            showNotification("Fehler: " + error.message); 
            clearPendingCategorySuggestion();
            setIsSubmitting(false);
            return; 
        } 



        // 7. Update Events Table (platform always; lead/flex when in events mode)
        if (!isAdminImpersonating && activeCourseId && (bookingType === 'platform' || activeLocationMode === 'events')) {
            // Dedupe check: no two events may share (start_date, location, canton)
            const eventKeys = eventsForPersistence.map(ev =>
                `${ev.start_date}|${ev.location || ''}|${ev.canton || (fallbackCantons.length > 0 ? fallbackCantons[0] : '')}`
            );
            const dupeIdx = eventKeys.findIndex((k, i) => eventKeys.indexOf(k) !== i);
            if (dupeIdx !== -1) {
                showNotification("Zwei Termine haben dasselbe Startdatum, denselben Ort und Kanton. Bitte passe einen der Termine an.");
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            const existingEventIds = eventsForPersistence.map(ev => ev.id).filter(Boolean);

            const { data: existingEvents, error: existingEventsError } = await supabase
                .from('course_events')
                .select('id')
                .eq('course_id', activeCourseId);

            if (existingEventsError) {
                console.error(existingEventsError);
                showNotification("Fehler beim Laden der Termine: " + existingEventsError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            const eventIdsToDelete = (existingEvents || [])
                .map(ev => ev.id)
                .filter(id => !existingEventIds.includes(id));

            if (eventIdsToDelete.length > 0) {
                const { error: deleteError } = await supabase
                    .from('course_events')
                    .delete()
                    .in('id', eventIdsToDelete);

                if (deleteError) {
                    console.error(deleteError);
                    showNotification("Termine mit bestehenden Buchungen können nicht gelöscht werden. Bitte passe den Termin an, statt ihn zu entfernen.");
                    clearPendingCategorySuggestion();
                    setIsSubmitting(false);
                    return;
                }
            }

            for (const ev of eventsForPersistence) {
                const eventPayload = {
                    course_id: activeCourseId,
                    start_date: ev.start_date,
                    end_date: ev.end_date || null,
                    location: ev.location,
                    canton: ev.type === 'online' ? null : ev.type === 'ausland' ? 'Ausland' : (ev.canton || null),
                    schedule_description: ev.schedule_description,
                    max_participants: parseInt(ev.max_participants) || 0
                };

                if (ev.id) {
                    const { error: updateEventError } = await supabase
                        .from('course_events')
                        .update(eventPayload)
                        .eq('id', ev.id);

                    if (updateEventError) {
                        console.error(updateEventError);
                        const msg = updateEventError.message?.includes('course_events_dedupe_uq')
                            ? "Zwei Termine dürfen nicht dasselbe Startdatum, denselben Ort und Kanton haben."
                            : "Fehler beim Aktualisieren eines Termins: " + updateEventError.message;
                        showNotification(msg);
                        clearPendingCategorySuggestion();
                        setIsSubmitting(false);
                        return;
                    }
                } else {
                    const { error: insertEventError } = await supabase
                        .from('course_events')
                        .insert(eventPayload);

                    if (insertEventError) {
                        console.error(insertEventError);
                        const msg = insertEventError.message?.includes('course_events_dedupe_uq')
                            ? "Zwei Termine dürfen nicht dasselbe Startdatum, denselben Ort und Kanton haben."
                            : "Fehler beim Erstellen eines Termins: " + insertEventError.message;
                        showNotification(msg);
                        clearPendingCategorySuggestion();
                        setIsSubmitting(false);
                        return;
                    }
                }
            }
        } else if (!isAdminImpersonating && activeCourseId && bookingType !== 'platform' && activeLocationMode === 'locations') {
            // Lead/flex switched to "Feste Standorte": delete any lingering events so the course
            // reloads in locations mode next time (mode is inferred from whether events exist in DB).
            const { error: deleteStaleEventsError } = await supabase
                .from('course_events')
                .delete()
                .eq('course_id', activeCourseId);
            if (deleteStaleEventsError) {
                console.error(deleteStaleEventsError);
                showNotification("Fehler beim Bereinigen der Termine: " + deleteStaleEventsError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }
        }

        // 7b. Save course_locations (all booking types)
        // In 'locations' mode (lead/flex only): save from locations state
        // In 'events' mode (platform + lead/flex): mirror unique cantons from events for search filters
        // Note: platform courses previously skipped this block, leaving stale locations in DB.
        if (!isAdminImpersonating && activeCourseId) {
            // Delete all existing locations for this course, then re-insert
            const { error: deleteLocationsError } = await supabase
                .from('course_locations')
                .delete()
                .eq('course_id', activeCourseId);

            if (deleteLocationsError) {
                console.error(deleteLocationsError);
                showNotification("Fehler beim Aktualisieren der Standorte: " + deleteLocationsError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            let locationPayloads = [];

            if (activeLocationMode === 'locations' && bookingType !== 'platform') {
                // Feste Standorte (lead/flex only): save full address from locations state
                locationPayloads = effectiveLocations.map((loc, i) => ({
                    course_id: activeCourseId,
                    location_type: loc.type,
                    street: loc.type === 'presence' ? (loc.street?.trim() || null)
                          : loc.type === 'ausland' ? (loc.location_abroad?.trim() || null) : null,
                    city: loc.type === 'presence' ? (loc.city?.trim() || null) : null,
                    canton: loc.type === 'presence' ? (loc.canton || null) : (loc.type === 'ausland' ? 'Ausland' : null),
                    sort_order: i
                }));
            } else {
                // Events mode (platform + lead/flex): mirror the structured
                // presence address from each event. This keeps provider
                // editing and preview queries from losing street/city data
                // when course_locations is reloaded.
                const seen = new Set();
                locationPayloads = eventsForPersistence
                    .filter(ev => {
                        if (ev.type !== 'presence' || !ev.canton) return false;
                        const key = `${ev.street?.trim() || ''}|${ev.city?.trim() || ''}|${ev.canton}`;
                        if (seen.has(key)) return false;
                        seen.add(key);
                        return true;
                    })
                    .map((ev, i) => ({
                        course_id: activeCourseId,
                        location_type: 'presence',
                        street: ev.street?.trim() || null,
                        city: ev.city?.trim() || null,
                        canton: ev.canton,
                        sort_order: i
                    }));
            }

            if (locationPayloads.length > 0) {
                const { error: locError } = await supabase.from('course_locations').insert(locationPayloads);
                if (locError) {
                    console.error(locError);
                    showNotification("Fehler beim Speichern der Standorte: " + locError.message);
                    clearPendingCategorySuggestion();
                    setIsSubmitting(false);
                    return;
                }
            }
        }

        // 8. Update course_category_assignments junction table (for Zweitkategorien support)
        if (!isAdminImpersonating && activeCourseId) {
            const { error: deleteCategoriesError } = await supabase
                .from('course_category_assignments')
                .delete()
                .eq('course_id', activeCourseId);

            if (deleteCategoriesError) {
                console.error(deleteCategoriesError);
                showNotification("Fehler beim Aktualisieren der Kategorien: " + deleteCategoriesError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            // Filter categories that have valid level3_id
            const dbCategories = consolidatedCategories.map(cat => ({
                course_id: activeCourseId,
                level3_id: cat.level3_id,
                level4_id: cat.level4_id,
                is_primary: cat.is_primary
            }));

            if (dbCategories.length > 0) {
                const { error: catErr } = await supabase
                    .from('course_category_assignments')
                    .insert(dbCategories);

                if (catErr) {
                    console.error('Kategorie-Zuordnung konnte nicht gespeichert werden:', catErr);
                    showNotification("Fehler beim Speichern der Kategorien: " + catErr.message);
                    clearPendingCategorySuggestion();
                    setIsSubmitting(false);
                    return;
                }
            } else {
                console.warn('Keine gueltige Kategorie zum Speichern — alle level3_id waren leer.');
            }
        }

        // A missing category is allowed for drafts. When the provider used the
        // combined action, send the suggestion only after the draft has a real
        // course ID so the admin queue can link back to it.
        const pendingCategorySuggestion = pendingCategorySuggestionRef.current;
        let categorySuggestionError = null;
        if (pendingCategorySuggestion && activeCourseId) {
            pendingCategorySuggestionRef.current = null;
            try {
                await sendCategorySuggestion({
                    courseId: activeCourseId,
                    subject: pendingCategorySuggestion.subject,
                    message: pendingCategorySuggestion.message
                });
            } catch (suggestionError) {
                console.error('Category suggestion error:', suggestionError);
                categorySuggestionError = suggestionError;
            }
        }

        // Related-table synchronization can restore an older course snapshot
        // in legacy data flows. Re-apply the complete provider payload after
        // all related writes and use the persisted row for the dashboard state.
        if (!isAdminImpersonating && activeCourseId) {
            const { data: finalCourse, error: finalCourseError } = await supabase
                .from('courses')
                .update(newCourse)
                .eq('id', activeCourseId)
                .select('id')
                .maybeSingle();

            if (finalCourseError || !finalCourse) {
                const saveError = finalCourseError || new Error('Der Kurs konnte nicht abschliessend gespeichert werden. Bitte prüfe deine Berechtigung für diesen Kurs und versuche es erneut.');
                console.error(saveError);
                showNotification("Fehler beim abschliessenden Speichern: " + saveError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            const { data: savedCourse, error: savedCourseError } = await supabase
                .from('courses')
                .select('*, course_events(*, bookings(count)), course_locations(*)')
                .eq('id', activeCourseId)
                .single();

            if (savedCourseError) {
                console.error(savedCourseError);
                showNotification("Fehler beim erneuten Laden des Kurses: " + savedCourseError.message);
                clearPendingCategorySuggestion();
                setIsSubmitting(false);
                return;
            }

            onCourseSaved?.(savedCourse);
            savedCourseForDashboard = savedCourse;
        }

        // Clear draft after successful save
        try {
            sessionStorage.removeItem(draftKey);
        } catch (e) {
            console.warn('Failed to clear draft:', e);
        }
        setIsDirty(false);

        if (categorySuggestionError) {
            showNotification('Entwurf gespeichert, aber der Kategorie-Vorschlag konnte nicht gesendet werden. Du kannst ihn beim nächsten Bearbeiten erneut senden.', 'error');
        } else if (isDraftAndSuggest) {
            showNotification('Entwurf und Kategorie-Vorschlag wurden gespeichert.');
        } else {
            showNotification(initialData?.id ? "Kurs aktualisiert!" : t.success_msg);
        }
        await refreshCoursesAfterMutation(fetchCourses, {
            followupDelayMs: finalStatus === 'published' ? 600 : 0,
            // A normal Supabase refresh cannot see provider drafts while an
            // admin is impersonating a provider. Refresh the protected admin
            // response so the editor never reopens stale course metadata.
            refresh: isAdminImpersonating ? refreshImpersonatedData : undefined
        });
        // The refresh can race with the save response and return an older
        // impersonated dashboard snapshot. Re-apply the authoritative save
        // response, including its related events and locations, before the
        // editor is closed and the dashboard becomes visible.
        if (savedCourseForDashboard) onCourseSaved?.(savedCourseForDashboard);
        setEditingCourse(null);
        sessionStorage.setItem('dashOpenTab', 'kursangebot');
        setView('dashboard');
        setIsSubmitting(false);
    };

    // Safety Render if User Missing
    if (!user?.id && !initialData) {
        return (
            <div className="max-w-4xl mx-auto px-4 py-12 text-center">
                <div className="bg-white p-8 rounded-2xl shadow-xl border-t-4 border-gray-300">
                    <p className="text-gray-600 text-lg">Bitte einloggen, um einen Kurs zu erstellen.</p>
                </div>
            </div>
        );
    }

    // Compute missing required fields for the Section 6 indicator
    const isKinder = normalizeCategoryType(categories[0]?.type) === 'kinder';
    // «Kinder & Jugend» irgendwo gewählt (auch als Zusatzkategorie): Das
    // Mindestalter steht dann nur oben bei der Kategorie, nie doppelt.
    const hasKinderCategory = categories.some(row => normalizeCategoryType(row?.type) === 'kinder');
    const hasCompletePrimaryCategory = Boolean(categories[0]?.type && categories[0]?.area && categories[0]?.specialty);
    const missingRequiredFields = [];
    if (!title.trim()) missingRequiredFields.push('Kurstitel');
    if (!description.trim()) missingRequiredFields.push('Beschreibung');
    if (!categories[0]?.area) missingRequiredFields.push('Bereich (Kategorie)');
    else if (!categories[0]?.specialty) missingRequiredFields.push('Spezialgebiet (Kategorie)');
    if (!imagePreview && !selectedExistingImage && !initialData?.image_url) missingRequiredFields.push('Kursbild');
    // Ort/Termine je nach Modus
    if (bookingType === 'platform' || locationMode === 'events') {
        if (visibleEvents.filter(ev => ev.start_date).length === 0 && events.filter(ev => ev.start_date).length === 0) {
            missingRequiredFields.push('Mindestens ein Termin mit Datum');
        }
    } else if (locationMode === 'locations' && bookingType !== 'platform') {
        if (deliveryTypes.length === 0) {
            missingRequiredFields.push('Format (Vor Ort, Online Live oder Selbststudium)');
        } else if (hasPresenceFormat) {
            const hasValidLoc = locations.some(l => (l.type === 'presence' && l.canton) || l.type === 'ausland');
            if (!hasValidLoc) missingRequiredFields.push('Kanton des Kursorts');
        }
    }
    if (isKinder && !minAge) missingRequiredFields.push('Mindestalter (Kinderkurs)');

    // Buchungsart-Auswahl nur noch für bestehende Direktbuchungs-/Flex-Kurse.
    const showLegacyBookingTypes = Boolean(initialData?.booking_type && initialData.booking_type !== 'lead');
    const priceOnRequestActive = bookingType === 'lead' && priceOnRequest;
    const showFreeReason = !priceOnRequestActive && price !== '' && Number(price) === 0;
    const isPaidTier = PAID_TIERS.includes(packageTier);

    const renderCategoryRow = (row, idx) => (
        <div key={idx} className="bg-white/60 p-4 rounded-lg border border-orange-200/60">
            {idx > 0 && (
                <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-bold text-orange-900">Kategorie {idx + 1} (Optional)</span>
                    <button
                        type="button"
                        onClick={() => removeCategoryRow(idx)}
                        className="text-red-600 text-xs hover:underline flex items-center"
                    >
                        <Trash2 className="w-3 h-3 mr-1" /> Entfernen
                    </button>
                </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                    <span className="text-xs text-gray-500 block mb-1">Typ {idx === 0 ? '*' : ''}</span>
                    <select
                        name={`category_type_${idx}`}
                        aria-label={`Typ (Kategorie ${idx + 1})`}
                        value={row.type}
                        onChange={(e) => updateCategoryRow(idx, 'type', e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-primary bg-white text-sm"
                    >
                        {idx > 0 && <option value="">Bitte wählen...</option>}
                        {categoryTypeOptions.map(type => (
                            <option key={type.slug || type.id} value={type.slug || type.id}>{TYPE_DISPLAY_LABELS[type.slug] || type.label_de}</option>
                        ))}
                    </select>
                </div>
                <div>
                    <span className="text-xs text-gray-500 block mb-1">Bereich {idx === 0 ? '*' : ''}</span>
                    <select
                        name={`category_area_${idx}`}
                        aria-label={`Bereich (Kategorie ${idx + 1})`}
                        value={row.area}
                        onChange={(e) => updateCategoryRow(idx, 'area', e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-primary bg-white text-sm"
                        disabled={!row.type}
                    >
                        <option value="">Bitte wählen...</option>
                        {row.type && getAreasLocal(row.type).map(key => (
                            <option key={key} value={key}>{getAreaLabelLocal(row.type, key)}</option>
                        ))}
                    </select>
                </div>
                <div>
                    <span className="text-xs text-gray-500 block mb-1">Spezialgebiet {idx === 0 ? '*' : ''}</span>
                    <select
                        name={`category_specialty_${idx}`}
                        aria-label={`Spezialgebiet (Kategorie ${idx + 1})`}
                        value={row.specialty}
                        onChange={(e) => updateCategoryRow(idx, 'specialty', e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-primary bg-white text-sm"
                        disabled={!row.area}
                    >
                        <option value="">Bitte wählen...</option>
                        {row.type && row.area && getSpecialtiesLocal(row.type, row.area).map(spec => (
                            <option key={spec} value={spec}>{spec}</option>
                        ))}
                    </select>
                </div>
                <div>
                    <span className="text-xs text-gray-500 block mb-1">Fokus <span className="text-gray-400">(optional)</span></span>
                    <select
                        name={`category_focus_${idx}`}
                        aria-label={`Fokus (Kategorie ${idx + 1})`}
                        value={row.focus}
                        onChange={(e) => updateCategoryRow(idx, 'focus', e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-primary bg-white text-sm"
                        disabled={!row.specialty || getFocusOptions(row.type, row.area, row.specialty).length === 0}
                    >
                        <option value="">Optional...</option>
                        {row.type && row.area && row.specialty && getFocusOptions(row.type, row.area, row.specialty).map(f => (
                            <option key={f} value={f}>{f}</option>
                        ))}
                    </select>
                </div>
            </div>
        </div>
    );

    // Weitere (bestehende oder zusätzlich erfasste) Standorte — kompakt, ohne
    // eigene Präsenz/Online/Ausland-Umschaltung.
    const renderExtraLocation = (loc, i) => (
        <div key={`extra-location-${i}`} className="bg-gray-50 p-3 rounded-lg border border-gray-200">
            {loc.type === 'ausland' ? (
                <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Weiterer Standort im Ausland</label>
                    <input type="text" value={loc.location_abroad || ''} onChange={e => updateLocation(i, 'location_abroad', e.target.value)} placeholder="z.B. München, Deutschland" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                    <div className="md:col-span-4">
                        <label className="text-xs font-bold text-gray-500 uppercase">Weiterer Ort: PLZ / Ort</label>
                        <input type="text" value={loc.city || ''} onChange={e => updateLocation(i, 'city', e.target.value)} placeholder="3000 Bern" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                    </div>
                    <div className="md:col-span-3">
                        <label className="text-xs font-bold text-gray-500 uppercase">Kanton *</label>
                        <select value={loc.canton || ''} data-testid={`location-canton-${i + 1}`} onChange={e => updateLocation(i, 'canton', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none">
                            <option value="">Bitte wählen…</option>
                            {SWISS_CANTONS.filter(c => c !== "Ausland" && c !== "Online").map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                    </div>
                    <div className="md:col-span-5">
                        <label className="text-xs font-bold text-gray-500 uppercase">Strasse / Nr. <span className="normal-case font-normal">(optional)</span></label>
                        <input type="text" value={loc.street || ''} onChange={e => updateLocation(i, 'street', e.target.value)} placeholder="Musterstrasse 12" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                    </div>
                </div>
            )}
            <button type="button" onClick={() => removeLocation(i)} className="text-red-500 text-xs hover:underline flex items-center mt-2">
                <Trash2 className="w-3 h-3 mr-1" /> Entfernen
            </button>
        </div>
    );

    return (
    <div className="max-w-4xl mx-auto px-4 py-8 animate-in fade-in slide-in-from-bottom-4 duration-500 font-sans">
        <button onClick={handleBack} className="flex items-center text-gray-500 hover:text-gray-900 mb-6 transition-colors"><ArrowLeft className="w-4 h-4 mr-2" /> {t.btn_back_dash}</button>
        <div className="bg-white p-8 rounded-2xl shadow-xl border border-gray-200">
            <div className="mb-8 border-b pb-4"><h1 className="text-3xl font-bold text-dark font-heading">{initialData ? t.edit_course : t.create_course}</h1></div>
            
            <form ref={formRef} noValidate onSubmit={handlePublishCourse} className="space-y-8">
                {initialData && <input type="hidden" name="course_id" value={initialData.id} />}
                
                {/* === KI-SCHNELLSTART (optional, einklappbar) === */}
                <div className="rounded-xl border border-purple-200 bg-purple-50/60" data-testid="ai-quickstart">
                    <button
                        type="button"
                        onClick={() => setAiQuickOpen(v => !v)}
                        aria-expanded={aiQuickOpen}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left"
                    >
                        <span className="flex items-center gap-2 text-sm font-bold text-purple-900">
                            <Sparkles className="w-4 h-4 text-purple-600" aria-hidden="true" />
                            Schnellstart mit KI <span className="font-normal text-purple-700">(optional)</span>
                        </span>
                        {aiQuickOpen ? <ChevronUp className="w-4 h-4 text-purple-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-purple-500 shrink-0" />}
                    </button>
                    {aiQuickOpen && (
                        <div className="px-4 pb-4 space-y-3">
                            <label htmlFor="ai-quickstart-text" className="block text-sm text-purple-900">
                                Beschreibe deinen Kurs in 1–2 Sätzen (oder füge Text von deiner Website ein).
                            </label>
                            <textarea
                                id="ai-quickstart-text"
                                value={aiQuickText}
                                onChange={(e) => setAiQuickText(e.target.value)}
                                maxLength={4000}
                                rows={3}
                                placeholder="z. B. Töpferkurs für Einsteiger an vier Abenden in Winterthur – du drehst deine ersten Schalen an der Töpferscheibe."
                                className="w-full px-4 py-2 border rounded-lg bg-white focus:ring-2 focus:ring-purple-400 outline-none resize-y"
                            />
                            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                                <button
                                    type="button"
                                    onClick={handleAiPrefill}
                                    disabled={aiBusy !== null}
                                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700 transition disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                                >
                                    {aiBusy === 'prefill' ? <Loader className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}
                                    Mit KI vorausfüllen
                                </button>
                                <span className="text-xs text-purple-800/80">Füllt Titel, Beschreibung, Kategorie, Kursart und Suchbegriffe vor. Du kannst alles anpassen – gespeichert wird erst mit deinem Klick.</span>
                            </div>
                        </div>
                    )}
                </div>

                {/* === 1. KURSTITEL & BESCHREIBUNG === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">1. Kurstitel &amp; Beschreibung <span className="text-red-500">*</span></h2>
                </div>
                <div className="space-y-6">
                    <div>
                        <div className="flex justify-between items-baseline mb-1">
                            <label htmlFor="course-title" className="text-sm font-bold text-gray-700">{t.lbl_title} <span className="text-red-500">*</span></label>
                            <CharCount value={title} max={COURSE_FIELD_LIMITS.title} />
                        </div>
                        <input id="course-title" required type="text" name="title" value={title} maxLength={COURSE_FIELD_LIMITS.title} onChange={(e) => { setTitle(e.target.value); markDirty(); }} className="w-full px-4 py-3 text-lg border rounded-lg focus:ring-2 focus:ring-primary outline-none" />
                        <p className="text-xs text-gray-400 mt-1">Tipp: Bis zu 70 Zeichen werden in der Suche vollständig angezeigt (max. {COURSE_FIELD_LIMITS.title} Zeichen erlaubt).</p>
                    </div>
                    <div>
                        <div className="flex flex-wrap justify-between items-baseline gap-2 mb-1">
                            <label htmlFor="course-description" className="text-sm font-bold text-gray-700">{t.lbl_description} <span className="text-red-500">*</span></label>
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    onClick={handleAiDescribe}
                                    disabled={aiBusy !== null}
                                    className="inline-flex items-center gap-1 text-xs font-semibold text-purple-700 hover:text-purple-900 transition disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {aiBusy === 'describe' ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />}
                                    Mit KI ausformulieren
                                </button>
                                <CharCount value={description} max={COURSE_FIELD_LIMITS.description} />
                            </div>
                        </div>
                        <textarea id="course-description" required name="description" value={description} maxLength={COURSE_FIELD_LIMITS.description} onChange={(e) => { setDescription(e.target.value); markDirty(); }} rows="6" placeholder="Beschreibe deinen Kurs – oder gib ein paar Stichworte ein und klicke auf «Mit KI ausformulieren»." className="w-full px-4 py-3 border rounded-lg focus:ring-2 focus:ring-primary outline-none resize-y block"></textarea>
                    </div>
                </div>

                {/* === 2. KURSBILD === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">2. Kursbild <span className="text-red-500">*</span></h2>
                </div>
                <div>
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 p-4 rounded-xl border border-dashed border-gray-300">
                        {(imagePreview || selectedExistingImage || initialData?.image_url) && (
                            <div className="relative shrink-0">
                                <img
                                    src={imagePreview || selectedExistingImage || initialData.image_url}
                                    className="w-20 h-20 rounded-lg object-cover shadow-sm"
                                    alt="Kursbildvorschau"
                                />
                                {imagePreview && (
                                    <span className="absolute -top-1 -right-1 bg-green-500 text-white text-[10px] px-1.5 py-0.5 rounded-full font-bold">Neu</span>
                                )}
                                {selectedExistingImage && !imagePreview && (
                                    <span className="absolute -top-1 -right-1 bg-blue-500 text-white text-[10px] px-1.5 py-0.5 rounded-full font-bold">Bibliothek</span>
                                )}
                            </div>
                        )}
                        <div className="flex flex-wrap gap-3">
                            {/* onClick leert den Wert: Ohne das loest die Auswahl
                                DESSELBEN Bildes kein change-Ereignis aus, weil der
                                Wert des Feldes unveraendert bleibt. Wer ein Bild
                                waehlt, es wieder entfernt und dasselbe erneut
                                waehlt, sah bisher gar keine Reaktion. */}
                            <input type="file" id="courseImageInput" name="courseImage" accept="image/*" aria-label="Kursbild-Datei auswählen" onClick={(e) => { e.currentTarget.value = ''; }} onChange={handleImageChange} className="hidden" />
                            <label htmlFor="courseImageInput" className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-full text-sm font-medium text-gray-700 hover:bg-gray-100 hover:border-gray-400 cursor-pointer transition">
                                <Upload className="w-4 h-4" />
                                Bild hochladen
                            </label>
                            <button
                                type="button"
                                onClick={openImageLibrary}
                                className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-full text-sm font-medium text-gray-700 hover:bg-gray-100 hover:border-gray-400 transition"
                            >
                                <Images className="w-4 h-4" />
                                Aus Bibliothek wählen
                            </button>
                        </div>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">Erforderlich für Veröffentlichung. Lade ein neues Bild hoch oder wähle eines aus deiner Bibliothek.</p>
                </div>

                {/* === 3. KATEGORIE & KURSART === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">3. Kategorie &amp; Kursart <span className="text-red-500">*</span></h2>
                    <p className="text-sm text-gray-500 mt-0.5">Hilf Interessierten, deinen Kurs zu finden.</p>
                </div>
                <div className="bg-beige p-6 rounded-xl border border-orange-100 space-y-4">
                    {/* Kategorie-Schnellsuche: wählt Typ, Bereich und Spezialgebiet mit einem Klick */}
                    <div>
                        <label htmlFor="category-quick-search" className="text-xs font-bold text-gray-600 block mb-1">Kategorie schnell finden</label>
                        <div className="relative">
                            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                            <input
                                id="category-quick-search"
                                type="text"
                                value={categoryQuery}
                                onChange={(e) => setCategoryQuery(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        if (categoryMatches[0]) pickCategoryMatch(categoryMatches[0]);
                                    }
                                }}
                                autoComplete="off"
                                placeholder="z. B. Töpfern, Klavier, Excel eintippen…"
                                className="w-full pl-9 pr-3 py-2 border rounded-lg bg-white text-sm focus:ring-2 focus:ring-primary outline-none"
                            />
                        </div>
                        {normalizeSearchText(categoryQuery).length >= 2 && (
                            <div className="mt-2 bg-white border border-orange-200 rounded-lg divide-y divide-orange-100 overflow-hidden" data-testid="category-quick-results">
                                {categoryMatches.length === 0 ? (
                                    <p className="px-3 py-2 text-sm text-gray-500">Keine passende Kategorie gefunden. Wähle sie unten aus oder schlage eine vor.</p>
                                ) : categoryMatches.map(match => (
                                    <button
                                        key={`${match.type}|${match.area}|${match.specialty}|${match.focus}`}
                                        type="button"
                                        onClick={() => pickCategoryMatch(match)}
                                        className="w-full text-left px-3 py-2 text-sm hover:bg-orange-50 transition"
                                    >
                                        <span className="font-semibold text-gray-800">{match.focus ? `${match.specialty} › ${match.focus}` : match.specialty}</span>
                                        <span className="block text-xs text-gray-500">{match.typeLabel} › {match.areaLabel}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {renderCategoryRow(categories[0], 0)}

                    {!hasCompletePrimaryCategory && !isAdminImpersonating && (
                        <p className="text-xs text-gray-600">
                            Noch keine passende Kategorie gefunden?{' '}
                            <button
                                type="button"
                                onClick={() => setShowCategorySuggestionModal(true)}
                                className="font-semibold text-gray-800 underline underline-offset-2 hover:text-primary"
                            >
                                Kategorie vorschlagen und Entwurf speichern
                            </button>
                        </p>
                    )}

                    {/* Kursart: kompakte Auswahl. Bestehende Detailwerte (z. B.
                        «retreat_intensiv») bleiben erhalten, solange die Gruppe
                        nicht aktiv umgestellt wird. */}
                    {(categories[0]?.type === 'professionell' || categories[0]?.type === 'beruflich') && (
                        <div>
                            <span id="kursart-label" className="text-sm font-bold text-gray-700 block mb-2">Kursart <span className="font-normal text-gray-500">(Mehrfachauswahl möglich)</span></span>
                            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="kursart-label">
                                {BERUF_KURSART_GROUPS.map(group => (
                                    <ChoiceChip
                                        key={group.key}
                                        type="checkbox"
                                        testId={`kursart-${group.key}`}
                                        active={berufSaeulen.some(value => group.values.includes(value))}
                                        onChange={() => toggleBerufGroup(group)}
                                    >
                                        {group.label}
                                    </ChoiceChip>
                                ))}
                            </div>
                        </div>
                    )}
                    {categories[0]?.type === 'privat' && (
                        <div>
                            <span id="kursart-label" className="text-sm font-bold text-gray-700 block mb-2">Kursart</span>
                            <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="kursart-label">
                                {PRIVAT_KURSART_GROUPS.map(group => (
                                    <ChoiceChip
                                        key={group.key}
                                        name="privat_kursart_group"
                                        testId={`kursart-${group.key}`}
                                        active={isKursartGroupActive(group, privatKursart)}
                                        onChange={() => choosePrivatGroup(group)}
                                    >
                                        {group.label}
                                    </ChoiceChip>
                                ))}
                            </div>
                        </div>
                    )}
                    {categories[0]?.type === 'kinder' && (
                        <div>
                            <span id="kursart-label" className="text-sm font-bold text-gray-700 block mb-2">Kursart</span>
                            <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="kursart-label">
                                {KINDER_KURSART_GROUPS.map(group => (
                                    <ChoiceChip
                                        key={group.key}
                                        name="kinder_kursart_group"
                                        testId={`kursart-${group.key}`}
                                        active={isKursartGroupActive(group, kinderKursart)}
                                        onChange={() => chooseKinderGroup(group)}
                                    >
                                        {group.label}
                                    </ChoiceChip>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Kinder & Jugend: Mindestalter direkt hier (Pflicht bei Hauptkategorie) */}
                    {hasKinderCategory && (
                        <div>
                            <label htmlFor="course-min-age" className="block text-sm font-bold text-gray-700 mb-1">Mindestalter {isKinder ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(optional)</span>}</label>
                            <input
                                id="course-min-age"
                                type="number" min="0" max="18"
                                value={minAge}
                                onChange={(e) => { setMinAge(e.target.value); markDirty(); }}
                                placeholder="z. B. 6"
                                className="w-full md:w-1/3 px-4 py-2 border rounded-lg bg-white focus:ring-2 focus:ring-primary outline-none"
                            />
                            <p className="text-xs text-gray-500 mt-1">Ab welchem Alter ist der Kurs geeignet?</p>
                        </div>
                    )}
                </div>

                {/* === 4. PREIS === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">4. Preis (CHF)</h2>
                </div>
                <div className="space-y-4">
                    {/* Alte Buchungsarten nur für bestehende Direktbuchungs-/Flex-Kurse.
                        Neue Verzeichnis-Kurse sind immer «Anfrage». */}
                    {showLegacyBookingTypes && (
                        <div className="space-y-3">
                            <p className="text-sm text-gray-600">Dieser Kurs nutzt noch eine ältere Buchungsart. Sie bleibt erhalten; du kannst ihn jederzeit auf «Anfrage» umstellen.</p>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <label className={`border p-4 rounded-xl transition relative overflow-hidden ${!payoutReady ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${bookingType === 'platform' ? 'border-primary bg-orange-50 ring-1 ring-primary' : !payoutReady ? '' : 'hover:bg-gray-50'}`}>
                                    <div className="flex items-center mb-2"><input type="radio" name="bookingType" value="platform" checked={bookingType === 'platform'} disabled={!payoutReady} onChange={() => { setBookingType('platform'); markDirty(); }} className="mr-2 accent-primary"/> <span className="font-bold">Direktbuchung</span></div>
                                    <p className="text-xs text-gray-500">Mit festem Termin. Zahlung via KursNavi.</p>
                                </label>
                                <label className={`border p-4 rounded-xl transition relative overflow-hidden ${!payoutReady ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${bookingType === 'platform_flex' ? 'border-primary bg-orange-50 ring-1 ring-primary' : !payoutReady ? '' : 'hover:bg-gray-50'}`}>
                                    <div className="flex items-center mb-2"><input type="radio" name="bookingType" value="platform_flex" checked={bookingType === 'platform_flex'} disabled={!payoutReady} onChange={() => { setBookingType('platform_flex'); markDirty(); }} className="mr-2 accent-primary"/> <span className="font-bold">Flexibel</span></div>
                                    <p className="text-xs text-gray-500">Termin wird nach Buchung vereinbart. Zahlung via KursNavi.</p>
                                </label>
                                <label className={`cursor-pointer border p-4 rounded-xl transition ${bookingType === 'lead' ? 'border-primary bg-orange-50 ring-1 ring-primary' : 'hover:bg-gray-50'}`}>
                                    <div className="flex items-center mb-2"><input type="radio" name="bookingType" value="lead" checked={bookingType === 'lead'} onChange={() => { setBookingType('lead'); markDirty(); }} className="mr-2 accent-primary"/> <span className="font-bold">Anfrage</span></div>
                                    <p className="text-xs text-gray-500">Interessierte senden dir eine Nachricht. Keine Zahlung über KursNavi.</p>
                                </label>
                            </div>
                            {!payoutReady && (
                                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg">
                                    <p className="text-sm text-amber-800">
                                        Für Direktbuchungen und flexible Buchungen musst du zuerst deine <button type="button" onClick={() => { sessionStorage.setItem('dashOpenTab', 'profile'); sessionStorage.setItem('dashScrollTo', 'auszahlungen'); setView('dashboard'); }} className="underline font-semibold hover:text-amber-900">Auszahlung einrichten</button>. Für Anfrage-Kurse ist keine Einrichtung nötig.
                                    </p>
                                </div>
                            )}
                            {(bookingType === 'platform' || bookingType === 'platform_flex') && (
                                <div className="md:w-1/2">
                                    <label className="block text-sm font-bold text-gray-700 mb-1">Max. Buchungen pro 30 Tage</label>
                                    <input type="number" min="1" name="ticketLimit30d" value={ticketLimit30d} onChange={(e) => { setTicketLimit30d(e.target.value); markDirty(); }} placeholder="Leer = unbegrenzt" className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none" />
                                    <p className="text-xs text-gray-500 mt-1">Begrenzt die Anzahl Buchungen in 30 Tagen.</p>
                                </div>
                            )}
                        </div>
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-end gap-3 sm:gap-6">
                        <div className="w-full sm:w-56">
                            <label htmlFor="course-price" className="block text-sm font-bold text-gray-700 mb-1">
                                Preis (CHF) {(bookingType === 'platform' || bookingType === 'platform_flex') && <span className="text-red-500">*</span>}
                            </label>
                            <input
                                id="course-price"
                                type="number"
                                min="0"
                                name="price"
                                value={priceOnRequestActive ? '' : price}
                                disabled={priceOnRequestActive}
                                onChange={(e) => { setPrice(e.target.value); markDirty(); }}
                                placeholder={priceOnRequestActive ? 'auf Anfrage' : 'z. B. 150'}
                                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-400"
                            />
                        </div>
                        {bookingType === 'lead' && (
                            <label className="flex items-center gap-2 text-sm text-gray-700 sm:pb-2.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={priceOnRequest}
                                    onChange={(e) => {
                                        const checked = e.target.checked;
                                        setPriceOnRequest(checked);
                                        if (checked) { setPrice(''); setFreeReason(''); }
                                        markDirty();
                                    }}
                                    className="rounded text-primary focus:ring-primary"
                                />
                                Preis auf Anfrage
                            </label>
                        )}
                    </div>
                    {showFreeReason && (
                        <div className="md:w-2/3">
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-free-reason" className="text-sm font-bold text-gray-700">Warum kostenlos? <span className="text-red-500">*</span></label>
                                <CharCount value={freeReason} max={COURSE_FIELD_LIMITS.freeReason} />
                            </div>
                            <input
                                id="course-free-reason"
                                type="text"
                                name="freeReason"
                                value={freeReason}
                                maxLength={COURSE_FIELD_LIMITS.freeReason}
                                onChange={(e) => { setFreeReason(e.target.value); markDirty(); }}
                                placeholder="z. B. Schnupperlektion, Probetraining, ehrenamtliches Angebot"
                                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none"
                            />
                        </div>
                    )}
                </div>

                {/* === 5. FORMAT & ORT === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">5. Format &amp; Ort <span className="text-red-500">*</span></h2>
                    <p className="text-sm text-gray-500 mt-0.5">Wie findet dein Kurs statt? Mehrfachauswahl möglich.</p>
                </div>
                <div className="space-y-4">
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Format">
                        {FORMAT_OPTIONS.map(option => (
                            <ChoiceChip
                                key={option.key}
                                type="checkbox"
                                testId={`format-${option.key}`}
                                active={deliveryTypes.includes(option.key)}
                                onChange={() => toggleDeliveryType(option.key)}
                            >
                                {option.label}
                            </ChoiceChip>
                        ))}
                    </div>

                    {hasPresenceFormat && bookingType !== 'platform' && (
                        <div className="border border-gray-200 rounded-xl p-4 space-y-3" data-testid="main-location">
                            <h3 className="text-sm font-bold text-gray-800 flex items-center">
                                <MapPin className="w-4 h-4 mr-2 text-gray-500" aria-hidden="true" /> Kursort
                            </h3>
                            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                                <div className="md:col-span-4">
                                    <label htmlFor="main-location-city" className="text-xs font-bold text-gray-500 uppercase">PLZ / Ort</label>
                                    <input id="main-location-city" type="text" value={mainLocation.city || ''} onChange={(e) => updateMainLocation('city', e.target.value)} placeholder="8000 Zürich" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                </div>
                                <div className="md:col-span-3">
                                    <label htmlFor="main-location-canton" className="text-xs font-bold text-gray-500 uppercase">Kanton *</label>
                                    <select id="main-location-canton" data-testid="location-canton-0" value={mainLocation.canton || ''} onChange={(e) => updateMainLocation('canton', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none">
                                        <option value="">Bitte wählen…</option>
                                        {SWISS_CANTONS.filter(c => c !== "Ausland" && c !== "Online").map(c => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                </div>
                                <div className="md:col-span-5">
                                    <label htmlFor="main-location-street" className="text-xs font-bold text-gray-500 uppercase">Strasse / Nr. <span className="normal-case font-normal">(optional)</span></label>
                                    <input id="main-location-street" type="text" value={mainLocation.street || ''} onChange={(e) => updateMainLocation('street', e.target.value)} placeholder="Musterstrasse 12" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                </div>
                            </div>
                            {locations.map((loc, i) => (i === mainLocationIndex || loc.type === 'online') ? null : renderExtraLocation(loc, i))}
                            <button type="button" onClick={addLocation} className="text-xs text-gray-500 hover:text-gray-800 underline underline-offset-2 transition">
                                + Weiteren Standort hinzufügen
                            </button>
                        </div>
                    )}
                    {!hasPresenceFormat && deliveryTypes.length > 0 && bookingType !== 'platform' && (
                        <p className="text-sm text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                            Kein Ort nötig – dein Kurs findet {deliveryTypes.includes('online_live') ? 'online' : 'im Selbststudium'} statt.
                        </p>
                    )}
                </div>

                {/* === 6. TERMINE (optional) === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">
                        6. Termine {bookingType !== 'platform' && <span className="text-gray-400 text-sm font-normal ml-1">(optional)</span>}
                    </h2>
                </div>
                {bookingType !== 'platform' ? (
                    <div className="space-y-4">
                        <label className="flex items-center justify-between gap-4 p-4 rounded-xl border border-gray-200 cursor-pointer">
                            <span>
                                <span className="block text-sm font-bold text-gray-800">Konkrete Daten angeben?</span>
                                <span className="block text-xs text-gray-500 mt-0.5">
                                    {locationMode === 'events' ? 'Dein Kurs findet an bestimmten Daten statt.' : 'Aus: Laufend oder auf Anfrage – kein festes Datum nötig.'}
                                </span>
                            </span>
                            <input
                                type="checkbox"
                                role="switch"
                                data-testid="toggle-concrete-dates"
                                checked={locationMode === 'events'}
                                onChange={(e) => setConcreteDates(e.target.checked)}
                                className="sr-only peer"
                            />
                            <span aria-hidden="true" className="relative shrink-0 w-11 h-6 rounded-full bg-gray-300 peer-checked:bg-primary transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5" />
                        </label>

                        {locationMode === 'events' && (
                            <div className="space-y-3">
                                <p className="text-xs text-gray-500">Leere Termine werden nicht gespeichert. Jeder Termin übernimmt automatisch den Kursort von oben.</p>
                                {events.map((ev, i) => {
                                    const evType = ev.type || 'presence';
                                    return (
                                        <div key={ev.id || i} className="bg-gray-50 p-4 rounded-lg border border-gray-200 flex flex-col gap-3">
                                            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                                                <div>
                                                    <label className="text-xs font-bold text-gray-500 uppercase">Startdatum</label>
                                                    <input type="date" value={ev.start_date} onChange={e => updateEvent(i, 'start_date', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                </div>
                                                <div>
                                                    <label className="text-xs font-bold text-gray-500 uppercase">Enddatum (optional)</label>
                                                    <input type="date" value={ev.end_date || ''} min={ev.start_date || undefined} onChange={e => updateEvent(i, 'end_date', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                </div>
                                                <div className="md:col-span-2">
                                                    <div className="flex justify-between items-baseline">
                                                        <label className="text-xs font-bold text-gray-500 uppercase">Zeit / Details (Optional)</label>
                                                        <CharCount value={ev.schedule_description} max={COURSE_FIELD_LIMITS.scheduleDescription} />
                                                    </div>
                                                    <input type="text" value={ev.schedule_description} maxLength={COURSE_FIELD_LIMITS.scheduleDescription} onChange={e => updateEvent(i, 'schedule_description', e.target.value)} placeholder="z.B. Sa & So, 09:00 – 17:00" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                </div>
                                            </div>
                                            {ev.showLoc && (
                                                <div>
                                                    {evType === 'presence' && (
                                                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                                                            <div className="md:col-span-5">
                                                                <label className="text-xs font-bold text-gray-500 uppercase">Strasse / Nr.</label>
                                                                <input type="text" value={ev.street} onChange={e => updateEvent(i, 'street', e.target.value)} placeholder="Musterstrasse 12" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                            </div>
                                                            <div className="md:col-span-4">
                                                                <label className="text-xs font-bold text-gray-500 uppercase">PLZ / Ort</label>
                                                                <input type="text" value={ev.city} onChange={e => updateEvent(i, 'city', e.target.value)} placeholder="8000 Zürich" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                            </div>
                                                            <div className="md:col-span-3">
                                                                <label className="text-xs font-bold text-gray-500 uppercase">Kanton</label>
                                                                <select value={ev.canton} onChange={e => updateEvent(i, 'canton', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none">
                                                                    <option value="">Bitte wählen…</option>
                                                                    {SWISS_CANTONS.filter(c => c !== "Ausland" && c !== "Online").map(c => <option key={c} value={c}>{c}</option>)}
                                                                </select>
                                                            </div>
                                                        </div>
                                                    )}
                                                    {evType === 'ausland' && (
                                                        <div>
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Adresse im Ausland (Optional)</label>
                                                            <input type="text" value={ev.location_abroad || ''} onChange={e => updateEvent(i, 'location_abroad', e.target.value)} placeholder="z.B. München, Deutschland" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none" />
                                                        </div>
                                                    )}
                                                    {evType === 'online' && (
                                                        <p className="text-sm text-gray-500">Online-Termin – keine Adresse erforderlich.</p>
                                                    )}
                                                </div>
                                            )}
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => toggleEventOwnLocation(i)}
                                                    className="text-xs text-gray-500 hover:text-gray-800 underline underline-offset-2 transition"
                                                >
                                                    {ev.showLoc ? 'Kursort von oben übernehmen' : 'Anderer Ort für diesen Termin'}
                                                </button>
                                                <button type="button" onClick={() => removeEvent(i)} className="text-red-500 text-xs hover:underline flex items-center"><Trash2 className="w-3 h-3 mr-1" /> Entfernen</button>
                                            </div>
                                        </div>
                                    );
                                })}
                                <button type="button" onClick={addEvent} className="flex items-center text-sm text-gray-600 hover:text-gray-900 border border-gray-300 px-3 py-1.5 rounded-full hover:bg-gray-50 transition"><Plus className="w-4 h-4 mr-1"/> Termin hinzufügen</button>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                    {/* Platform: Termine mit Buchungsschutz */}
                    {bookingType === 'platform' && (
                        <div className="border border-gray-200 rounded-xl p-4">
                            <h3 className="text-base font-bold text-gray-800 flex items-center mb-1"><Calendar className="w-4 h-4 mr-2 text-gray-500" /> Termine &amp; Standorte</h3>
                            <p className="text-xs text-gray-500 mb-1">Datum und Ort sind für Direktbuchungen erforderlich. Wähle das Datum über das Kalenderfeld.</p>
                            <p className="text-xs text-amber-600 mb-4">Termine mit bestehenden Buchungen sind gesperrt. Vergangene gebuchte Termine werden automatisch archiviert.</p>
                            <div className="space-y-4">
                                {archivedBookedEvents.length > 0 && (
                                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
                                        {archivedBookedEvents.length} vergangene(r) Termin(e) mit Buchungen wurden archiviert und bleiben im Hintergrund erhalten.
                                    </div>
                                )}
                                {visibleEvents.map((ev, i) => {
                                    const originalIndex = events.indexOf(ev);
                                    const isLockedEvent = (ev.bookingCount || 0) > 0;
                                    const evType = ev.type || 'presence';
                                    return (
                                    <div key={ev.id || i} className={`bg-gray-50 p-4 rounded-lg border flex flex-col gap-3 ${isLockedEvent ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'}`}>
                                        {isLockedEvent && (
                                            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                                Dieser Termin hat bereits {ev.bookingCount} Buchung{ev.bookingCount === 1 ? '' : 'en'} und ist deshalb nicht mehr veränderbar.
                                            </div>
                                        )}
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <label className="text-xs font-bold text-gray-500 uppercase">Datum *</label>
                                                <input type="date" disabled={isLockedEvent} required value={ev.start_date} onChange={e => updateEvent(originalIndex, 'start_date', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                            </div>
                                            <div className="md:col-span-2">
                                                <div className="flex justify-between items-baseline">
                                                    <label className="text-xs font-bold text-gray-500 uppercase">Zeit / Details (Optional)</label>
                                                    <CharCount value={ev.schedule_description} max={COURSE_FIELD_LIMITS.scheduleDescription} />
                                                </div>
                                                <input type="text" disabled={isLockedEvent} value={ev.schedule_description} maxLength={COURSE_FIELD_LIMITS.scheduleDescription} onChange={e => updateEvent(originalIndex, 'schedule_description', e.target.value)} placeholder="z.B. Sa & So, 09:00 - 17:00" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                            </div>
                                        </div>
                                        {/* Toggle für Ort */}
                                        {!isLockedEvent && (
                                            <button
                                                type="button"
                                                onClick={() => updateEvent(originalIndex, 'showLoc', !ev.showLoc)}
                                                className="self-start text-xs text-gray-500 hover:text-gray-800 underline underline-offset-2 transition"
                                            >
                                                {ev.showLoc ? 'Ort ausblenden' : 'Ort angeben / ändern'}
                                            </button>
                                        )}
                                        {/* Adressfelder */}
                                        {(ev.showLoc || isLockedEvent) && (
                                            <div className="space-y-3">
                                                <div className="flex gap-2">
                                                    {[
                                                        { value: 'presence', label: 'Präsenz' },
                                                        { value: 'online',   label: 'Online'  },
                                                        { value: 'ausland',  label: 'Ausland' }
                                                    ].map(({ value, label }) => (
                                                        <button key={value} type="button" disabled={isLockedEvent}
                                                            onClick={() => !isLockedEvent && updateEvent(originalIndex, 'type', value)}
                                                            className={`px-3 py-1 rounded-full text-xs font-medium border transition-all ${evType === value ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'} ${isLockedEvent ? 'opacity-50 cursor-not-allowed' : ''}`}>
                                                            {label}
                                                        </button>
                                                    ))}
                                                </div>
                                                {evType === 'presence' && (
                                                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                                                        <div className="md:col-span-5">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Strasse / Nr. *</label>
                                                            <input type="text" disabled={isLockedEvent} required value={ev.street} onChange={e => updateEvent(originalIndex, 'street', e.target.value)} placeholder="Musterstrasse 12" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                                        </div>
                                                        <div className="md:col-span-3">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">PLZ / Ort *</label>
                                                            <input type="text" disabled={isLockedEvent} required value={ev.city} onChange={e => updateEvent(originalIndex, 'city', e.target.value)} placeholder="8000 Zürich" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                                        </div>
                                                        <div className="md:col-span-2">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Kanton *</label>
                                                            <select disabled={isLockedEvent} required value={ev.canton} onChange={e => updateEvent(originalIndex, 'canton', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500">
                                                                <option value="">Bitte wählen…</option>
                                                                {SWISS_CANTONS.filter(c => c !== "Ausland" && c !== "Online").map(c => <option key={c} value={c}>{c}</option>)}
                                                            </select>
                                                        </div>
                                                        <div className="md:col-span-2">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Plätze</label>
                                                            <input type="number" disabled={isLockedEvent} min="0" value={ev.max_participants} onChange={e => updateEvent(originalIndex, 'max_participants', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" title="0 = Unbegrenzt" />
                                                        </div>
                                                    </div>
                                                )}
                                                {evType === 'online' && (
                                                    <div className="flex items-center gap-4">
                                                        <p className="text-sm text-gray-500 flex-1">Kurs findet online statt — keine Adresse erforderlich.</p>
                                                        <div>
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Plätze</label>
                                                            <input type="number" disabled={isLockedEvent} min="0" value={ev.max_participants} onChange={e => updateEvent(originalIndex, 'max_participants', e.target.value)} className="w-32 px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" title="0 = Unbegrenzt" />
                                                        </div>
                                                    </div>
                                                )}
                                                {evType === 'ausland' && (
                                                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                                                        <div className="md:col-span-10">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Adresse im Ausland (Optional)</label>
                                                            <input type="text" disabled={isLockedEvent} value={ev.location_abroad || ''} onChange={e => updateEvent(originalIndex, 'location_abroad', e.target.value)} placeholder="z.B. München, Deutschland" className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                                        </div>
                                                        <div className="md:col-span-2">
                                                            <label className="text-xs font-bold text-gray-500 uppercase">Plätze</label>
                                                            <input type="number" disabled={isLockedEvent} min="0" value={ev.max_participants} onChange={e => updateEvent(originalIndex, 'max_participants', e.target.value)} className="w-full px-3 py-2 border rounded bg-white focus:ring-2 focus:ring-primary outline-none disabled:bg-gray-100 disabled:text-gray-500" title="0 = Unbegrenzt" />
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                        {!ev.showLoc && !isLockedEvent && (
                                            <p className="text-xs text-gray-400 italic">Kein spezifischer Ort angegeben — du kannst einen Ort über den Link oben angeben.</p>
                                        )}
                                        <button type="button" disabled={isLockedEvent} onClick={() => removeEvent(originalIndex)} className="text-red-500 text-xs hover:underline flex items-center self-end disabled:opacity-40 disabled:cursor-not-allowed"><Trash2 className="w-3 h-3 mr-1" /> Entfernen</button>
                                    </div>
                                    );
                                })}
                            </div>
                            <button type="button" onClick={addEvent} className="mt-3 flex items-center text-sm text-gray-600 hover:text-gray-900 border border-gray-300 px-3 py-1.5 rounded-full hover:bg-gray-50 transition"><Plus className="w-4 h-4 mr-1"/> Termin hinzufügen</button>
                        </div>
                    )}
                    </div>
                )}

                {/* === WEITERE DETAILS (optional, standardmässig zugeklappt) === */}
                <div className="border-t border-gray-100 pt-2">
                    <button
                        type="button"
                        onClick={() => setShowOptionalDetails(v => !v)}
                        aria-expanded={showOptionalDetails}
                        data-testid="toggle-optional-details"
                        className="flex items-center justify-between w-full text-left"
                    >
                        <div>
                            <h2 className="text-lg font-bold text-dark">Weitere Details <span className="text-gray-400 text-sm font-normal ml-1">(optional)</span></h2>
                            <p className="text-sm text-gray-500 mt-0.5">Suchbegriffe, Preis-Beschreibung, {maxCategories > 1 ? 'Zusatzkategorien, ' : ''}Dauer, Niveau, Sprache, Lernziele, Voraussetzungen{isPaidTier ? ', Webseite' : ''}.</p>
                        </div>
                        {showOptionalDetails ? <ChevronUp className="w-5 h-5 text-gray-400 shrink-0 ml-4" /> : <ChevronDown className="w-5 h-5 text-gray-400 shrink-0 ml-4" />}
                    </button>
                </div>
                {showOptionalDetails && (
                    <div className="space-y-5">
                        <div>
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-keywords" className="text-sm font-bold text-gray-700">Suchbegriffe für die Suche</label>
                                <CharCount value={keywords} max={COURSE_FIELD_LIMITS.keywords} />
                            </div>
                            <input id="course-keywords" type="text" name="keywords" value={keywords} maxLength={COURSE_FIELD_LIMITS.keywords} onChange={(e) => { setKeywords(e.target.value); markDirty(); }} aria-describedby="course-keywords-hint" className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none" placeholder="z.B. Klavier, Musik, Anfänger, Kinder, Zürich" />
                            <div id="course-keywords-hint" className="mt-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-gray-600 space-y-1">
                                <p><strong className="text-gray-700">Leer lassen ist erlaubt:</strong> Dann erstellen wir beim Speichern automatisch 5–8 passende Suchbegriffe aus Titel, Beschreibung und Kategorie.</p>
                                <p><strong className="text-gray-700">Für relevante Suchergebnisse:</strong> Damit keine irrelevanten Kurse erscheinen, durchsucht KursNavi neben dem Kurstitel nur diese Suchbegriffe – nicht die Kursbeschreibung.</p>
                                <p><strong className="text-gray-700">Beispiel:</strong> Ein Fotokurs mit «Kaffee und Gipfeli» in der Beschreibung würde sonst bei «Kaffee» erscheinen. Trenne mehrere Begriffe mit Komma.</p>
                            </div>
                        </div>
                        <div>
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-price-info" className="text-sm font-bold text-gray-700">Preis-Beschreibung (Sondertext)</label>
                                <CharCount value={priceInfo} max={COURSE_FIELD_LIMITS.priceInfo} />
                            </div>
                            <input id="course-price-info" type="text" value={priceInfo} maxLength={COURSE_FIELD_LIMITS.priceInfo} onChange={(e) => { setPriceInfo(e.target.value); markDirty(); }} placeholder="z.B. CHF 150 pro Person, ab CHF 80, auf Anfrage" className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none" />
                            <p className="text-xs text-gray-500 mt-1">Ersetzt den Preis auf der Kursseite komplett – trage hier den vollständigen Preistext ein, z.B. „CHF 50 pro Stunde", nicht nur „pro Stunde". Weitere Beispiele: „ab CHF 80, je nach Gruppengrösse", „CHF 450 für 5-Wochen-Kurs". Der Preis (CHF) oben wird trotzdem für die Preisfilter in der Kurssuche benötigt.</p>
                        </div>
                        {maxCategories > 1 && (
                            <div className="bg-beige p-4 rounded-xl border border-orange-100 space-y-3">
                                <span className="text-sm font-bold text-gray-700 block">Zusatzkategorien</span>
                                {categories.slice(1).map((row, offset) => renderCategoryRow(row, offset + 1))}
                                <div className="flex items-center justify-between pt-1">
                                    <p className="text-xs text-gray-500">
                                        Dein Paket erlaubt bis zu <span className="font-bold">{maxCategories}</span> Kategorien.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={addCategoryRow}
                                        disabled={categories.length >= maxCategories}
                                        className="bg-white text-orange-700 border border-orange-200 px-3 py-1 rounded-full text-sm font-bold hover:bg-orange-50 flex items-center disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        <Plus className="w-4 h-4 mr-1" /> Kategorie hinzufügen
                                    </button>
                                </div>
                            </div>
                        )}
                        <div>
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-session-length" className="text-sm font-bold text-gray-700">Dauer &amp; Umfang</label>
                                <CharCount value={sessionLength} max={COURSE_FIELD_LIMITS.sessionLength} />
                            </div>
                            <input id="course-session-length" type="text" name="sessionLength" value={sessionLength} maxLength={COURSE_FIELD_LIMITS.sessionLength} onChange={(e) => { setSessionLength(e.target.value); markDirty(); }} placeholder="z.B. 10 Lektionen à 1 Stunde, 1 Wochenende oder 4 Abende à 2 Stunden" className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none" />
                        </div>
                        <div>
                            <label htmlFor="course-level" className="block text-sm font-bold text-gray-700 mb-1">Niveau</label>
                            <select
                                id="course-level"
                                value={selectedLevel}
                                onChange={(e) => { setSelectedLevel(e.target.value); markDirty(); }}
                                className="w-full md:w-1/2 px-4 py-2 border rounded-lg bg-white focus:ring-2 focus:ring-primary outline-none"
                            >
                                {Object.entries(COURSE_LEVELS).map(([key, val]) => (
                                    <option key={key} value={key}>{val.de}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <span className="block text-sm font-bold text-gray-700 mb-2">Kurssprache</span>
                            <div className="flex flex-wrap gap-3">
                                {Object.keys(COURSE_LANGUAGES).map(lang => (
                                    <label key={lang} className={`flex items-center gap-2 px-4 py-2 rounded-full border cursor-pointer text-sm transition ${courseLanguages.includes(lang) ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'}`}>
                                        <input
                                            type="checkbox"
                                            value={lang}
                                            checked={courseLanguages.includes(lang)}
                                            onChange={() => { setCourseLanguages(prev => prev.includes(lang) ? prev.filter(l => l !== lang) : [...prev, lang]); markDirty(); }}
                                            className="hidden"
                                        />
                                        {lang}
                                    </label>
                                ))}
                            </div>
                        </div>
                        <div>
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-objectives" className="text-sm font-bold text-gray-700">Lernziele</label>
                                <CharCount value={objectives} max={COURSE_FIELD_LIMITS.objectives} />
                            </div>
                            <p className="text-xs text-gray-500 mb-2">Was lernen Teilnehmende in diesem Kurs? Ein Lernziel pro Zeile.</p>
                            <textarea
                                id="course-objectives"
                                name="objectives"
                                value={objectives}
                                maxLength={COURSE_FIELD_LIMITS.objectives}
                                onChange={(e) => { setObjectives(e.target.value); markDirty(); }}
                                rows={3}
                                placeholder={"z.B. Du kannst nach dem Kurs sicher auf dem Snowboard fahren\nDu kennst die grundlegenden Techniken"}
                                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none resize-none"
                            />
                        </div>
                        <div>
                            <div className="flex justify-between items-baseline mb-1">
                                <label htmlFor="course-prerequisites" className="text-sm font-bold text-gray-700">Voraussetzungen</label>
                                <CharCount value={prerequisites} max={COURSE_FIELD_LIMITS.prerequisites} />
                            </div>
                            <textarea
                                id="course-prerequisites"
                                name="prerequisites"
                                value={prerequisites}
                                maxLength={COURSE_FIELD_LIMITS.prerequisites}
                                onChange={(e) => { setPrerequisites(e.target.value); markDirty(); }}
                                rows={2}
                                placeholder="z.B. Grundkenntnisse in Excel, keine Vorkenntnisse nötig"
                                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none resize-none"
                            />
                        </div>
                        {!hasKinderCategory && (
                            <div>
                                <label htmlFor="course-min-age-optional" className="block text-sm font-bold text-gray-700 mb-1">Mindestalter <span className="text-gray-400 font-normal">(optional)</span></label>
                                <input
                                    id="course-min-age-optional"
                                    type="number" min="0"
                                    value={minAge}
                                    onChange={(e) => { setMinAge(e.target.value); markDirty(); }}
                                    placeholder="Leer = kein Mindestalter"
                                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none"
                                />
                            </div>
                        )}
                        {/* Webseite nur für bezahlte Pakete: Bei Basic wird der Link
                            öffentlich nicht angezeigt. Ein gespeicherter Wert bleibt
                            trotzdem unverändert erhalten. */}
                        {isPaidTier && (
                            <div>
                                <label htmlFor="course-provider-url" className="block text-sm font-bold text-gray-700 mb-1">Webseite</label>
                                <input id="course-provider-url" type="url" name="providerUrl" value={providerUrl} onChange={(e) => { setProviderUrl(e.target.value); markDirty(); }} placeholder="https://..." className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-primary outline-none" />
                            </div>
                        )}
                    </div>
                )}

                {/* === VERÖFFENTLICHUNG === */}
                <div className="border-t border-gray-100 pt-2">
                    <h2 className="text-lg font-bold text-dark">Veröffentlichung</h2>
                </div>
                {missingRequiredFields.length > 0 ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                        <p className="text-sm font-bold text-amber-800 mb-2">Veröffentlichen ist noch nicht möglich. Es fehlen:</p>
                        <ul className="list-disc list-inside text-sm text-amber-700 space-y-1">
                            {missingRequiredFields.map(f => <li key={f}>{f}</li>)}
                        </ul>
                    </div>
                ) : (
                    <p className="text-sm text-green-700 flex items-center gap-1.5">
                        <Check className="w-4 h-4" /> Alle Pflichtfelder sind ausgefüllt.
                    </p>
                )}
                <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-end flex-wrap">
                    {/* Save button: "Als Entwurf speichern" for new courses, "Änderungen speichern" when editing */}
                    <button
                        type="button"
                        data-testid="save-course"
                        disabled={isSubmitting}
                        onClick={() => { pendingStatusRef.current = initialData?.id ? null : 'draft'; formRef.current?.requestSubmit(); }}
                        className="px-8 py-3 rounded-xl font-bold border-2 border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition flex items-center justify-center font-heading disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {initialData?.id ? 'Änderungen speichern' : 'Als Entwurf speichern'}
                    </button>
                    {/* Preview button: only active when course already exists (has ID) */}
                    {/* Publish button: disabled when fields missing; only for new courses or drafts */}
                    {(!initialData?.id || courseStatus === 'draft') && (
                        <button
                            type="button"
                            disabled={isSubmitting || missingRequiredFields.length > 0}
                            onClick={() => { pendingStatusRef.current = 'published'; formRef.current?.requestSubmit(); }}
                            className="bg-primary text-white px-8 py-3 rounded-xl font-bold hover:bg-orange-600 shadow-lg hover:-translate-y-0.5 transition flex items-center justify-center font-heading disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isSubmitting ? <Loader className="animate-spin w-5 h-5 mr-2 text-white" /> : <KursNaviLogo className="w-5 h-5 mr-2 text-white" />}
                            Jetzt veröffentlichen
                        </button>
                    )}
                </div>
            </form>

        </div>

        {/* Category Suggestion Modal */}
        <CategorySuggestionModal
            isOpen={showCategorySuggestionModal}
            onClose={() => setShowCategorySuggestionModal(false)}
            showNotification={showNotification}
            courseTitle={title}
            courseDescription={description}
            onSubmitSuggestion={handleCategorySuggestionSubmit}
        />

        {/* Image Library Modal */}
        {showImageLibrary && (
            <div className="fixed inset-0 bg-dark/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
                <div className="bg-white rounded-2xl p-6 max-w-3xl w-full max-h-[80vh] flex flex-col relative shadow-2xl">
                    <button
                        onClick={() => setShowImageLibrary(false)}
                        className="absolute top-4 right-4 text-gray-400 hover:text-dark transition-colors"
                    >
                        <X className="w-6 h-6" />
                    </button>

                    <h3 className="text-xl font-bold mb-2">Deine Bilder</h3>
                    <p className="text-sm text-gray-600 mb-4">
                        Wähle ein Bild aus, das du bereits hochgeladen hast.
                    </p>

                    <div className="flex-1 overflow-y-auto">
                        {loadingImages ? (
                            <div className="flex items-center justify-center py-12">
                                <Loader className="w-8 h-8 text-primary animate-spin" />
                            </div>
                        ) : existingImages.length === 0 ? (
                            <div className="text-center py-12 text-gray-500">
                                <Images className="w-12 h-12 mx-auto mb-3 opacity-50" />
                                <p>Du hast noch keine Bilder hochgeladen.</p>
                                <p className="text-sm mt-1">Lade dein erstes Kursbild hoch!</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3">
                                {existingImages.map((image) => (
                                    <div key={image.name} className="relative group">
                                        <button
                                            type="button"
                                            onClick={() => selectExistingImage(image)}
                                            className={`relative aspect-square rounded-lg overflow-hidden border-2 transition hover:opacity-90 w-full ${
                                                selectedExistingImage === image.url
                                                    ? 'border-primary ring-2 ring-primary/30'
                                                    : 'border-transparent hover:border-gray-300'
                                            }`}
                                        >
                                            <img
                                                src={image.url}
                                                alt={image.name}
                                                className="w-full h-full object-cover"
                                            />
                                            {selectedExistingImage === image.url && (
                                                <div className="absolute inset-0 bg-primary/20 flex items-center justify-center">
                                                    <Check className="w-8 h-8 text-primary" />
                                                </div>
                                            )}
                                            {image.usedBy > 0 && (
                                                <div className="absolute bottom-1 left-1 bg-black/60 text-white text-[10px] px-1.5 py-0.5 rounded-full">
                                                    {image.usedBy}x
                                                </div>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setImageToDelete(image);
                                            }}
                                            className="absolute -top-1.5 -right-1.5 w-6 h-6 bg-red-500 hover:bg-red-600 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity shadow-md"
                                            title="Bild löschen"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="flex justify-end gap-3 mt-4 pt-4 border-t">
                        <button
                            type="button"
                            onClick={() => setShowImageLibrary(false)}
                            className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition"
                        >
                            Abbrechen
                        </button>
                    </div>
                </div>
            </div>
        )}

        {/* Image Delete Confirmation Dialog */}
        {imageToDelete && (
            <div className="fixed inset-0 bg-dark/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4 animate-in fade-in duration-200">
                <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl">
                    <h3 className="text-lg font-bold mb-3">Bild löschen?</h3>

                    <div className="flex gap-4 mb-4">
                        <img
                            src={imageToDelete.url}
                            alt="Zu löschendes Bild"
                            className="w-20 h-20 rounded-lg object-cover shrink-0"
                        />
                        <div className="text-sm text-gray-600">
                            {imageToDelete.usedBy > 0 ? (
                                <>
                                    <p className="text-amber-600 font-medium mb-2">
                                        ⚠️ Dieses Bild wird von {imageToDelete.usedBy} Kurs{imageToDelete.usedBy > 1 ? 'en' : ''} verwendet.
                                    </p>
                                    <p>
                                        Nach dem Löschen {imageToDelete.usedBy > 1 ? 'werden diese Kurse' : 'wird dieser Kurs'} das Standardbild anzeigen.
                                    </p>
                                </>
                            ) : (
                                <p>Dieses Bild wird von keinem Kurs verwendet und kann sicher gelöscht werden.</p>
                            )}
                        </div>
                    </div>

                    <div className="flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => setImageToDelete(null)}
                            disabled={isDeletingImage}
                            className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition disabled:opacity-50"
                        >
                            Abbrechen
                        </button>
                        <button
                            type="button"
                            onClick={confirmDeleteImage}
                            disabled={isDeletingImage}
                            className="px-4 py-2 text-sm font-medium text-white bg-red-500 hover:bg-red-600 rounded-lg transition flex items-center gap-2 disabled:opacity-50"
                        >
                            {isDeletingImage ? (
                                <Loader className="w-4 h-4 animate-spin" />
                            ) : (
                                <Trash2 className="w-4 h-4" />
                            )}
                            Löschen
                        </button>
                    </div>
                </div>
            </div>
        )}

        {/* Unsaved Changes Confirmation Modal */}
        {showUnsavedChangesModal && (
            <div className="fixed inset-0 bg-dark/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4 animate-in fade-in duration-200" role="dialog" aria-modal="true" aria-labelledby="unsaved-changes-title">
                <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl">
                    <h3 id="unsaved-changes-title" className="text-lg font-bold mb-3">Ungespeicherte Änderungen</h3>
                    <p className="text-gray-600 mb-6">
                        Du hast ungespeicherte Änderungen. Möchtest du wirklich zurückgehen? Deine Änderungen gehen verloren.
                    </p>
                    <div className="flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => setShowUnsavedChangesModal(false)}
                            className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-lg transition"
                        >
                            Abbrechen
                        </button>
                        <button
                            type="button"
                            onClick={confirmDiscardChanges}
                            className="px-4 py-2 text-sm font-medium text-white bg-red-500 hover:bg-red-600 rounded-lg transition"
                        >
                            Änderungen verwerfen
                        </button>
                    </div>
                </div>
            </div>
        )}
    </div>
    );
};

export default TeacherForm;

