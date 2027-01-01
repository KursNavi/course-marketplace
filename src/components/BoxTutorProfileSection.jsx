import React, { useEffect, useRef, useState } from 'react';
import { Camera, ExternalLink, Loader, Save, User } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { buildBoxCoursePath } from '../lib/boxCoursePublic';
import { uploadTutorPhoto } from '../lib/boxTutorPhoto';
import { ADMIN_READ_ONLY_HINT, fetchAdminBoxData } from '../lib/boxAdminData';

const inputClass = 'w-full rounded-lg border border-gray-300 px-4 py-2.5 outline-none focus:border-primary focus:ring-2 focus:ring-orange-100';
const labelClass = 'mb-1 block text-sm font-bold text-gray-700';
const BIO_MIN = 20;
const PUBLISHED = ['gathering', 'confirmed', 'completed'];

/**
 * Kurs-in-a-Box: Kursleitungs-Profil im Profil-Tab des Dashboards.
 * Zeigt Foto, Rolle/Kurzbeschreibung und «Über mich» aus tutor_profiles —
 * genau das, was auf /k/<slug> unter «Deine Kursleitung» steht — und lässt
 * es dort bearbeiten. Ohne Kursleitungs-Profil rendert die Karte nichts
 * (klassische Anbieter sehen keinen Unterschied).
 * onPresence(true|false) meldet nach dem Laden, ob ein Profil existiert.
 * adminView (Admin-Impersonate): Daten über die Admin-Schnittstelle, Foto und
 * Texte sind sichtbar, aber nicht änderbar.
 */
export default function BoxTutorProfileSection({ userId, showNotification, onPresence, adminView = false }) {
  const [tutor, setTutor] = useState(null);
  const [form, setForm] = useState({ headline: '', bio: '' });
  const [courseSlug, setCourseSlug] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  useEffect(() => {
    let active = true;
    if (!userId) return undefined;
    (async () => {
      if (adminView) {
        let result = null;
        try { result = await fetchAdminBoxData(userId); } catch { result = null; }
        if (!active) return;
        if (!result?.tutor) { onPresence?.(false); return; }
        const { tutor: row } = result;
        setTutor(row);
        setForm({ headline: row.headline || '', bio: row.bio || '' });
        onPresence?.(true);
        const latest = result.courses
          .filter((c) => PUBLISHED.includes(c.status))
          .sort((a, b) => String(b.start_at || '').localeCompare(String(a.start_at || '')))[0];
        if (latest?.slug) setCourseSlug(latest.slug);
        return;
      }
      const { data, error: loadError } = await supabase
        .from('tutor_profiles')
        .select('id, display_name, headline, bio, photo_url')
        .eq('user_id', userId)
        .maybeSingle();
      if (!active) return;
      if (loadError || !data) { onPresence?.(false); return; }
      setTutor(data);
      setForm({ headline: data.headline || '', bio: data.bio || '' });
      onPresence?.(true);
      // Link «So sieht es aus»: erste veröffentlichte Kursseite.
      const { data: courses } = await supabase
        .from('box_courses')
        .select('slug, status')
        .eq('tutor_id', data.id)
        .in('status', PUBLISHED)
        .order('start_at', { ascending: false })
        .limit(1);
      if (active && courses?.[0]?.slug) setCourseSlug(courses[0].slug);
    })();
    return () => { active = false; };
  }, [userId, onPresence, adminView]);

  if (!tutor) return null;

  const dirty = form.headline !== (tutor.headline || '') || form.bio !== (tutor.bio || '');

  const onSave = async (e) => {
    e.preventDefault();
    if (adminView) return;
    setError('');
    const bio = form.bio.trim();
    if (bio.length < BIO_MIN) {
      setError(`Bitte schreibe 1–3 Sätze über dich (mind. ${BIO_MIN} Zeichen).`);
      return;
    }
    const update = { headline: form.headline.trim() || null, bio };
    setSaving(true);
    const { error: saveError } = await supabase.from('tutor_profiles').update(update).eq('id', tutor.id);
    setSaving(false);
    if (saveError) {
      setError('Dein Kursleitungs-Profil konnte nicht gespeichert werden. Bitte versuche es erneut.');
      return;
    }
    setTutor((prev) => ({ ...prev, ...update }));
    setForm({ headline: update.headline || '', bio });
    showNotification?.('Kursleitungs-Profil gespeichert');
  };

  const onPhoto = async (file) => {
    if (!file || adminView) return;
    setError('');
    setUploading(true);
    try {
      const photoUrl = await uploadTutorPhoto(file);
      setTutor((prev) => ({ ...prev, photo_url: photoUrl || prev.photo_url }));
      showNotification?.('Foto gespeichert');
    } catch (err) {
      setError(err.message || 'Das Foto konnte nicht hochgeladen werden.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <section className="rounded-xl border-2 border-orange-200 bg-white p-6 shadow-sm md:p-8" data-testid="box-tutor-profile">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Live-Praxiskurse · Kurs-in-a-Box</p>
      <h2 className="mt-1 text-xl font-bold text-gray-900">Deine Kursleitung</h2>
      <p className="mt-1 text-sm text-gray-600">
        So stellst du dich auf deinen Kursseiten vor. Änderungen erscheinen nach dem Speichern innerhalb von etwa einer Minute unter «Deine Kursleitung».
      </p>
      {adminView && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="box-admin-readonly">{ADMIN_READ_ONLY_HINT}</p>
      )}

      <form onSubmit={onSave} className="mt-6 space-y-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          {tutor.photo_url ? (
            <img src={tutor.photo_url} alt={`Foto von ${tutor.display_name}`} className="h-24 w-24 shrink-0 rounded-full border border-gray-200 object-cover" data-testid="box-tutor-photo" />
          ) : (
            <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-400" data-testid="box-tutor-photo-empty">
              <User className="h-10 w-10" />
            </div>
          )}
          <div>
            <p className="font-bold text-dark">{tutor.display_name}</p>
            <label
              title={adminView ? ADMIN_READ_ONLY_HINT : undefined}
              className={`mt-2 inline-flex cursor-pointer items-center gap-2 rounded-full border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:border-primary hover:text-primary ${uploading ? 'pointer-events-none opacity-60' : ''} ${adminView ? 'cursor-not-allowed opacity-50 hover:border-gray-300 hover:text-gray-700' : ''}`}
            >
              {uploading ? <Loader className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
              {uploading ? 'Foto wird gespeichert …' : tutor.photo_url ? 'Foto ersetzen' : 'Porträtfoto hochladen'}
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                data-testid="box-tutor-photo-input"
                aria-label="Porträtfoto auswählen"
                disabled={adminView}
                onChange={(e) => onPhoto(e.target.files?.[0] || null)}
              />
            </label>
            <p className="mt-1 text-xs text-gray-500">JPG, PNG oder WebP. Ein freundliches Porträt schafft Vertrauen.</p>
          </div>
        </div>

        <div>
          <label className={labelClass} htmlFor="box-tutor-headline">Rolle / Kurzbeschreibung</label>
          <input
            id="box-tutor-headline"
            className={inputClass}
            placeholder="z. B. Ehem. Bankangestellter, Excel-Profi"
            value={form.headline}
            onChange={(e) => setForm({ ...form, headline: e.target.value })}
            maxLength={160}
            readOnly={adminView}
          />
        </div>

        <div>
          <label className={labelClass} htmlFor="box-tutor-bio">Über mich</label>
          <textarea
            id="box-tutor-bio"
            rows={5}
            className={inputClass}
            placeholder="1–3 Sätze: Was kannst du, woher kommt deine Erfahrung?"
            value={form.bio}
            onChange={(e) => setForm({ ...form, bio: e.target.value })}
            maxLength={2000}
            readOnly={adminView}
          />
        </div>

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</p>}

        <div className="flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={saving || !dirty || adminView}
            title={adminView ? ADMIN_READ_ONLY_HINT : undefined}
            className="flex items-center rounded-lg bg-primary px-6 py-3 font-bold text-white shadow-md transition hover:bg-orange-600 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-500"
            data-testid="box-tutor-save"
          >
            {saving ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Kursleitung speichern
          </button>
          {courseSlug && (
            <a
              href={buildBoxCoursePath(courseSlug)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"
              data-testid="box-tutor-course-link"
            >
              So sieht es auf deiner Kursseite aus <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
