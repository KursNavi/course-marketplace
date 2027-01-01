import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Link2, Linkedin, Loader, MessageCircle, QrCode } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { BASE_URL } from '../lib/siteConfig';
import {
  buildBoxCoursePath,
  buildBoxLinkedInPost,
  buildBoxTrackingLink,
  buildBoxWhatsAppMessage,
} from '../lib/boxCoursePublic';
import { BOX_FEES } from '../lib/kursInABox';
import { fetchMyBoxRefCodes } from '../lib/boxCourseClient';
import BoxCopyButton from './BoxCopyButton';

/** Flyer als PDF vom Server holen und herunterladen (nur eigene Kurse). */
async function downloadFlyer(slug, size) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch('/api/box-course', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: 'flyer', slug, size }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data?.error || 'Der Flyer konnte nicht erstellt werden.');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kursnavi-flyer-${slug}-${size}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ShareBlock({ icon: Icon, title, children }) {
  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4">
      <p className="flex items-center gap-2 text-sm font-bold text-dark"><Icon className="h-4 w-4 text-primary" />{title}</p>
      <div className="mt-2">{children}</div>
    </div>
  );
}

/**
 * Werbe-Paket: persönlicher Link, LinkedIn-Post, WhatsApp-Nachricht, QR-Flyer.
 * `course` braucht id, slug, title, description, learning_outcomes, start_at,
 * duration_minutes, location_mode, location_text, tutor_price_chf.
 * Der Empfehlungscode ist nicht öffentlich lesbar und wird über
 * get_my_box_course_ref_codes geholt (nur eigene Kurse).
 * refCode: im Admin-Impersonate-Modus schon mitgeliefert (Admin-Schnittstelle);
 * dann wird nichts nachgeladen. null = kein Code vorhanden.
 */
export default function BoxShareKit({ course, baseUrl = BASE_URL, refCode }) {
  const given = refCode !== undefined;
  const [flyerState, setFlyerState] = useState({ loading: null, error: '' });
  const [loadedRef, setRefState] = useState({ status: 'loading', code: null });
  const refState = given ? (refCode ? { status: 'ready', code: refCode } : { status: 'error', code: null }) : loadedRef;

  useEffect(() => {
    if (given) return undefined;
    let active = true;
    fetchMyBoxRefCodes()
      .then((codes) => {
        if (!active) return;
        const code = codes[course.id];
        setRefState(code ? { status: 'ready', code } : { status: 'error', code: null });
      })
      .catch(() => { if (active) setRefState({ status: 'error', code: null }); });
    return () => { active = false; };
  }, [course.id, given]);

  const link = refState.code ? buildBoxTrackingLink(baseUrl, course.slug, refState.code) : '';
  const linkedInPost = link ? buildBoxLinkedInPost(course, link) : '';
  const whatsApp = link ? buildBoxWhatsAppMessage(course, link) : '';

  const onFlyer = async (size) => {
    setFlyerState({ loading: size, error: '' });
    try {
      await downloadFlyer(course.slug, size);
      setFlyerState({ loading: null, error: '' });
    } catch (err) {
      setFlyerState({ loading: null, error: err.message });
    }
  };

  return (
    <div className="rounded-2xl border border-orange-100 bg-primaryLight/60 p-4 sm:p-5 text-left" data-testid="box-share-kit">
      <p className="font-bold text-dark">
        Teile deinen Kurs &amp; spare deinen Kontakten die Servicegebühr (nur {BOX_FEES.byosFeePct} % Pauschale für dich)
      </p>
      <p className="mt-1 text-sm text-gray-600">
        Wer über deinen persönlichen Link bucht, zahlt 0 % Servicegebühr. Du zahlst dann nur die {BOX_FEES.byosFeePct} % Zahlungs- &amp; Tool-Pauschale statt {BOX_FEES.tutorFeePct} % Vermittlungsgebühr.
      </p>

      <div className="mt-4 grid gap-3">
        {refState.status === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-gray-600" data-testid="box-share-loading"><Loader className="h-4 w-4 animate-spin" /> Dein persönlicher Link wird geladen …</p>
        )}
        {refState.status === 'error' && (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700" role="alert" data-testid="box-share-error">
            Dein persönlicher Link konnte gerade nicht geladen werden. Bitte lade die Seite neu. Der QR-Flyer funktioniert trotzdem.
          </p>
        )}
        {refState.status === 'ready' && (<>
        <ShareBlock icon={Link2} title="Dein persönlicher Link">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input readOnly value={link} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 font-mono text-xs text-gray-800" data-testid="box-share-link" aria-label="Persönlicher Link" />
            <BoxCopyButton text={link} label="Link kopieren" testId="box-share-copy-link" />
          </div>
          <a href={buildBoxCoursePath(course.slug)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
            Öffentliche Kursseite ansehen <ExternalLink className="h-3 w-3" />
          </a>
        </ShareBlock>

        <ShareBlock icon={Linkedin} title="Fertiger LinkedIn-Post">
          <textarea readOnly value={linkedInPost} rows={8} className="w-full rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-800" data-testid="box-share-linkedin" aria-label="LinkedIn-Post" />
          <BoxCopyButton text={linkedInPost} label="LinkedIn-Post kopieren" className="mt-2" testId="box-share-copy-linkedin" />
        </ShareBlock>

        <ShareBlock icon={MessageCircle} title="WhatsApp-Nachricht für Freunde & Ex-Kollegen">
          <textarea readOnly value={whatsApp} rows={5} className="w-full rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-800" data-testid="box-share-whatsapp" aria-label="WhatsApp-Nachricht" />
          <div className="mt-2 flex flex-wrap gap-2">
            <BoxCopyButton text={whatsApp} label="Nachricht kopieren" testId="box-share-copy-whatsapp" />
            <a href={`https://wa.me/?text=${encodeURIComponent(whatsApp)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-full bg-[#25D366] px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
              <MessageCircle className="h-4 w-4" /> In WhatsApp öffnen
            </a>
          </div>
        </ShareBlock>
        </>)}

        <ShareBlock icon={QrCode} title="QR-Flyer für Coworking, Café oder Quartierladen">
          <p className="text-xs text-gray-600">PDF mit Kurstitel, Datum, Preis, Kurzbeschreibung und grossem QR-Code auf deinen persönlichen Link.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {['A4', 'A5'].map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => onFlyer(size)}
                disabled={Boolean(flyerState.loading)}
                className="inline-flex items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                data-testid={`box-share-flyer-${size}`}
              >
                {flyerState.loading === size ? <Loader className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                QR-Flyer als PDF herunterladen ({size})
              </button>
            ))}
          </div>
          {flyerState.error && <p className="mt-2 text-xs text-red-600" role="alert">{flyerState.error}</p>}
        </ShareBlock>
      </div>
    </div>
  );
}
