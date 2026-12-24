/**
 * Kurs-in-a-Box: die zwei automatischen PDF-Belege.
 *
 *  1. Weiterbildungs- & Spesenquittung (direkt nach der Zahlung, E-Mail-Anhang)
 *     Klar getrennt:
 *       (a) Kursleistung — im Namen und mit Adresse der Kursleitung;
 *           Inkasso durch LifeSkills360 GmbH in direkter Stellvertretung.
 *       (b) KursNavi-Servicegebühr — im Namen der LifeSkills360 GmbH
 *           (Marktplatz 7 %, persönlicher Link CHF 0).
 *  2. Teilnahmebestätigung (nach Kursende über /k/bestaetigung/<hash>)
 *     Strikt «Teilnahmebestätigung» — nie Diplom, Zertifikat o. Ä. (AGB B8).
 *
 * Inhalt (build…Model) und Zeichnen (render…) sind getrennt: Die Modelle
 * sind reine Funktionen und testbar, das PDF zeichnet nur, was dort steht.
 * Schweizer Schreibweise (immer «ss», siehe tests/swiss-spelling.test.js).
 */

import PDFDocument from 'pdfkit';
import {
  boxLocationLabel,
  boxCourseEndEstimate,
  boxSessionCount,
  boxTotalMinutes,
  formatBoxDateLong,
  formatBoxDuration,
  formatBoxSchedule,
  formatBoxSessions,
  formatBoxTimeRange,
} from '../../src/lib/boxCoursePublic.js';

export const LIFESKILLS = Object.freeze({
  name: 'LifeSkills360 GmbH',
  street: 'Talrain 25',
  city: '6043 Adligenswil',
  uid: 'CHE-350.398.166',
  brand: 'KursNavi',
  web: 'kursnavi.ch',
  // Bestätigt am 24.12.2026: nicht MWST-pflichtig. Ändert sich das, braucht
  // die Servicegebühr MWST-Nummer und Satz auf der Quittung.
  vatNote: "Nicht MWST-pflichtig (Jahresumsatz unter CHF 100'000)",
});

const ORANGE = '#FA6E28';
const DARK = '#1F2937';
const GREY = '#4B5563';
const LIGHT = '#9CA3AF';

const cents = (value) => Math.round(Number(value || 0) * 100);
/** «214.00» (Schweizer Tausender-Apostroph) */
export function formatAmount(value) {
  const num = cents(value) / 100;
  return num.toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
}

export function tutorAddressLine(tutor) {
  const cityLine = [tutor?.postal_code, tutor?.city].filter(Boolean).join(' ');
  return [tutor?.display_name, tutor?.address_line, cityLine].map((p) => String(p || '').trim()).filter(Boolean).join(', ');
}

export function receiptNumber(booking) {
  const year = new Date(booking.paid_at || Date.now()).getUTCFullYear();
  return `KN-${year}-${String(booking.id).replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// 1. Spesenquittung
// ---------------------------------------------------------------------------

export function buildBoxReceiptModel({ booking, course, tutor }) {
  const totalCents = cents(booking.applied_total_chf);
  const feeCents = cents(booking.buyer_fee_chf);
  const courseCents = totalCents - feeCents;
  const viaOwnLink = booking.source_ref === 'byos';
  const feePct = Number(course.buyer_service_fee_pct ?? 7);
  const multi = boxSessionCount(course) > 1;
  const when = multi
    ? formatBoxSchedule(course)
    : [formatBoxDateLong(course.start_at), formatBoxTimeRange(course.start_at, course.duration_minutes)].filter(Boolean).join(', ');

  return {
    title: 'Quittung',
    subtitle: 'Weiterbildung – Beleg für Spesenabrechnung und Steuererklärung',
    number: receiptNumber(booking),
    paidOn: formatDate(booking.paid_at),
    paymentMethod: 'TWINT / Karte (über Stripe)',
    recipient: [booking.buyer_name, booking.company_name, booking.buyer_email].filter(Boolean),
    courseSection: {
      heading: 'A  Kursleistung',
      partner: `Vertragspartner: ${tutorAddressLine(tutor) || 'Kursleitung gemäss Kursseite'}`,
      agency: `Inkasso durch ${LIFESKILLS.name} in direkter Stellvertretung (Art. 32 ff. OR)`,
      lines: [
        { label: course.title, detail: [when, multi ? '' : formatBoxDuration(course.duration_minutes), boxLocationLabel(course)].filter(Boolean).join(' · '), amount: formatAmount(courseCents / 100) },
      ],
    },
    feeSection: {
      heading: 'B  KursNavi-Servicegebühr',
      provider: `${LIFESKILLS.name}, ${LIFESKILLS.street}, ${LIFESKILLS.city} · UID ${LIFESKILLS.uid}`,
      vat: LIFESKILLS.vatNote,
      lines: [
        viaOwnLink
          ? { label: 'Buchung über den persönlichen Link der Kursleitung', detail: '0 % Servicegebühr', amount: formatAmount(0) }
          : { label: `Servicegebühr Marktplatz (${String(feePct).replace('.', ',')} %, auf ganze Franken gerundet)`, detail: '', amount: formatAmount(feeCents / 100) },
      ],
    },
    total: formatAmount(totalCents / 100),
    notes: [
      'Bezahlt – es ist kein weiterer Betrag offen.',
      'Diese Quittung kann als Beleg für Weiterbildungskosten (Spesenabrechnung beim Arbeitgeber oder Steuererklärung) verwendet werden.',
      `Der Kursvertrag besteht zwischen der teilnehmenden Person und der Kursleitung. ${LIFESKILLS.name} (${LIFESKILLS.brand}) wickelt die Zahlung technisch ab.`,
    ],
  };
}

function pdfBuffer(build, info) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 56, left: 56, right: 56, bottom: 40 }, info });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

function header(doc, rightLabel) {
  const width = doc.page.width;
  doc.rect(0, 0, width, 10).fill(ORANGE);
  doc.fillColor(ORANGE).font('Helvetica-Bold').fontSize(20).text(LIFESKILLS.brand, 56, 40, { lineBreak: false });
  doc.fillColor(GREY).font('Helvetica').fontSize(10).text(rightLabel, 56, 46, { width: width - 112, align: 'right' });
  doc.moveTo(56, 72).lineTo(width - 56, 72).strokeColor('#E5E7EB').lineWidth(1).stroke();
}

function amountRow(doc, { label, detail, amount }, y, inner) {
  doc.fillColor(DARK).font('Helvetica').fontSize(11).text(label, 56, y, { width: inner - 120 });
  const afterLabel = doc.y;
  doc.text(`CHF ${amount}`, 56 + inner - 110, y, { width: 110, align: 'right' });
  let bottom = afterLabel;
  if (detail) {
    doc.fillColor(GREY).fontSize(9).text(detail, 56, afterLabel + 2, { width: inner - 120 });
    bottom = doc.y;
  }
  return bottom + 8;
}

export function renderBoxReceiptPdf(model) {
  return pdfBuffer((doc) => {
    const inner = doc.page.width - 112;
    header(doc, `${model.title} ${model.number}`);

    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(22).text(model.title, 56, 96);
    doc.fillColor(GREY).font('Helvetica').fontSize(10).text(model.subtitle);

    const metaTop = 150;
    doc.fillColor(LIGHT).fontSize(8).text('QUITTUNGSNUMMER', 56, metaTop).text('BEZAHLT AM', 220, metaTop).text('ZAHLUNGSART', 340, metaTop);
    doc.fillColor(DARK).fontSize(10).text(model.number, 56, metaTop + 11).text(model.paidOn, 220, metaTop + 11).text(model.paymentMethod, 340, metaTop + 11);

    doc.fillColor(LIGHT).fontSize(8).text('AUSGESTELLT FÜR', 56, metaTop + 40);
    doc.fillColor(DARK).fontSize(10);
    model.recipient.forEach((line, i) => doc.font(i === 0 ? 'Helvetica-Bold' : 'Helvetica').text(line, 56, doc.y + 1));

    let y = doc.y + 24;
    for (const section of [model.courseSection, model.feeSection]) {
      doc.rect(56, y, inner, 20).fill('#FFF4EE');
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(11).text(section.heading, 64, y + 5);
      y += 28;
      doc.fillColor(GREY).font('Helvetica').fontSize(9);
      for (const meta of [section.partner, section.agency, section.provider, section.vat].filter(Boolean)) {
        doc.text(meta, 56, y, { width: inner });
        y = doc.y + 2;
      }
      y += 6;
      for (const line of section.lines) y = amountRow(doc, line, y, inner);
      y += 6;
    }

    doc.moveTo(56, y).lineTo(56 + inner, y).strokeColor(DARK).lineWidth(1.2).stroke();
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(13)
      .text('Total bezahlt', 56, y + 10)
      .text(`CHF ${model.total}`, 56 + inner - 160, y + 10, { width: 160, align: 'right' });

    doc.fillColor(GREY).font('Helvetica').fontSize(9);
    let noteY = y + 48;
    for (const note of model.notes) {
      doc.text(note, 56, noteY, { width: inner, lineGap: 1 });
      noteY = doc.y + 6;
    }

    doc.fillColor(LIGHT).fontSize(8).text(
      `${LIFESKILLS.name} · ${LIFESKILLS.street} · ${LIFESKILLS.city} · UID ${LIFESKILLS.uid} · ${LIFESKILLS.web}`,
      56, doc.page.height - 56, { width: inner, align: 'center', lineBreak: false },
    );
  }, { Title: `${model.title} ${model.number}`, Author: LIFESKILLS.name });
}

export async function buildBoxReceiptPdf(input) {
  return renderBoxReceiptPdf(buildBoxReceiptModel(input));
}

// ---------------------------------------------------------------------------
// 2. Teilnahmebestätigung
// ---------------------------------------------------------------------------

export function buildBoxCertificateModel({ booking, course, tutor, verifyUrl }) {
  const outcomes = (Array.isArray(course.learning_outcomes) ? course.learning_outcomes : [])
    .map((o) => String(o || '').trim()).filter(Boolean).slice(0, 6);
  const multi = boxSessionCount(course) > 1;
  return {
    title: 'Teilnahmebestätigung',
    intro: 'Hiermit wird bestätigt, dass',
    participant: String(booking.buyer_name || '').trim(),
    statement: multi
      ? `ab ${formatBoxDateLong(course.start_at)} an der folgenden Live-Kursreihe teilgenommen hat:`
      : `am ${formatBoxDateLong(course.start_at)} am folgenden Live-Kurs teilgenommen hat:`,
    courseTitle: course.title,
    facts: [
      { label: multi ? 'Start' : 'Datum', value: `${formatBoxDateLong(course.start_at)}, ${formatBoxTimeRange(course.start_at, course.duration_minutes)}` },
      multi
        ? { label: 'Termine', value: `${formatBoxSessions(course)} · ${formatBoxDuration(boxTotalMinutes(course))} gesamt` }
        : { label: 'Dauer', value: formatBoxDuration(course.duration_minutes) },
      { label: 'Durchführung', value: boxLocationLabel(course) },
      { label: 'Kursleitung', value: String(tutor?.display_name || '').trim() },
    ].filter((f) => f.value),
    outcomesHeading: outcomes.length ? 'Inhalte und Lernziele' : null,
    outcomes,
    verification: { label: 'Verifikations-Code', code: booking.certificate_hash, url: verifyUrl },
    disclaimer: 'Diese Teilnahmebestätigung bestätigt die Teilnahme am oben genannten Kurs. Sie ist kein staatlich anerkannter Abschluss und keine geprüfte Qualifikation.',
    issuer: `Ausgestellt über ${LIFESKILLS.brand} (${LIFESKILLS.name}) im Auftrag der Kursleitung.`,
  };
}

export function renderBoxCertificatePdf(model) {
  return pdfBuffer((doc) => {
    const width = doc.page.width;
    const inner = width - 112;
    header(doc, model.title);

    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(30).text(model.title, 56, 120, { width: inner, align: 'center' });
    doc.moveDown(1.2);
    doc.fillColor(GREY).font('Helvetica').fontSize(12).text(model.intro, { width: inner, align: 'center' });
    doc.moveDown(0.5);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(22).text(model.participant, { width: inner, align: 'center' });
    doc.moveDown(0.5);
    doc.fillColor(GREY).font('Helvetica').fontSize(12).text(model.statement, { width: inner, align: 'center' });
    doc.moveDown(0.8);
    doc.fillColor(ORANGE).font('Helvetica-Bold').fontSize(18).text(model.courseTitle, { width: inner, align: 'center' });

    let y = doc.y + 28;
    doc.moveTo(56, y).lineTo(56 + inner, y).strokeColor('#E5E7EB').stroke();
    y += 14;
    for (const fact of model.facts) {
      doc.fillColor(LIGHT).font('Helvetica').fontSize(9).text(fact.label.toUpperCase(), 56, y, { width: 120 });
      doc.fillColor(DARK).fontSize(11).text(fact.value, 180, y, { width: inner - 124 });
      y = doc.y + 8;
    }

    if (model.outcomesHeading) {
      y += 8;
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text(model.outcomesHeading, 56, y);
      doc.font('Helvetica').fontSize(11).fillColor(GREY);
      model.outcomes.forEach((o) => doc.text(`•  ${o}`, 64, doc.y + 3, { width: inner - 8 }));
      y = doc.y;
    }

    const boxTop = Math.max(y + 30, doc.page.height - 230);
    doc.roundedRect(56, boxTop, inner, 64, 8).fillAndStroke('#F9FAFB', '#E5E7EB');
    doc.fillColor(LIGHT).font('Helvetica').fontSize(8).text(model.verification.label.toUpperCase(), 72, boxTop + 12);
    doc.fillColor(DARK).font('Courier-Bold').fontSize(10).text(model.verification.code, 72, boxTop + 24, { width: inner - 32 });
    if (model.verification.url) {
      doc.fillColor(GREY).font('Helvetica').fontSize(8).text(`Prüfen: ${model.verification.url}`, 72, boxTop + 44, { width: inner - 32, lineBreak: false });
    }

    doc.fillColor(GREY).font('Helvetica').fontSize(9)
      .text(model.disclaimer, 56, boxTop + 84, { width: inner, align: 'center' })
      .moveDown(0.4)
      .text(model.issuer, { width: inner, align: 'center' });

    doc.fillColor(LIGHT).fontSize(8).text(
      `${LIFESKILLS.name} · ${LIFESKILLS.street} · ${LIFESKILLS.city} · ${LIFESKILLS.web}`,
      56, doc.page.height - 56, { width: inner, align: 'center', lineBreak: false },
    );
  }, { Title: `${model.title} – ${model.courseTitle}`, Author: LIFESKILLS.name });
}

export async function buildBoxCertificatePdf(input) {
  return renderBoxCertificatePdf(buildBoxCertificateModel(input));
}

/**
 * Kursende = Start + Dauer; bei Kursreihen das geschätzte Ende des letzten
 * Termins (ein Termin pro Woche, siehe boxCourseEndEstimate).
 */
export function boxCourseEndsAt(course) {
  return boxCourseEndEstimate(course);
}
