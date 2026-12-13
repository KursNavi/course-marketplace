import React, { useEffect, useState } from 'react';
import { CheckCircle, Inbox, Loader, Lock, Mail, Phone, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  describeLeadQuota,
  formatChfAmount,
  LEAD_DECLINE_PAGE_PATH,
  LEAD_REPLY_PAGE_PATH,
  LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS,
  LEAD_UNLOCK_FROM_PRICE_TEXT,
  LEAD_UNLOCK_PRICE_SUMMARY,
} from '../lib/leadPaywall';

const TIER_LABELS = { basic: 'Basic', pro: 'Pro', premium: 'Premium', enterprise: 'Enterprise' };

function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('de-CH');
}

function quotaSentence(quota) {
  if (!quota) return null;
  if (quota.limit === null) return `Im ${TIER_LABELS[quota.tier] || ''}-Paket sind unbegrenzte Anfragen inklusive.`;
  const span = quota.period === LEAD_QUOTA_PERIOD_ROLLING_12_MONTHS ? 'in den letzten 12 Monaten' : 'in diesem Monat';
  const used = quota.used === null || quota.used === undefined ? '–' : Math.min(quota.used, quota.limit);
  return `${used} von ${quota.limit} inklusiven Anfragen ${span} genutzt (${describeLeadQuota(quota.tier)}).`;
}

/** Relativer Pfad der Reaktionsseite (Server liefert eine absolute URL). */
function respondHref(absoluteUrl, expectedPath) {
  if (!absoluteUrl) return null;
  try {
    const url = new URL(absoluteUrl, window.location.origin);
    return url.pathname === expectedPath ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

const declineHref = (lead) => respondHref(lead.declineUrl, LEAD_DECLINE_PAGE_PATH);
const replyHref = (lead) => (lead.repliedAt ? null : respondHref(lead.replyUrl, LEAD_REPLY_PAGE_PATH));

/**
 * Dashboard-Block "Deine Anfragen": Kontingent + gesperrte und freigeschaltete
 * Anfragen. Kontaktdaten liefert der Server nur für freigeschaltete Anfragen.
 */
export default function ProviderLeadsSection() {
  const [state, setState] = useState({ loading: true, quota: null, leads: [], error: null });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { session } = {} } = await supabase.auth.getSession();
        if (!session?.access_token) {
          if (!cancelled) setState({ loading: false, quota: null, leads: [], error: null });
          return;
        }
        const res = await fetch('/api/lead-unlock?action=list', {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || 'Anfragen konnten nicht geladen werden.');
        setState({ loading: false, quota: data.quota || null, leads: data.leads || [], error: null });
      } catch (err) {
        if (!cancelled) setState({ loading: false, quota: null, leads: [], error: err.message });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const { loading, quota, leads, error } = state;
  const locked = leads.filter((lead) => lead.status === 'locked');
  const unlocked = leads.filter((lead) => lead.status === 'unlocked');
  const declined = leads.filter((lead) => lead.status === 'declined');

  return (
    <div className="bg-white p-8 rounded-xl border border-gray-200 shadow-sm" data-testid="provider-leads-section">
      <h2 className="text-2xl font-bold mb-2 flex items-center"><Inbox className="w-6 h-6 mr-2 text-primary" /> Deine Anfragen</h2>

      {loading && (
        <p className="text-gray-500 flex items-center"><Loader className="w-4 h-4 mr-2 animate-spin" /> Laden …</p>
      )}
      {!loading && error && <p className="text-sm text-red-600">{error}</p>}
      {!loading && !error && (
        <>
          <p className="text-gray-600 mb-1">{quotaSentence(quota)}</p>
          {quota?.limit !== null && quota?.limit !== undefined && (
            <p className="text-sm text-gray-500 mb-6" title={`Preisstaffel: ${LEAD_UNLOCK_PRICE_SUMMARY}`}>
              Weitere Anfragen kannst du {LEAD_UNLOCK_FROM_PRICE_TEXT} einzeln freischalten oder kostenlos absagen.
            </p>
          )}
          {(quota?.limit === null || quota?.limit === undefined) && <div className="mb-6" />}

          {locked.length > 0 && (
            <div className="mb-8">
              <h3 className="font-bold text-dark mb-3 flex items-center"><Lock className="w-4 h-4 mr-2 text-orange-500" /> Warten auf Freischaltung</h3>
              <ul className="space-y-3">
                {locked.map((lead) => (
                  <li key={lead.id} className="rounded-lg border border-orange-200 bg-orange-50 p-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <p className="font-semibold text-dark">{lead.courseTitle || 'Kursanfrage'}</p>
                        <p className="text-xs text-gray-500">
                          {formatDate(lead.createdAt)} · {lead.leadIntent === 'team_event' ? 'Firmen-Teamevent / Privatgruppe' : 'Einzelanfrage'}
                          {lead.groupSize ? ` · ca. ${lead.groupSize} Personen` : ''}
                          {lead.region ? ` · ${lead.region}` : ''}
                        </p>
                        {lead.preview && <p className="mt-2 text-sm text-gray-700 whitespace-pre-line">{lead.preview}</p>}
                      </div>
                      <div className="flex shrink-0 flex-col items-stretch gap-2 md:items-end">
                        {lead.unlockUrl && (
                          <a
                            href={lead.unlockUrl}
                            className="rounded-lg bg-primary px-4 py-2 text-center text-sm font-bold text-white hover:bg-orange-600 transition"
                          >
                            Freischalten (CHF {formatChfAmount(lead.priceCents)})
                          </a>
                        )}
                        {replyHref(lead) && (
                          <a
                            href={replyHref(lead)}
                            className="text-center text-xs text-gray-600 underline hover:text-gray-800"
                          >
                            Kurze Rückfrage kostenlos beantworten
                          </a>
                        )}
                        {lead.repliedAt && (
                          <span className="text-center text-xs text-gray-500">Kurzantwort gesendet am {formatDate(lead.repliedAt)}</span>
                        )}
                        {declineHref(lead) && (
                          <a
                            href={declineHref(lead)}
                            className="text-center text-xs text-gray-500 underline hover:text-gray-700"
                          >
                            Anfrage kostenlos absagen
                          </a>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {unlocked.length > 0 && (
            <div>
              <h3 className="font-bold text-dark mb-3 flex items-center"><CheckCircle className="w-4 h-4 mr-2 text-green-600" /> Freigeschaltete Anfragen</h3>
              <ul className="space-y-3">
                {unlocked.map((lead) => (
                  <li key={lead.id} className="rounded-lg border border-gray-200 p-4">
                    <p className="font-semibold text-dark">{lead.courseTitle || 'Kursanfrage'}</p>
                    <p className="text-xs text-gray-500 mb-2">Freigeschaltet am {formatDate(lead.unlockedAt || lead.createdAt)}</p>
                    {lead.contact ? (
                      <div className="text-sm text-gray-800 space-y-1">
                        <p className="font-semibold">{lead.contact.name}</p>
                        {lead.contact.email && (
                          <p className="flex items-center"><Mail className="w-4 h-4 mr-2 text-gray-400" /><a className="text-primary hover:underline" href={`mailto:${lead.contact.email}`}>{lead.contact.email}</a></p>
                        )}
                        {lead.contact.phone && (
                          <p className="flex items-center"><Phone className="w-4 h-4 mr-2 text-gray-400" />{lead.contact.phone}</p>
                        )}
                        {lead.contact.message && <p className="mt-2 whitespace-pre-line text-gray-700">{lead.contact.message}</p>}
                      </div>
                    ) : (
                      <p className="text-sm text-gray-500">Die Kontaktdaten findest du in der Freischaltungs-E-Mail.</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {declined.length > 0 && (
            <div className="mt-8">
              <h3 className="font-bold text-dark mb-3 flex items-center"><XCircle className="w-4 h-4 mr-2 text-gray-400" /> Abgesagte Anfragen</h3>
              <ul className="space-y-2">
                {declined.map((lead) => (
                  <li key={lead.id} className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
                    <span className="font-semibold text-gray-700">{lead.courseTitle || 'Kursanfrage'}</span>
                    {' · '}{formatDate(lead.createdAt)} · kostenlos abgesagt
                  </li>
                ))}
              </ul>
            </div>
          )}

          {locked.length === 0 && unlocked.length === 0 && declined.length === 0 && (
            <p className="text-sm text-gray-500">Aktuell gibt es keine gesperrten oder freigeschalteten Anfragen. Anfragen innerhalb deines Kontingents erhältst du wie gewohnt direkt per E-Mail.</p>
          )}
        </>
      )}
    </div>
  );
}
