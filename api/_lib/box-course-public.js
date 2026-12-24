/**
 * Kurs-in-a-Box: Server-Bausteine für die öffentliche Kursseite /k/<slug>.
 *
 *  - loadBoxCoursePublic: liest Kurs, Kursleitung, belegte Plätze und
 *    Bewertungen mit der Service-Rolle und gibt NUR die öffentliche
 *    Datenform zurück (toPublicBoxCourse). meeting_link_hidden wird gar nicht
 *    erst abgefragt; der Empfehlungscode wird nur zum Vergleichen gelesen.
 *  - buildBoxHeadMeta: Titel/Beschreibung/OpenGraph für WhatsApp & LinkedIn.
 *  - buildBoxOgImageElement: Layout des Vorschaubilds (1200×630, @vercel/og).
 *  - buildBoxFlyerPdf: QR-Flyer (A4/A5) mit pdfkit und qrcode.
 */

import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import {
  BOX_ACTIVE_BOOKING_STATUSES,
  BOX_LISTED_STATUSES,
  BOX_PUBLIC_STATUSES,
  boxLocationLabel,
  boxSessionCount,
  buildBoxCoursePath,
  excerptText,
  formatBoxDateLong,
  formatBoxDateShort,
  formatBoxDuration,
  formatBoxSessions,
  formatBoxTimeRange,
  resolveBoxPrice,
  toBoxCourseCard,
  toPublicBoxCourse,
} from '../../src/lib/boxCoursePublic.js';

// Bewusst ohne meeting_link_hidden.
const COURSE_COLUMNS = [
  'id', 'tutor_id', 'slug', 'title', 'description', 'learning_outcomes', 'topic_area',
  'location_mode', 'location_text', 'canton', 'start_at', 'duration_minutes', 'confirm_deadline',
  'min_participants', 'max_participants', 'tutor_price_chf', 'buyer_service_fee_pct',
  'display_price_chf', 'byos_ref_code', 'image_url', 'status', 'session_count', 'schedule_note',
].join(', ');

const TUTOR_COLUMNS = 'id, user_id, display_name, headline, bio, linkedin_url, city, verification_status';

/** Marker: Datenbank hat geantwortet, Kurs ist nicht öffentlich. */
export const BOX_COURSE_NOT_FOUND = Symbol('box-course-not-found');

async function loadTutor(supabase, tutorId) {
  // photo_url gibt es erst ab Migration 20261223120000. Fehlt die Spalte
  // (Migration noch nicht angewendet), ohne Foto weiterarbeiten.
  const withPhoto = await supabase
    .from('tutor_profiles')
    .select(`${TUTOR_COLUMNS}, photo_url`)
    .eq('id', tutorId)
    .maybeSingle();
  if (!withPhoto.error) return withPhoto.data;
  const fallback = await supabase
    .from('tutor_profiles')
    .select(TUTOR_COLUMNS)
    .eq('id', tutorId)
    .maybeSingle();
  if (fallback.error) throw fallback.error;
  return fallback.data;
}

/** Rohdaten (inkl. byos_ref_code) — nur serverintern verwenden. */
export async function loadBoxCourseRow(supabase, slug, { includeDrafts = false } = {}) {
  let query = supabase.from('box_courses').select(COURSE_COLUMNS).eq('slug', slug);
  if (!includeDrafts) query = query.in('status', BOX_PUBLIC_STATUSES);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * @returns {Promise<object|symbol>} öffentliche Datenform oder BOX_COURSE_NOT_FOUND.
 *   Wirft bei Datenbankfehlern.
 */
export async function loadBoxCoursePublic(supabase, slug, ref) {
  const course = await loadBoxCourseRow(supabase, slug);
  if (!course) return BOX_COURSE_NOT_FOUND;

  const [tutor, bookings, reviews] = await Promise.all([
    loadTutor(supabase, course.tutor_id),
    supabase
      .from('box_bookings')
      .select('id', { count: 'exact', head: true })
      .eq('course_id', course.id)
      .in('status', BOX_ACTIVE_BOOKING_STATUSES),
    supabase
      .from('box_reviews')
      .select('rating, comment, reviewer_first_name, created_at')
      .eq('tutor_id', course.tutor_id)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);
  if (bookings.error) throw bookings.error;

  const viaRef = Boolean(ref) && ref === String(course.byos_ref_code || '').toLowerCase();
  return toPublicBoxCourse(course, tutor, {
    reservedCount: bookings.count || 0,
    reviews: reviews.error ? [] : reviews.data,
    viaRef,
  });
}

// ---------------------------------------------------------------------------
// Listen: Suche, Startseite, /live-praxiskurse, Sitemap (Sprint 4)
// ---------------------------------------------------------------------------

/** Höchstzahl Karten pro Abfrage — reicht für Übersicht und Startseite. */
export const BOX_CARDS_LIMIT = 60;

/**
 * Aktive Kurse (sammelt / findet statt, Start in der Zukunft), nach Datum.
 * Nur Spalten aus COURSE_COLUMNS ohne Empfehlungscode.
 */
export async function loadActiveBoxCourseRows(supabase, { now = new Date(), limit = BOX_CARDS_LIMIT, columns } = {}) {
  const { data, error } = await supabase
    .from('box_courses')
    .select(columns || COURSE_COLUMNS.replace(', byos_ref_code', ''))
    .in('status', BOX_LISTED_STATUSES)
    .gt('start_at', now.toISOString())
    .order('start_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

/**
 * Kurskarten inkl. Kursleitung und belegter Plätze.
 * @returns {Promise<object[]>} Wirft bei Datenbankfehlern der Kursabfrage.
 */
export async function loadBoxCourseCards(supabase, { now = new Date(), limit = BOX_CARDS_LIMIT } = {}) {
  const courses = await loadActiveBoxCourseRows(supabase, { now, limit });
  if (courses.length === 0) return [];
  const courseIds = courses.map((c) => c.id);
  const tutorIds = [...new Set(courses.map((c) => c.tutor_id).filter(Boolean))];

  const loadTutors = async () => {
    const withPhoto = await supabase.from('tutor_profiles').select('id, display_name, verification_status, photo_url').in('id', tutorIds);
    if (!withPhoto.error) return withPhoto.data || [];
    const fallback = await supabase.from('tutor_profiles').select('id, display_name, verification_status').in('id', tutorIds);
    return fallback.error ? [] : (fallback.data || []);
  };

  const [tutors, bookings] = await Promise.all([
    tutorIds.length ? loadTutors() : [],
    supabase.from('box_bookings').select('course_id').in('course_id', courseIds).in('status', BOX_ACTIVE_BOOKING_STATUSES),
  ]);
  const tutorById = new Map(tutors.map((t) => [t.id, t]));
  const countByCourse = new Map();
  for (const row of (bookings.error ? [] : bookings.data || [])) {
    countByCourse.set(row.course_id, (countByCourse.get(row.course_id) || 0) + 1);
  }
  return courses.map((course) => toBoxCourseCard(course, tutorById.get(course.tutor_id) || null, {
    reservedCount: countByCourse.get(course.id) || 0,
  }));
}

// ---------------------------------------------------------------------------
// Kopfzeilen für Suchmaschinen und Link-Vorschauen
// ---------------------------------------------------------------------------

export function buildBoxOgImageUrl(baseUrl, slug, viaRef, ref) {
  const params = new URLSearchParams({ slug, format: 'og' });
  if (viaRef && ref) params.set('ref', ref);
  return `${baseUrl}/api/box-course?${params.toString()}`;
}

export function buildBoxHeadMeta(data, { baseUrl, ref }) {
  const { course, price } = data;
  const date = formatBoxDateShort(course.start_at);
  const time = formatBoxTimeRange(course.start_at, course.duration_minutes);
  const where = course.location_mode === 'online' ? 'Online' : boxLocationLabel(course);
  const when = boxSessionCount(course) > 1 ? `Start: ${date} · ${formatBoxSessions(course)}` : `${date}, ${time}`;
  const summary = `${when} · ${where} · ${price.label}`;
  const description = excerptText(`${summary}. ${course.description || ''}`, 300);
  return {
    canonical: `${baseUrl}${buildBoxCoursePath(course.slug)}`,
    title: `${course.title} – Live-Praxiskurs | KursNavi`,
    description,
    ogTitle: `${course.title} · ${price.label}`,
    ogDescription: `Live-Praxiskurs auf KursNavi.ch · ${summary}`,
    ogType: 'website',
    ogImage: buildBoxOgImageUrl(baseUrl, course.slug, data.via_ref, ref),
    ogImageAlt: `${course.title} – ${date} – ${price.label} – Live-Praxiskurs auf KursNavi.ch`,
  };
}

// ---------------------------------------------------------------------------
// Vorschaubild (satori-Elementbaum, ohne JSX)
// ---------------------------------------------------------------------------

const h = (type, style, children) => ({ type, props: { style, children } });

export function buildBoxOgImageElement(data) {
  const { course, price, tutor } = data;
  const title = excerptText(course.title, 90);
  const titleSize = title.length > 60 ? 54 : 66;
  const multi = boxSessionCount(course) > 1;
  const when = multi
    ? `Start: ${formatBoxDateLong(course.start_at)} · ${formatBoxTimeRange(course.start_at, course.duration_minutes)}`
    : `${formatBoxDateLong(course.start_at)} · ${formatBoxTimeRange(course.start_at, course.duration_minutes)}`;
  const where = [
    course.location_mode === 'online' ? 'Online (live)' : boxLocationLabel(course),
    multi ? excerptText(formatBoxSessions(course), 60) : formatBoxDuration(course.duration_minutes),
  ].filter(Boolean).join(' · ');

  // Feste Pixelmasse statt 100 % + Innenabstand: so stimmt das Layout
  // unabhängig davon, wie satori die Box-Grösse berechnet.
  return h('div', {
    width: 1200, height: 630, display: 'flex', backgroundColor: '#FAF5F0', fontFamily: 'Geist', color: '#333333',
  }, [
    h('div', { display: 'flex', width: 24, height: 630, backgroundColor: '#FA6E28' }, ''),
    h('div', {
      display: 'flex', flexDirection: 'column', width: 1176 - 128, height: 630 - 112, margin: '56px 64px',
    }, [
    h('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }, [
      h('div', {
        display: 'flex', backgroundColor: '#FFF0EB', color: '#C2410C', fontSize: 28,
        padding: '10px 24px', borderRadius: 999,
      }, 'Live-Praxiskurs auf KursNavi.ch'),
      h('div', { display: 'flex', fontSize: 30, color: '#FA6E28' }, 'KursNavi'),
    ]),
    h('div', {
      display: 'flex', marginTop: 40, fontSize: titleSize, lineHeight: 1.25, fontWeight: 700,
      color: '#1F2937',
    }, title),
    h('div', { display: 'flex', flexDirection: 'column', marginTop: 28, fontSize: 32, color: '#4B5563' }, [
      h('div', { display: 'flex' }, when),
      h('div', { display: 'flex', marginTop: 8 }, where),
    ]),
    h('div', { display: 'flex', flexGrow: 1 }, ''),
    h('div', { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }, [
      h('div', { display: 'flex', flexDirection: 'column' }, [
        h('div', { display: 'flex', fontSize: 72, color: '#FA6E28', fontWeight: 700 }, price.label),
        h('div', { display: 'flex', fontSize: 24, color: '#6B7280', marginTop: 4 }, price.note),
      ]),
      tutor ? h('div', { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', fontSize: 28, color: '#374151' }, [
        h('div', { display: 'flex' }, `mit ${excerptText(tutor.display_name, 40)}`),
        tutor.verified
          ? h('div', {
            display: 'flex', marginTop: 10, fontSize: 22, color: '#047857', backgroundColor: '#D1FAE5',
            padding: '6px 16px', borderRadius: 999,
          }, 'Geprüfter Praktiker')
          : h('div', { display: 'flex' }, ''),
      ]) : h('div', { display: 'flex' }, ''),
    ]),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// QR-Flyer (PDF)
// ---------------------------------------------------------------------------

export const FLYER_SIZES = Object.freeze({ A4: [595.28, 841.89], A5: [419.53, 595.28] });

function drawQr(doc, text, x, y, size) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const quiet = 2;
  const cell = size / (count + quiet * 2);
  doc.save();
  doc.rect(x, y, size, size).fill('#FFFFFF');
  doc.fillColor('#111111');
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.modules.get(row, col)) {
        doc.rect(x + (col + quiet) * cell, y + (row + quiet) * cell, cell + 0.2, cell + 0.2).fill();
      }
    }
  }
  doc.restore();
}

/**
 * @param {object} course - Rohzeile (title, description, start_at, …, tutor_price_chf)
 * @param {object} options
 * @param {string} options.link - Tracking-Link (mit ?ref=)
 * @param {string} [options.tutorName]
 * @param {'A4'|'A5'} [options.size]
 * @returns {Promise<Buffer>}
 */
export function buildBoxFlyerPdf(course, { link, tutorName, size = 'A4' }) {
  const [width, height] = FLYER_SIZES[size] || FLYER_SIZES.A4;
  const scale = width / FLYER_SIZES.A4[0];
  const margin = 48 * scale;
  const inner = width - margin * 2;
  const price = resolveBoxPrice(course, { viaRef: true });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [width, height],
      // Unten wenig Rand, damit die Link-Zeile nicht auf eine 2. Seite rutscht.
      margins: { top: margin, left: margin, right: margin, bottom: 12 * scale },
      info: { Title: `${course.title} – KursNavi`, Author: tutorName || 'KursNavi' },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Kopfband
    doc.rect(0, 0, width, 14 * scale).fill('#FA6E28');
    doc.fillColor('#C2410C').font('Helvetica-Bold').fontSize(12 * scale)
      .text('LIVE-PRAXISKURS AUF KURSNAVI.CH', margin, margin, { width: inner, characterSpacing: 1 });

    doc.moveDown(0.8);
    doc.fillColor('#1F2937').font('Helvetica-Bold').fontSize(30 * scale)
      .text(course.title, { width: inner, lineGap: 2 });

    doc.moveDown(0.6);
    doc.fillColor('#374151').font('Helvetica').fontSize(14 * scale)
      .text(`${boxSessionCount(course) > 1 ? 'Start: ' : ''}${formatBoxDateLong(course.start_at)}, ${formatBoxTimeRange(course.start_at, course.duration_minutes)}`, { width: inner })
      .text(`${boxLocationLabel(course)} · ${boxSessionCount(course) > 1 ? formatBoxSessions(course) : formatBoxDuration(course.duration_minutes)}`, { width: inner });
    if (tutorName) doc.text(`Kursleitung: ${tutorName}`, { width: inner });

    const description = excerptText(course.description, size === 'A5' ? 260 : 420);
    if (description) {
      doc.moveDown(0.8);
      doc.fillColor('#4B5563').fontSize(12 * scale).text(description, { width: inner, lineGap: 2 });
    }

    const outcomes = (Array.isArray(course.learning_outcomes) ? course.learning_outcomes : [])
      .filter(Boolean).slice(0, size === 'A5' ? 3 : 4);
    if (outcomes.length) {
      doc.moveDown(0.8);
      doc.fillColor('#1F2937').font('Helvetica-Bold').fontSize(13 * scale).text('Das nimmst du mit:', { width: inner });
      doc.font('Helvetica').fontSize(12 * scale).fillColor('#374151');
      outcomes.forEach((o) => doc.text(`•  ${excerptText(o, 90)}`, { width: inner, lineGap: 2 }));
    }

    // Preis + QR im unteren Teil
    const qrSize = Math.min(220 * scale, inner * 0.5);
    const blockTop = Math.max(doc.y + 24 * scale, height - margin - qrSize - 70 * scale);
    doc.fillColor('#FA6E28').font('Helvetica-Bold').fontSize(40 * scale)
      .text(price.label, margin, blockTop, { width: inner - qrSize - 16 * scale });
    doc.fillColor('#4B5563').font('Helvetica').fontSize(11 * scale)
      .text('Endpreis · 0 % Servicegebühr über diesen Link', { width: inner - qrSize - 16 * scale })
      .moveDown(0.6)
      .text('Kostenlos reservieren – bezahlt wird mit TWINT oder Karte erst, wenn genug Teilnehmende dabei sind.', { width: inner - qrSize - 16 * scale, lineGap: 1 });

    drawQr(doc, link, width - margin - qrSize, blockTop, qrSize);
    doc.fillColor('#6B7280').fontSize(9 * scale)
      .text('QR-Code scannen & Platz reservieren', width - margin - qrSize, blockTop + qrSize + 6 * scale, { width: qrSize, align: 'center' });

    doc.fillColor('#9CA3AF').fontSize(9 * scale)
      .text(link, margin, height - 32 * scale, { width: inner, align: 'center', lineBreak: false });

    doc.end();
  });
}
