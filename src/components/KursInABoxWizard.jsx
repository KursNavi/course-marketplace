import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Camera, CheckCircle, ExternalLink, FileText, Loader, Sparkles, Upload,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import BoxPriceCalculator from './BoxPriceCalculator';
import BoxShareKit from './BoxShareKit';
import { buildBoxCoursePath } from '../lib/boxCoursePublic';
import {
  BOX_COURSE_PUBLIC_COLUMNS,
  BOX_DEFAULTS,
  BOX_LOCATION_MODES,
  BOX_STATUS_LABELS,
  BOX_TOPIC_AREAS,
  KURS_IN_A_BOX_PATHS,
  SWISS_CANTON_CODES,
  startKursInABox,
  buildBoxCourseRow,
  buildBoxCourseSlug,
  clampSuggestedPrice,
  earliestStartDate,
  formatChf,
  validateBoxCourse,
  validateTutorProfile,
} from '../lib/kursInABox';

const PROFILE_COLUMNS = 'id, display_name, headline, bio, linkedin_url, cv_file_path, address_line, postal_code, city, legal_self_responsibility_accepted_at, verification_status';

const DURATION_OPTIONS = [60, 90, 120, 180, 240, 360, 480];


const STEPS = ['Dein Profil', 'Deine Kursidee', 'Prüfen & veröffentlichen'];

const inputClass = 'w-full rounded-lg border border-gray-300 px-4 py-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-orange-100';
const labelClass = 'mb-1 block text-sm font-bold text-gray-700';

function toLocalInputValue(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(minutes) {
  const m = Number(minutes);
  if (m < 60) return `${m} Min.`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} Std. ${rest} Min.` : `${h} Std.`;
}

/** Foto verkleinern und über den Server hochladen (öffentlich auf /k/<slug>). */
async function uploadTutorPhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Bitte ein Foto als JPG, PNG oder WebP wählen.');
  const { default: imageCompression } = await import('browser-image-compression');
  const small = await imageCompression(file, { maxSizeMB: 0.4, maxWidthOrHeight: 600, useWebWorker: true });
  const imageBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Das Foto konnte nicht gelesen werden.'));
    reader.readAsDataURL(small);
  });
  const { data: { session } } = await supabase.auth.getSession();
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const response = await fetch('/api/box-course', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify({ action: 'tutor-photo', imageBase64, fileName: `foto.${ext}` }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'Das Foto konnte nicht hochgeladen werden.');
  return data.photo_url;
}

const FieldError = ({ message }) => (message ? <p className="mt-1 text-sm text-red-600">{message}</p> : null);

const go = (path, view) => {
  window.scrollTo(0, 0);
  window.history.pushState({ view }, '', path);
};

function emptyCourse() {
  const start = earliestStartDate();
  start.setDate(start.getDate() + 13);
  start.setHours(18, 0, 0, 0);
  return {
    title: '',
    description: '',
    learning_outcomes: [],
    topic_area: 'sonstiges',
    location_mode: 'online',
    meeting_link_hidden: '',
    location_text: '',
    canton: '',
    start_at: toLocalInputValue(start),
    duration_minutes: BOX_DEFAULTS.durationMinutes,
    tutor_price_chf: 200,
    min_participants: BOX_DEFAULTS.minParticipants,
    max_participants: BOX_DEFAULTS.maxParticipants,
  };
}

const KursInABoxWizard = ({ user, showNotification }) => {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [tutor, setTutor] = useState(null);
  const [profile, setProfile] = useState({
    display_name: user?.name || '',
    headline: '',
    bio: '',
    linkedin_url: '',
    address_line: '',
    postal_code: '',
    city: '',
    legal_accepted: false,
  });
  const [cvFile, setCvFile] = useState(null);
  const [photoFile, setPhotoFile] = useState(null);
  const [profileErrors, setProfileErrors] = useState({});
  const [idea, setIdea] = useState({ topic: '', audience: '' });
  const [course, setCourse] = useState(emptyCourse);
  const [courseErrors, setCourseErrors] = useState({});
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMessage, setAiMessage] = useState('');
  const [published, setPublished] = useState(null);
  // Beim Neuladen ist `user` kurz leer, bis die Sitzung wiederhergestellt ist.
  const [sessionState, setSessionState] = useState(user ? 'yes' : 'checking');

  useEffect(() => {
    if (user) {
      setSessionState('yes');
      return undefined;
    }
    let active = true;
    supabase.auth.getSession()
      .then(({ data }) => { if (active) setSessionState(data?.session ? 'yes' : 'no'); })
      .catch(() => { if (active) setSessionState('no'); });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setLoading(false);
      return undefined;
    }
    (async () => {
      const { data, error } = await supabase
        .from('tutor_profiles')
        .select(PROFILE_COLUMNS)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!active) return;
      if (error) {
        setLoadError('Kurs-in-a-Box ist in dieser Umgebung noch nicht eingerichtet (Datenbank). Bitte später erneut versuchen.');
        setLoading(false);
        return;
      }
      if (data) {
        setTutor(data);
        setProfile((prev) => ({
          ...prev,
          display_name: data.display_name || prev.display_name,
          headline: data.headline || '',
          bio: data.bio || '',
          linkedin_url: data.linkedin_url || '',
          address_line: data.address_line || '',
          postal_code: data.postal_code || '',
          city: data.city || '',
          legal_accepted: Boolean(data.legal_self_responsibility_accepted_at),
        }));
        // Profil schon vollständig: direkt zur Kursidee.
        if (data.legal_self_responsibility_accepted_at) setStep(2);
      }
      setLoading(false);
    })();
    return () => { active = false; };
  }, [user?.id]);

  const minStart = useMemo(() => toLocalInputValue(earliestStartDate()), []);

  const setCourseField = (field, value) => setCourse((prev) => ({ ...prev, [field]: value }));

  // ------------------------------------------------------------------
  // Schritt 1: Profil speichern
  // ------------------------------------------------------------------
  const saveProfile = async () => {
    const errors = validateTutorProfile(profile, { hasCv: Boolean(cvFile || tutor?.cv_file_path) });
    setProfileErrors(errors);
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      let cvPath = tutor?.cv_file_path || null;
      if (cvFile) {
        if (cvFile.type !== 'application/pdf') throw new Error('Bitte lade den Lebenslauf als PDF hoch.');
        if (cvFile.size > 5 * 1024 * 1024) throw new Error('Der Lebenslauf darf höchstens 5 MB gross sein.');
        const path = `${user.id}/lebenslauf-${Date.now()}.pdf`;
        const { error: uploadError } = await supabase.storage.from('tutor-cvs').upload(path, cvFile, { contentType: 'application/pdf' });
        if (uploadError) throw new Error('Der Lebenslauf konnte nicht hochgeladen werden. Bitte versuche es erneut.');
        cvPath = path;
      }
      const row = {
        display_name: profile.display_name.trim(),
        headline: profile.headline.trim() || null,
        bio: profile.bio.trim(),
        linkedin_url: profile.linkedin_url.trim() || null,
        cv_file_path: cvPath,
        address_line: profile.address_line.trim(),
        postal_code: profile.postal_code.trim(),
        city: profile.city.trim(),
        // Zeitpunkt setzt die Datenbank selbst; hier nur «bestätigt».
        legal_self_responsibility_accepted_at: profile.legal_accepted ? new Date().toISOString() : null,
      };
      const query = tutor?.id
        ? supabase.from('tutor_profiles').update(row).eq('id', tutor.id)
        : supabase.from('tutor_profiles').insert({ ...row, user_id: user.id });
      const { data, error } = await query.select(PROFILE_COLUMNS).single();
      if (error) throw new Error('Dein Profil konnte nicht gespeichert werden. Bitte prüfe die Angaben.');
      setTutor(data);
      setCvFile(null);
      if (photoFile) {
        // Ein Foto-Fehler soll das Weitergehen nicht blockieren.
        try {
          await uploadTutorPhoto(photoFile);
          setPhotoFile(null);
        } catch (photoError) {
          showNotification?.(`Profil gespeichert, aber: ${photoError.message}`);
        }
      }
      setStep(2);
      window.scrollTo(0, 0);
    } catch (err) {
      showNotification?.(err.message);
      setProfileErrors((prev) => ({ ...prev, form: err.message }));
    } finally {
      setSaving(false);
    }
  };

  // ------------------------------------------------------------------
  // Schritt 2: KI-Vorschlag
  // ------------------------------------------------------------------
  const runAssistant = async () => {
    setAiMessage('');
    if (idea.topic.trim().length < 3 || idea.audience.trim().length < 3) {
      setAiMessage('Bitte fülle Thema und Zielgruppe kurz aus.');
      return;
    }
    setAiLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Bitte melde dich erneut an.');
      const response = await fetch('/api/provider', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          action: 'box-course-assist',
          topic: idea.topic,
          audience: idea.audience,
          duration_minutes: Number(course.duration_minutes),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.suggestion) {
        throw new Error(data?.error || 'Die KI hat gerade nicht geantwortet. Du kannst die Felder auch selbst ausfüllen.');
      }
      const s = data.suggestion;
      setCourse((prev) => ({
        ...prev,
        title: s.title || prev.title,
        description: s.description || prev.description,
        learning_outcomes: Array.isArray(s.learning_outcomes) ? s.learning_outcomes : prev.learning_outcomes,
        topic_area: s.topic_area || prev.topic_area,
        tutor_price_chf: clampSuggestedPrice(s.suggested_price_chf),
      }));
      setStep(3);
      window.scrollTo(0, 0);
    } catch (err) {
      setAiMessage(err.message);
    } finally {
      setAiLoading(false);
    }
  };

  const skipAssistant = () => {
    setCourse((prev) => ({
      ...prev,
      title: prev.title || idea.topic.trim().slice(0, 70),
    }));
    setStep(3);
    window.scrollTo(0, 0);
  };

  // ------------------------------------------------------------------
  // Schritt 3: Veröffentlichen
  // ------------------------------------------------------------------
  const publish = async () => {
    const errors = validateBoxCourse(course);
    setCourseErrors(errors);
    if (Object.keys(errors).length) {
      window.scrollTo(0, 0);
      return;
    }
    setSaving(true);
    try {
      const row = buildBoxCourseRow(course, {
        tutorId: tutor.id,
        status: 'gathering',
        slug: buildBoxCourseSlug(course.title),
      });
      const { data, error } = await supabase
        .from('box_courses')
        .insert(row)
        .select(BOX_COURSE_PUBLIC_COLUMNS)
        .single();
      if (error) {
        throw new Error(error.message && /Eigenverantwortung|Zukunft|7 Tage/.test(error.message)
          ? error.message
          : 'Der Kurs konnte nicht veröffentlicht werden. Bitte prüfe die Angaben.');
      }
      setPublished(data);
      window.scrollTo(0, 0);
    } catch (err) {
      setCourseErrors((prev) => ({ ...prev, form: err.message }));
      showNotification?.(err.message);
    } finally {
      setSaving(false);
    }
  };

  // ------------------------------------------------------------------
  // Darstellung
  // ------------------------------------------------------------------
  if (!user && sessionState !== 'no') {
    return <div className="flex justify-center py-24"><Loader className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-3xl font-bold text-dark">Ersten Kurs erstellen</h1>
        <p className="mt-3 text-gray-600">Bitte melde dich an oder erstelle ein kostenloses Konto. Danach geht es direkt weiter.</p>
        <button
          type="button"
          onClick={() => startKursInABox(null)}
          className="mt-6 inline-flex items-center rounded-full bg-primary px-8 py-3 font-bold text-white hover:bg-orange-600"
        >
          Anmelden / Konto erstellen <ArrowRight className="ml-2 h-5 w-5" />
        </button>
      </div>
    );
  }

  if (loading) {
    return <div className="flex justify-center py-24"><Loader className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  if (loadError) {
    return <div className="mx-auto max-w-xl px-4 py-16 text-center text-gray-700">{loadError}</div>;
  }

  if (published) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12" data-testid="box-wizard-success">
        <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center shadow-sm">
          <CheckCircle className="mx-auto h-14 w-14 text-emerald-500" />
          <h1 className="mt-4 text-3xl font-bold text-dark">Dein Kurs ist veröffentlicht!</h1>
          <p className="mt-2 text-lg font-semibold text-dark">«{published.title}»</p>
          <span className="mt-3 inline-flex rounded-full bg-orange-100 px-3 py-1 text-sm font-semibold text-orange-800">{BOX_STATUS_LABELS[published.status]}</span>
          <p className="mx-auto mt-5 max-w-md text-gray-600">
            Interessierte können jetzt einen Platz reservieren. Bezahlt wird erst, wenn mindestens {course.min_participants} Personen dabei sind.
          </p>
          <div className="mx-auto mt-6 max-w-md rounded-xl bg-gray-50 p-4 text-left text-sm text-gray-700">
            <p>Endpreis auf dem Marktplatz: <strong>{formatChf(published.display_price_chf)}</strong></p>
            <p className="mt-1">Über deinen persönlichen Link: <strong>{formatChf(published.tutor_price_chf)}</strong> (0&nbsp;% Servicegebühr)</p>
            <a href={buildBoxCoursePath(published.slug)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 font-semibold text-primary hover:underline" data-testid="box-wizard-public-link">
              Öffentliche Kursseite ansehen <ExternalLink className="h-4 w-4" />
            </a>
          </div>
          <div className="mt-6"><BoxShareKit course={published} /></div>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <button type="button" onClick={() => { setPublished(null); setCourse(emptyCourse()); setIdea({ topic: '', audience: '' }); setStep(2); }} className="rounded-full border border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50">
              Weiteren Kurs erstellen
            </button>
            <button type="button" onClick={() => go('/dashboard', 'dashboard')} className="rounded-full bg-primary px-6 py-3 font-bold text-white hover:bg-orange-600">
              Zum Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 font-sans" data-testid="box-wizard">
      <button type="button" onClick={() => go('/dashboard', 'dashboard')} className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-gray-500 hover:text-primary">
        <ArrowLeft className="h-4 w-4" /> Zum Dashboard
      </button>
      <h1 className="text-3xl font-bold text-dark">Kurs-in-a-Box: Kurs in 5 Minuten erstellen</h1>


      {/* Fortschritt */}
      <ol className="mt-6 grid grid-cols-3 gap-2">
        {STEPS.map((label, index) => {
          const n = index + 1;
          const done = step > n;
          const active = step === n;
          return (
            <li key={label} className={`rounded-lg border px-3 py-2 text-sm ${active ? 'border-primary bg-orange-50 font-bold text-dark' : done ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-500'}`}>
              <span className="mr-1">{done ? '✓' : `${n}.`}</span>{label}
            </li>
          );
        })}
      </ol>

      {step === 1 && (
        <section className="mt-6 space-y-5 rounded-2xl border border-gray-100 bg-white p-6 shadow-sm" data-testid="box-step-profile">
          <p className="text-gray-600">Ein kurzes Profil schafft Vertrauen. Deine Adresse erscheint nur auf der Quittung, nicht öffentlich.</p>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="box-name">Name (öffentlich)</label>
              <input id="box-name" className={inputClass} value={profile.display_name} onChange={(e) => setProfile({ ...profile, display_name: e.target.value })} maxLength={120} />
              <FieldError message={profileErrors.display_name} />
            </div>
            <div>
              <label className={labelClass} htmlFor="box-headline">Kurz-Titel (optional)</label>
              <input id="box-headline" className={inputClass} placeholder="z. B. Ehem. Berufsschullehrerin, Excel-Profi" value={profile.headline} onChange={(e) => setProfile({ ...profile, headline: e.target.value })} maxLength={160} />
            </div>
          </div>
          <div>
            <label className={labelClass} htmlFor="box-bio">Kurz-Bio</label>
            <textarea id="box-bio" rows={3} className={inputClass} placeholder="1–3 Sätze: Was kannst du, woher kommt deine Erfahrung?" value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} maxLength={2000} />
            <FieldError message={profileErrors.bio} />
          </div>
          <div>
            <div className="grid gap-4 md:grid-cols-[2fr_1fr_2fr]">
              <div>
                <label className={labelClass} htmlFor="box-address">Strasse und Nr. <span className="text-red-600" aria-hidden="true">*</span></label>
                <input id="box-address" required aria-required="true" autoComplete="street-address" className={inputClass} value={profile.address_line} onChange={(e) => setProfile({ ...profile, address_line: e.target.value })} maxLength={200} />
                <FieldError message={profileErrors.address_line} />
              </div>
              <div>
                <label className={labelClass} htmlFor="box-plz">PLZ <span className="text-red-600" aria-hidden="true">*</span></label>
                <input id="box-plz" required aria-required="true" autoComplete="postal-code" inputMode="numeric" className={inputClass} value={profile.postal_code} onChange={(e) => setProfile({ ...profile, postal_code: e.target.value })} maxLength={4} />
                <FieldError message={profileErrors.postal_code} />
              </div>
              <div>
                <label className={labelClass} htmlFor="box-city">Ort <span className="text-red-600" aria-hidden="true">*</span></label>
                <input id="box-city" required aria-required="true" autoComplete="address-level2" className={inputClass} value={profile.city} onChange={(e) => setProfile({ ...profile, city: e.target.value })} maxLength={100} />
                <FieldError message={profileErrors.city} />
              </div>
            </div>
            <p className="mt-1.5 text-xs text-gray-500" data-testid="box-address-hint">
              Pflichtangaben: Deine Adresse steht als Vertragspartner auf der Quittung der Teilnehmenden. Strasse und PLZ werden nicht öffentlich angezeigt.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="box-linkedin">LinkedIn-Profil</label>
              <input id="box-linkedin" type="url" className={inputClass} placeholder="https://www.linkedin.com/in/…" value={profile.linkedin_url} onChange={(e) => setProfile({ ...profile, linkedin_url: e.target.value })} maxLength={300} />
              <FieldError message={profileErrors.linkedin_url} />
            </div>
            <div>
              <span className={labelClass}>…oder Lebenslauf (PDF, max. 5 MB)</span>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-gray-300 px-4 py-2.5 text-sm text-gray-600 hover:border-primary">
                {cvFile || tutor?.cv_file_path ? <FileText className="h-4 w-4 text-emerald-600" /> : <Upload className="h-4 w-4" />}
                <span className="truncate">{cvFile ? cvFile.name : tutor?.cv_file_path ? 'Lebenslauf hochgeladen (ersetzen)' : 'Datei auswählen'}</span>
                <input type="file" accept="application/pdf" className="hidden" onChange={(e) => setCvFile(e.target.files?.[0] || null)} />
              </label>
              <p className="mt-1 text-xs text-gray-500">Nur für unsere Prüfung, nicht öffentlich.</p>
            </div>
          </div>
          <div>
            <span className={labelClass}>Foto (optional, öffentlich auf deiner Kursseite)</span>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-gray-300 px-4 py-2.5 text-sm text-gray-600 hover:border-primary md:max-w-sm">
              <Camera className={`h-4 w-4 ${photoFile ? 'text-emerald-600' : ''}`} />
              <span className="truncate">{photoFile ? photoFile.name : 'Porträtfoto auswählen (JPG, PNG)'}</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" data-testid="box-photo-input" onChange={(e) => setPhotoFile(e.target.files?.[0] || null)} />
            </label>
            <p className="mt-1 text-xs text-gray-500">Ein freundliches Foto schafft Vertrauen und bringt mehr Buchungen.</p>
          </div>
          <label className={`flex items-start gap-3 rounded-xl border p-4 ${profileErrors.legal_accepted ? 'border-red-300 bg-red-50' : 'border-gray-200 bg-gray-50'}`}>
            <input
              type="checkbox"
              data-testid="box-legal-checkbox"
              className="mt-1 h-5 w-5 accent-[#FA6E28]"
              checked={profile.legal_accepted}
              disabled={Boolean(tutor?.legal_self_responsibility_accepted_at)}
              onChange={(e) => setProfile({ ...profile, legal_accepted: e.target.checked })}
            />
            <span className="text-sm text-gray-700">
              Ich gebe Kurse selbständig und in eigener Verantwortung. Ich kümmere mich selbst um <strong>Steuern, AHV/Sozialversicherungen</strong> und melde Einnahmen bei Bedarf meinem <strong>RAV</strong>.{' '}
              <a href={KURS_IN_A_BOX_PATHS.merkblatt} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">
                Merkblatt für Kursleitende (1 Seite)
              </a>
            </span>
          </label>
          <FieldError message={profileErrors.legal_accepted} />
          <FieldError message={profileErrors.form} />
          <div className="flex justify-end">
            <button type="button" onClick={saveProfile} disabled={saving} className="inline-flex items-center rounded-full bg-primary px-7 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">
              {saving ? <Loader className="mr-2 h-5 w-5 animate-spin" /> : null}
              Weiter <ArrowRight className="ml-2 h-5 w-5" />
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="mt-6 space-y-5 rounded-2xl border border-gray-100 bg-white p-6 shadow-sm" data-testid="box-step-idea">
          <p className="text-gray-600">Drei kurze Angaben genügen. Unser KI-Assistent macht daraus Titel, Ablauf, Lernziele und einen Preisvorschlag – du kannst danach alles anpassen.</p>
          <div>
            <label className={labelClass} htmlFor="box-topic">1. Thema – was bringst du den Leuten bei?</label>
            <input id="box-topic" className={inputClass} placeholder="z. B. ChatGPT im Büroalltag sinnvoll nutzen" value={idea.topic} onChange={(e) => setIdea({ ...idea, topic: e.target.value })} maxLength={600} />
          </div>
          <div>
            <label className={labelClass} htmlFor="box-audience">2. Zielgruppe – für wen ist der Kurs?</label>
            <input id="box-audience" className={inputClass} placeholder="z. B. KMU-Mitarbeitende ohne Vorkenntnisse" value={idea.audience} onChange={(e) => setIdea({ ...idea, audience: e.target.value })} maxLength={300} />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="box-duration">3a. Dauer</label>
              <select id="box-duration" className={inputClass} value={course.duration_minutes} onChange={(e) => setCourseField('duration_minutes', Number(e.target.value))}>
                {DURATION_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="box-date">3b. Datum und Startzeit</label>
              <input id="box-date" type="datetime-local" min={minStart} className={inputClass} value={course.start_at} onChange={(e) => setCourseField('start_at', e.target.value)} />
              <p className="mt-1 text-xs text-gray-500">Frühestens in 8 Tagen – du bestätigst 7 Tage vorher, ob der Kurs stattfindet.</p>
            </div>
          </div>
          {aiMessage && <p className="rounded-lg bg-orange-50 p-3 text-sm text-orange-900">{aiMessage}</p>}
          <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row">
            <button type="button" onClick={() => setStep(1)} className="inline-flex items-center justify-center rounded-full border border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50">
              <ArrowLeft className="mr-2 h-4 w-4" /> Zurück
            </button>
            <div className="flex flex-col gap-3 sm:flex-row">
              <button type="button" onClick={skipAssistant} className="rounded-full px-5 py-3 font-semibold text-gray-600 hover:text-primary">
                Selbst ausfüllen
              </button>
              <button type="button" data-testid="box-run-ai" onClick={runAssistant} disabled={aiLoading} className="inline-flex items-center justify-center rounded-full bg-primary px-7 py-3 font-bold text-white hover:bg-orange-600 disabled:opacity-60">
                {aiLoading ? <Loader className="mr-2 h-5 w-5 animate-spin" /> : <Sparkles className="mr-2 h-5 w-5" />}
                {aiLoading ? 'KI arbeitet …' : 'Mit KI ausarbeiten'}
              </button>
            </div>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="mt-6 space-y-6" data-testid="box-step-review">
          {Object.keys(courseErrors).length > 0 && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              {courseErrors.form || courseErrors.protected_term || 'Bitte prüfe die markierten Felder.'}
            </div>
          )}
          <div className="space-y-4 rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold text-dark">Kursinhalt</h2>
            <div>
              <label className={labelClass} htmlFor="box-title">Titel</label>
              <input id="box-title" className={inputClass} value={course.title} onChange={(e) => setCourseField('title', e.target.value)} maxLength={120} />
              <FieldError message={courseErrors.title} />
            </div>
            <div>
              <label className={labelClass} htmlFor="box-description">Beschreibung</label>
              <textarea id="box-description" rows={5} className={inputClass} value={course.description} onChange={(e) => setCourseField('description', e.target.value)} maxLength={5000} />
            </div>
            <div>
              <label className={labelClass} htmlFor="box-outcomes">Lernziele (eines pro Zeile)</label>
              <textarea
                id="box-outcomes" rows={4} className={inputClass}
                value={course.learning_outcomes.join('\n')}
                onChange={(e) => setCourseField('learning_outcomes', e.target.value.split('\n'))}
              />
              <p className="mt-1 text-xs text-gray-500">Teilnehmende erhalten eine «Teilnahmebestätigung». Geschützte Titel wie Diplom, eidg. oder CAS sind nicht erlaubt.</p>
            </div>
            <div>
              <label className={labelClass} htmlFor="box-topic-area">Themenbereich</label>
              <select id="box-topic-area" className={inputClass} value={course.topic_area} onChange={(e) => setCourseField('topic_area', e.target.value)}>
                {BOX_TOPIC_AREAS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold text-dark">Wann und wo?</h2>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="box-start">Datum und Startzeit</label>
                <input id="box-start" type="datetime-local" min={minStart} className={inputClass} value={course.start_at} onChange={(e) => setCourseField('start_at', e.target.value)} />
                <FieldError message={courseErrors.start_at} />
              </div>
              <div>
                <label className={labelClass} htmlFor="box-duration-2">Dauer</label>
                <select id="box-duration-2" className={inputClass} value={course.duration_minutes} onChange={(e) => setCourseField('duration_minutes', Number(e.target.value))}>
                  {DURATION_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                </select>
                <FieldError message={courseErrors.duration_minutes} />
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {BOX_LOCATION_MODES.map((mode) => (
                <label key={mode.value} className={`cursor-pointer rounded-xl border p-3 text-sm ${course.location_mode === mode.value ? 'border-primary bg-orange-50 font-semibold' : 'border-gray-200'}`}>
                  <input type="radio" name="box-location-mode" className="mr-2 accent-[#FA6E28]" checked={course.location_mode === mode.value} onChange={() => setCourseField('location_mode', mode.value)} />
                  {mode.label}
                </label>
              ))}
            </div>
            {course.location_mode === 'online' ? (
              <div>
                <label className={labelClass} htmlFor="box-meeting">Meeting-Link (optional, nur für bezahlte Teilnehmende sichtbar)</label>
                <input id="box-meeting" type="url" className={inputClass} placeholder="https://zoom.us/j/…" value={course.meeting_link_hidden} onChange={(e) => setCourseField('meeting_link_hidden', e.target.value)} maxLength={500} />
                <FieldError message={courseErrors.meeting_link_hidden} />
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-[3fr_1fr]">
                <div>
                  <label className={labelClass} htmlFor="box-location">Kursort (Adresse oder Treffpunkt)</label>
                  <input id="box-location" className={inputClass} value={course.location_text} onChange={(e) => setCourseField('location_text', e.target.value)} maxLength={300} />
                  <FieldError message={courseErrors.location_text} />
                </div>
                <div>
                  <label className={labelClass} htmlFor="box-canton">Kanton</label>
                  <select id="box-canton" className={inputClass} value={course.canton} onChange={(e) => setCourseField('canton', e.target.value)}>
                    <option value="">–</option>
                    {SWISS_CANTON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-4 rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold text-dark">Preis und Gruppengrösse</h2>
            <div className="grid gap-6 md:grid-cols-2">
              <div className="space-y-4">
                <div>
                  <label className={labelClass} htmlFor="box-price">Dein Kurspreis pro Person (CHF)</label>
                  <input id="box-price" data-testid="box-price-input" type="number" min={0} max={10000} step={5} className={inputClass} value={course.tutor_price_chf} onChange={(e) => setCourseField('tutor_price_chf', e.target.value)} />
                  <p className="mt-1 text-xs text-gray-500">Faire Schweizer Richtwerte für Live-Praxiskurse: CHF {BOX_DEFAULTS.priceSuggestionMin}–{BOX_DEFAULTS.priceSuggestionMax}.</p>
                  <FieldError message={courseErrors.tutor_price_chf} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass} htmlFor="box-min">Mindestens</label>
                    <input id="box-min" type="number" min={1} max={500} className={inputClass} value={course.min_participants} onChange={(e) => setCourseField('min_participants', Number(e.target.value))} />
                    <FieldError message={courseErrors.min_participants} />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="box-max">Höchstens</label>
                    <input id="box-max" type="number" min={1} max={500} className={inputClass} value={course.max_participants} onChange={(e) => setCourseField('max_participants', Number(e.target.value))} />
                    <FieldError message={courseErrors.max_participants} />
                  </div>
                </div>
                <p className="text-xs text-gray-500">Der Kurs findet statt, sobald die Mindestzahl erreicht ist. Erst dann wird bezahlt.</p>
              </div>
              <BoxPriceCalculator price={course.tutor_price_chf} />
            </div>
          </div>

          <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row">
            <button type="button" onClick={() => setStep(2)} className="inline-flex items-center justify-center rounded-full border border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50">
              <ArrowLeft className="mr-2 h-4 w-4" /> Zurück
            </button>
            <button type="button" data-testid="box-publish" onClick={publish} disabled={saving} className="inline-flex items-center justify-center rounded-full bg-primary px-8 py-3 text-lg font-bold text-white hover:bg-orange-600 disabled:opacity-60">
              {saving ? <Loader className="mr-2 h-5 w-5 animate-spin" /> : null}
              Veröffentlichen
            </button>
          </div>
        </section>
      )}
    </div>
  );
};

export default KursInABoxWizard;
