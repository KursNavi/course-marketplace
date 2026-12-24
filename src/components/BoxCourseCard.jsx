import React from 'react';
import { BadgeCheck, Calendar, MapPin, Monitor, User, Zap } from 'lucide-react';
import { DEFAULT_COURSE_IMAGE } from '../lib/imageUtils';
import { BOX_CARD_BADGE, BOX_VERIFIED_BADGE, boxSessionCount, formatBoxDateShort, formatBoxTimeRange } from '../lib/boxCoursePublic';
import { navigateInternal } from '../lib/navigation';

/**
 * Karte eines Kurs-in-a-Box-Kurses. Gleicher Aufbau wie die Trefferkarten der
 * Kurssuche (Bild links, Text rechts, Preiszeile unten), aber mit eigenem
 * Abzeichen und Link auf /k/<slug> statt /courses/….
 */
export default function BoxCourseCard({ card, eager = false }) {
  const online = card.location_mode === 'online';
  const sessions = boxSessionCount(card);
  const when = sessions > 1
    ? `Start: ${formatBoxDateShort(card.start_at)} · ${sessions} Termine`
    : [formatBoxDateShort(card.start_at), formatBoxTimeRange(card.start_at, card.duration_minutes)].filter(Boolean).join(', ');

  return (
    <article
      className="relative bg-white rounded-lg border border-orange-100 overflow-hidden hover:shadow-md hover:border-orange-200 transition-all duration-300 group"
      data-testid="box-course-card"
      data-slug={card.slug}
    >
      <div className="absolute inset-y-0 left-0 w-1 bg-primary" aria-hidden="true"></div>
      <a href={card.path} onClick={(e) => navigateInternal(e, card.path)} className="flex gap-3 p-3 cursor-pointer" style={{ textDecoration: 'none', color: 'inherit' }}>
        <div className="relative w-28 sm:w-40 aspect-video self-start shrink-0 rounded-md overflow-hidden bg-primaryLight">
          <img
            src={card.image_url || DEFAULT_COURSE_IMAGE}
            alt={`${card.title} – Live-Praxiskurs`}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            width="600"
            height="338"
            className="w-full h-full object-cover transform group-hover:scale-105 transition-transform duration-300"
          />
          {card.progress?.secured && (
            <div className="absolute top-1 left-1 bg-emerald-600/95 text-white px-1.5 py-0.5 rounded text-[9px] font-bold shadow-sm">
              Findet statt
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 flex flex-col justify-center">
          <div className="flex flex-wrap items-center gap-1 mb-1">
            <span
              className="inline-flex w-fit items-center gap-1 rounded-full bg-primaryLight px-2 py-0.5 text-[10px] font-bold text-orange-800"
              data-testid="box-course-badge"
            >
              <Zap className="w-3 h-3" aria-hidden="true" />
              {BOX_CARD_BADGE}
            </span>
            {card.tutor?.verified && (
              <span
                className="inline-flex w-fit items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
                data-testid="box-course-verified-badge"
              >
                <BadgeCheck className="w-3 h-3" aria-hidden="true" />
                {BOX_VERIFIED_BADGE}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5 text-xs text-gray-500 mb-1 flex-wrap">
            {card.tutor?.display_name && (
              <span className="inline-flex items-center gap-1 min-w-0">
                {card.tutor.verified ? <BadgeCheck className="w-3 h-3 shrink-0 text-emerald-600" /> : <User className="w-3 h-3 shrink-0" />}
                <span className="truncate max-w-[9rem]" title={card.tutor.display_name}>{card.tutor.display_name}</span>
              </span>
            )}
            <span className="inline-flex items-center gap-1 shrink-0">
              {online ? <Monitor className="w-3 h-3" /> : <MapPin className="w-3 h-3" />}
              {online ? 'Online live' : (card.canton || 'Vor Ort')}
            </span>
          </div>
          <h3 className="font-bold text-base sm:text-lg text-dark leading-snug line-clamp-2 font-heading">{card.title}</h3>
          {when && (
            <p className="text-xs text-gray-600 mt-0.5 inline-flex items-center gap-1">
              <Calendar className="w-3 h-3" aria-hidden="true" /> {when}
            </p>
          )}
        </div>
      </a>
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-gray-100">
        <span className="font-heading font-bold text-primary text-sm leading-tight">
          {card.price_label}
          <span className="ml-1 text-[10px] font-normal text-gray-500">Endpreis</span>
        </span>
        {card.progress?.headline && (
          <span className={`text-[11px] font-semibold text-right ${card.progress.secured ? 'text-emerald-700' : 'text-gray-600'}`}>
            {card.progress.headline}
          </span>
        )}
      </div>
    </article>
  );
}
