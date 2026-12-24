import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { getDashboardUrl } from './_lib/base-url.js';
import { getEmailConfig, resolveUserEmail, sendEmailOrThrow } from './_lib/email-config.js';
import { getRequiredSanitizedEnv } from './_lib/env.js';
import { COLORS, generateEmailHtml } from './_lib/email-template.js';
import { isKursInABoxServerEnabled } from './_lib/box-course-assist.js';

const EMAIL_TRANSLATIONS = {
  en: {
    student_subject: 'Credit Confirmed: ',
    student_title: 'Credit Added',
    student_body: (course, amount) => `Your booking for <strong>${course}</strong> has been cancelled.<br><br>A credit of <strong>CHF ${amount}</strong> has been added to your KursNavi account.<br>The credit will be automatically applied to your next booking.`,
    student_body_free: (course) => `Your booking for <strong>${course}</strong> has been cancelled.<br><br>Because the course was free, no credit was added.`,
    teacher_subject: 'Booking Cancelled: ',
    teacher_title: 'Booking Cancelled',
    teacher_body: (email, course) => `<strong>${email}</strong> has cancelled their booking for <strong>${course}</strong>.<br>The cancellation was processed automatically per the platform policy.`,
    cta: 'Go to Dashboard'
  },
  de: {
    student_subject: 'Guthaben gutgeschrieben: ',
    student_title: 'Guthaben erhalten',
    student_body: (course, amount) => `Deine Buchung für <strong>${course}</strong> wurde storniert.<br><br>Dir wurde ein Guthaben von <strong>CHF ${amount}</strong> auf deinem KursNavi-Konto gutgeschrieben.<br>Das Guthaben wird automatisch bei deiner nächsten Buchung verrechnet.`,
    student_body_free: (course) => `Deine Buchung für <strong>${course}</strong> wurde storniert.<br><br>Da der Kurs kostenlos war, wurde kein Guthaben erstellt.`,
    teacher_subject: 'Buchung storniert: ',
    teacher_title: 'Buchung storniert',
    teacher_body: (email, course) => `<strong>${email}</strong> hat die Buchung für <strong>${course}</strong> storniert.<br>Die Stornierung wurde automatisch gemäss der Plattform-Richtlinie verarbeitet.`,
    cta: 'Zum Dashboard'
  },
  fr: {
    student_subject: 'Crédit confirmé : ',
    student_title: 'Crédit ajouté',
    student_body: (course, amount) => `Votre réservation pour <strong>${course}</strong> a été annulée.<br><br>Un crédit de <strong>CHF ${amount}</strong> a été ajouté à votre compte KursNavi.<br>Le crédit sera automatiquement déduit lors de votre prochaine réservation.`,
    student_body_free: (course) => `Votre réservation pour <strong>${course}</strong> a été annulée.<br><br>Comme le cours était gratuit, aucun crédit n'a été ajouté.`,
    teacher_subject: 'Réservation annulée : ',
    teacher_title: 'Réservation annulée',
    teacher_body: (email, course) => `<strong>${email}</strong> a annulé sa réservation pour <strong>${course}</strong>.<br>L'annulation a été traitée automatiquement selon la politique de la plateforme.`,
    cta: 'Voir le tableau de bord'
  },
  it: {
    student_subject: 'Credito confermato: ',
    student_title: 'Credito aggiunto',
    student_body: (course, amount) => `La tua prenotazione per <strong>${course}</strong> è stata annullata.<br><br>Un credito di <strong>CHF ${amount}</strong> è stato aggiunto al tuo conto KursNavi.<br>Il credito verrà detratto automaticamente dalla prossima prenotazione.`,
    student_body_free: (course) => `La tua prenotazione per <strong>${course}</strong> è stata annullata.<br><br>Poiché il corso era gratuito, non è stato aggiunto alcun credito.`,
    teacher_subject: 'Prenotazione annullata: ',
    teacher_title: 'Prenotazione annullata',
    teacher_body: (email, course) => `<strong>${email}</strong> ha annullato la prenotazione per <strong>${course}</strong>.<br>L'annullamento è stato elaborato automaticamente secondo la politica della piattaforma.`,
    cta: 'Vai alla dashboard'
  }
};

// Neue AGB (nur mit Schalter ENABLE_KURS_IN_A_BOX): Rückerstattung in Geld
// auf das ursprüngliche Zahlungsmittel statt Plattform-Guthaben.
const MONEY_REFUND_EMAIL = {
  en: {
    subject: 'Refund initiated: ',
    title: 'Your refund is on its way',
    body: (course, amount) => `Your booking for <strong>${course}</strong> has been cancelled.<br><br><strong>CHF ${amount}</strong> will be refunded to your original payment method (e.g. TWINT or card). Depending on your bank, it may take a few days until the amount is visible.`,
    creditPart: (amount) => `<br><br>The part you had paid with existing KursNavi credit (CHF ${amount}) is back in your account.`,
  },
  de: {
    subject: 'Rückerstattung veranlasst: ',
    title: 'Deine Rückerstattung ist unterwegs',
    body: (course, amount) => `Deine Buchung für <strong>${course}</strong> wurde storniert.<br><br><strong>CHF ${amount}</strong> werden auf dein ursprüngliches Zahlungsmittel (z. B. TWINT oder Karte) zurückerstattet. Je nach Bank dauert es einige Tage, bis der Betrag sichtbar ist.`,
    creditPart: (amount) => `<br><br>Den Teil, den du mit bestehendem KursNavi-Guthaben bezahlt hattest (CHF ${amount}), haben wir deinem Konto wieder zugerechnet.`,
  },
  fr: {
    subject: 'Remboursement initié : ',
    title: 'Votre remboursement est en route',
    body: (course, amount) => `Votre réservation pour <strong>${course}</strong> a été annulée.<br><br><strong>CHF ${amount}</strong> seront remboursés sur votre moyen de paiement d'origine (p. ex. TWINT ou carte). Selon votre banque, quelques jours peuvent être nécessaires.`,
    creditPart: (amount) => `<br><br>La part payée avec votre crédit KursNavi existant (CHF ${amount}) a été restituée sur votre compte.`,
  },
  it: {
    subject: 'Rimborso avviato: ',
    title: 'Il tuo rimborso è in arrivo',
    body: (course, amount) => `La tua prenotazione per <strong>${course}</strong> è stata annullata.<br><br><strong>CHF ${amount}</strong> verranno rimborsati sul metodo di pagamento originale (ad es. TWINT o carta). A seconda della banca possono essere necessari alcuni giorni.`,
    creditPart: (amount) => `<br><br>La parte pagata con il credito KursNavi esistente (CHF ${amount}) è stata riaccreditata sul tuo conto.`,
  },
};

/**
 * Stornierung mit Rückerstattung aufs ursprüngliche Zahlungsmittel.
 * Erst die Buchung bedingt auf «refunded» setzen (nur ein Aufruf gewinnt),
 * dann Stripe erstatten; scheitert Stripe, wird der Status zurückgesetzt.
 * Ein mit altem Guthaben bezahlter Anteil geht zurück aufs Guthaben — das war
 * dessen ursprüngliches Zahlungsmittel.
 */
export async function refundBookingToOriginalPayment({
  stripe, supabase, booking, bookingId, userId, stripePaidCents, creditUsedCents, courseTitle,
}) {
  const refundedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabase
    .from('bookings')
    .update({ status: 'refunded', refunded_at: refundedAt })
    .eq('id', bookingId)
    .eq('user_id', userId)
    .eq('status', 'confirmed')
    .select('ticket_period_id')
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) {
    return { already_processed: true, ticket_period_id: booking.ticket_period_id, refunded_cents: 0, credit_restored_cents: 0 };
  }

  if (stripePaidCents > 0 && booking.stripe_payment_intent_id) {
    try {
      await stripe.refunds.create(
        {
          payment_intent: booking.stripe_payment_intent_id,
          amount: stripePaidCents,
          reason: 'requested_by_customer',
          metadata: { booking_id: bookingId, reason: 'auto_cancellation' },
        },
        { idempotencyKey: `refund-booking-${bookingId}` },
      );
    } catch (stripeError) {
      await supabase.from('bookings').update({ status: 'confirmed', refunded_at: null }).eq('id', bookingId).eq('status', 'refunded');
      throw stripeError;
    }
  }

  let newBalanceCents = null;
  if (creditUsedCents > 0) {
    const { data: creditResult, error: creditError } = await supabase.rpc('add_credit', {
      p_user_id: userId,
      p_amount_cents: creditUsedCents,
      p_type: 'cancellation_credit',
      p_reference_booking_id: bookingId,
      p_description: `Stornierung (mit Guthaben bezahlter Anteil): ${courseTitle}`,
    });
    if (creditError) console.error('Restoring paid-by-credit part failed:', creditError);
    else newBalanceCents = creditResult?.[0]?.new_balance_cents ?? null;
  }

  return {
    already_processed: false,
    ticket_period_id: claimed.ticket_period_id ?? booking.ticket_period_id,
    refunded_cents: stripePaidCents,
    credit_restored_cents: creditUsedCents,
    new_balance_cents: newBalanceCents,
  };
}

function isWithinAutoRefundWindow(booking) {
  return (
    booking.status === 'confirmed' &&
    booking.auto_refund_until !== null &&
    new Date() < new Date(booking.auto_refund_until)
  );
}

async function cancelFreeBooking({ supabase, bookingId, userId, fallbackTicketPeriodId }) {
  const { data: updatedBooking, error: bookingUpdateError } = await supabase
    .from('bookings')
    .update({
      status: 'refunded',
      refunded_at: new Date().toISOString()
    })
    .eq('id', bookingId)
    .eq('user_id', userId)
    .eq('status', 'confirmed')
    .select('ticket_period_id')
    .maybeSingle();

  if (bookingUpdateError) {
    throw bookingUpdateError;
  }

  if (updatedBooking) {
    return {
      new_balance_cents: 0,
      ticket_period_id: updatedBooking.ticket_period_id ?? fallbackTicketPeriodId,
      already_processed: false
    };
  }

  const { data: currentBooking, error: currentBookingError } = await supabase
    .from('bookings')
    .select('status, refunded_at, ticket_period_id')
    .eq('id', bookingId)
    .eq('user_id', userId)
    .maybeSingle();

  if (currentBookingError) {
    throw currentBookingError;
  }

  return {
    new_balance_cents: 0,
    ticket_period_id: currentBooking?.ticket_period_id ?? fallbackTicketPeriodId,
    already_processed: currentBooking?.status === 'refunded' || !!currentBooking?.refunded_at
  };
}

async function refundBookingToCreditFallback({
  supabase,
  bookingId,
  userId,
  amountCents,
  description,
  fallbackTicketPeriodId
}) {
  const { data: currentBooking, error: currentBookingError } = await supabase
    .from('bookings')
    .select('status, refunded_at, ticket_period_id')
    .eq('id', bookingId)
    .eq('user_id', userId)
    .maybeSingle();

  if (currentBookingError) {
    throw currentBookingError;
  }

  if (!currentBooking) {
    throw new Error(`Booking not found: ${bookingId}`);
  }

  if (currentBooking.status === 'refunded' || currentBooking.refunded_at) {
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('credit_balance_cents')
      .eq('id', userId)
      .single();

    if (profileError) {
      throw profileError;
    }

    return {
      new_balance_cents: profile?.credit_balance_cents || 0,
      ticket_period_id: currentBooking.ticket_period_id ?? fallbackTicketPeriodId,
      already_processed: true
    };
  }

  const { data: creditResult, error: creditError } = await supabase.rpc('add_credit', {
    p_user_id: userId,
    p_amount_cents: amountCents,
    p_type: 'cancellation_credit',
    p_reference_booking_id: bookingId,
    p_description: description
  });

  if (creditError) {
    throw creditError;
  }

  const newBalanceCents = creditResult?.[0]?.new_balance_cents || 0;

  const { data: updatedBooking, error: bookingUpdateError } = await supabase
    .from('bookings')
    .update({
      status: 'refunded',
      refunded_at: new Date().toISOString()
    })
    .eq('id', bookingId)
    .eq('user_id', userId)
    .eq('status', 'confirmed')
    .select('ticket_period_id')
    .maybeSingle();

  if (bookingUpdateError) {
    await supabase.rpc('add_credit', {
      p_user_id: userId,
      p_amount_cents: -amountCents,
      p_type: 'booking_deduction',
      p_reference_booking_id: bookingId,
      p_description: 'Rollback: Buchung konnte nicht storniert werden'
    });
    throw bookingUpdateError;
  }

  if (!updatedBooking) {
    return {
      new_balance_cents: newBalanceCents,
      ticket_period_id: currentBooking.ticket_period_id ?? fallbackTicketPeriodId,
      already_processed: true
    };
  }

  return {
    new_balance_cents: newBalanceCents,
    ticket_period_id: updatedBooking.ticket_period_id ?? fallbackTicketPeriodId,
    already_processed: false
  };
}

async function handleMoneyRefund({
  res, stripe, supabase, resend, emailConfig, dashboardUrl,
  booking, bookingId, userId, stripePaidCents, creditUsedCents, courseTitle,
}) {
  let meta;
  try {
    meta = await refundBookingToOriginalPayment({
      stripe, supabase, booking, bookingId, userId, stripePaidCents, creditUsedCents, courseTitle,
    });
  } catch (refundError) {
    console.error('Money refund failed:', refundError?.message || refundError);
    return res.status(502).json({ error: 'Die Rückerstattung über den Zahlungsanbieter hat nicht geklappt. Bitte versuche es in einem Moment erneut.' });
  }

  const refundChf = (stripePaidCents / 100).toFixed(2);
  const creditChf = (creditUsedCents / 100).toFixed(2);
  const payload = {
    success: true,
    refund_method: 'original_payment',
    refund_amount_chf: refundChf,
    credit_amount_chf: creditChf,
    new_balance_chf: meta.new_balance_cents != null ? (meta.new_balance_cents / 100).toFixed(2) : undefined,
  };
  if (meta.already_processed) {
    return res.status(200).json({ ...payload, message: 'Buchung war bereits storniert', already_processed: true });
  }

  if (meta.ticket_period_id) {
    const { error: releaseError } = await supabase.rpc('release_ticket', { p_period_id: meta.ticket_period_id });
    if (releaseError) console.error('Ticket release failed:', releaseError);
  }

  const { data: userProfile } = await supabase.from('profiles').select('email, language').eq('id', userId).single();
  const studentEmail = await resolveUserEmail(supabase, userId, userProfile?.email);
  const lang = userProfile?.language || 'de';
  const texts = MONEY_REFUND_EMAIL[lang] || MONEY_REFUND_EMAIL.de;
  if (studentEmail) {
    try {
      await sendEmailOrThrow(resend, 'refund-booking-student-money', {
        from: emailConfig.from,
        to: studentEmail,
        subject: `${texts.subject}${courseTitle}`,
        html: generateEmailHtml(
          texts.title,
          texts.body(courseTitle, refundChf) + (creditUsedCents > 0 ? texts.creditPart(creditChf) : ''),
          (EMAIL_TRANSLATIONS[lang] || EMAIL_TRANSLATIONS.de).cta,
          dashboardUrl,
        ),
      });
    } catch (emailErr) {
      console.error('Student refund email failed:', emailErr);
    }
  }

  if (booking.courses?.user_id) {
    const { data: teacherProfile } = await supabase.from('profiles').select('email, language').eq('id', booking.courses.user_id).single();
    const teacherEmail = await resolveUserEmail(supabase, booking.courses.user_id, teacherProfile?.email);
    if (teacherEmail) {
      const tTexts = EMAIL_TRANSLATIONS[teacherProfile?.language || 'de'] || EMAIL_TRANSLATIONS.de;
      try {
        await sendEmailOrThrow(resend, 'refund-booking-teacher', {
          from: emailConfig.from,
          to: teacherEmail,
          subject: `${tTexts.teacher_subject}${courseTitle}`,
          html: generateEmailHtml(tTexts.teacher_title, tTexts.teacher_body(studentEmail || 'Ein Teilnehmer', courseTitle), tTexts.cta, dashboardUrl),
        });
      } catch (emailErr) {
        console.error('Teacher cancellation notification failed:', emailErr);
      }
    }
  }

  return res.status(200).json({ ...payload, message: 'Buchung storniert — Rückerstattung aufs ursprüngliche Zahlungsmittel' });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const stripe = new Stripe(getRequiredSanitizedEnv('STRIPE_SECRET_KEY'));
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const emailConfig = getEmailConfig();
  const dashboardUrl = getDashboardUrl(req);

  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid authorization header' });
    }
    const token = authHeader.replace('Bearer ', '');
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authUser) {
      return res.status(401).json({ error: 'Ungueltiges oder abgelaufenes Token' });
    }

    const { bookingId } = req.body;
    const userId = authUser.id;

    if (!bookingId) {
      return res.status(400).json({ error: 'bookingId is required' });
    }

    const { data: booking, error: bookingError } = await supabase
      .from('bookings')
      .select('*, courses (id, title, price, user_id), course_events (id, start_date)')
      .eq('id', bookingId)
      .eq('user_id', userId)
      .single();

    if (bookingError || !booking) {
      return res.status(404).json({ error: 'Buchung nicht gefunden' });
    }

    if (booking.status === 'refunded' || booking.refunded_at) {
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('credit_balance_cents')
        .eq('id', userId)
        .single();

      if (profileError) {
        console.error('Profile lookup after already-refunded booking failed:', profileError);
        return res.status(500).json({ error: 'Interner Fehler' });
      }

      const alreadyRefundedAmountCents = Math.max(
        booking.credit_used_cents || 0,
        Math.round((Number(booking.courses?.price) || 0) * 100)
      );

      return res.status(200).json({
        success: true,
        message: 'Buchung war bereits storniert',
        credit_amount_chf: (alreadyRefundedAmountCents / 100).toFixed(2),
        new_balance_chf: ((profile?.credit_balance_cents || 0) / 100).toFixed(2),
        credit_added: false,
        already_processed: true
      });
    }

    if (booking.status !== 'confirmed') {
      return res.status(400).json({ error: 'Buchung ist nicht aktiv' });
    }

    if (!isWithinAutoRefundWindow(booking)) {
      return res.status(400).json({
        error: 'Automatische Stornierung nicht mehr möglich. Du kannst stattdessen eine Kulanzanfrage an den Anbieter senden.',
        goodwill_available: true
      });
    }

    const coursePriceCents = Math.round((Number(booking.courses?.price) || 0) * 100);
    const creditUsedCents = booking.credit_used_cents || 0;
    let stripePaidCents = 0;

    if (booking.stripe_payment_intent_id) {
      try {
        const pi = await stripe.paymentIntents.retrieve(booking.stripe_payment_intent_id);
        stripePaidCents = pi.amount_received || 0;
      } catch (stripeError) {
        console.error('PI lookup failed, falling back to stored values:', stripeError?.message);
        stripePaidCents = Math.max(coursePriceCents - creditUsedCents, 0);
      }
    }

    const creditAmountCents = creditUsedCents + stripePaidCents;
    const courseTitle = booking.courses?.title || 'Kurs';
    let refundMeta;

    if (isKursInABoxServerEnabled() && creditAmountCents > 0) {
      return await handleMoneyRefund({
        req, res, stripe, supabase, resend, emailConfig, dashboardUrl,
        booking, bookingId, userId, stripePaidCents, creditUsedCents, courseTitle,
      });
    }

    if (creditAmountCents > 0) {
      try {
        refundMeta = await refundBookingToCreditFallback({
          supabase,
          bookingId,
          userId,
          amountCents: creditAmountCents,
          description: `Stornierung: ${courseTitle}`,
          fallbackTicketPeriodId: booking.ticket_period_id
        });
      } catch (fallbackError) {
        console.error('Refund fallback failed:', fallbackError);
        return res.status(500).json({ error: 'Gutschrift konnte nicht verarbeitet werden.' });
      }
    } else {
      try {
        refundMeta = await cancelFreeBooking({
          supabase,
          bookingId,
          userId,
          fallbackTicketPeriodId: booking.ticket_period_id
        });
      } catch (freeBookingError) {
        console.error('Free booking cancellation failed:', freeBookingError);
        return res.status(500).json({ error: 'Buchung konnte nicht storniert werden.' });
      }
    }

    const alreadyProcessed = !!refundMeta?.already_processed;

    // Release ticket if applicable
    const ticketPeriodId = refundMeta?.ticket_period_id ?? booking.ticket_period_id;
    if (ticketPeriodId && !alreadyProcessed) {
      const { error: releaseError } = await supabase.rpc('release_ticket', {
        p_period_id: ticketPeriodId
      });
      if (releaseError) {
        console.error('Ticket release failed:', releaseError);
      }
    }

    const creditAmountCHF = (creditAmountCents / 100).toFixed(2);
    const newBalanceCents = refundMeta?.new_balance_cents || 0;

    if (alreadyProcessed) {
      return res.status(200).json({
        success: true,
        message: 'Buchung war bereits storniert',
        credit_amount_chf: creditAmountCHF,
        new_balance_chf: (newBalanceCents / 100).toFixed(2)
      });
    }

    // Send emails
    const { data: userProfile } = await supabase
      .from('profiles')
      .select('email, language')
      .eq('id', userId)
      .single();

    const studentEmail = await resolveUserEmail(supabase, userId, userProfile?.email);
    const studentLang = userProfile?.language || 'de';
    const sTexts = EMAIL_TRANSLATIONS[studentLang] || EMAIL_TRANSLATIONS.de;
    const isFreeCancellation = creditAmountCents <= 0;

    if (studentEmail) {
      try {
        await sendEmailOrThrow(resend, 'refund-booking-student', {
          from: emailConfig.from,
          to: studentEmail,
          subject: `${sTexts.student_subject}${courseTitle}`,
          html: generateEmailHtml(
            sTexts.student_title,
            isFreeCancellation
              ? sTexts.student_body_free(courseTitle)
              : sTexts.student_body(courseTitle, creditAmountCHF),
            sTexts.cta,
            dashboardUrl
          )
        });
      } catch (emailErr) {
        console.error('Student credit email failed:', emailErr);
      }
    }

    if (booking.courses?.user_id) {
      const { data: teacherProfile } = await supabase
        .from('profiles')
        .select('email, language')
        .eq('id', booking.courses.user_id)
        .single();

      const teacherEmail = await resolveUserEmail(supabase, booking.courses.user_id, teacherProfile?.email);
      if (teacherEmail) {
        const teacherLang = teacherProfile.language || 'de';
        const tTexts = EMAIL_TRANSLATIONS[teacherLang] || EMAIL_TRANSLATIONS.de;

        try {
          await sendEmailOrThrow(resend, 'refund-booking-teacher', {
            from: emailConfig.from,
            to: teacherEmail,
            subject: `${tTexts.teacher_subject}${courseTitle}`,
            html: generateEmailHtml(
              tTexts.teacher_title,
              tTexts.teacher_body(studentEmail || 'Ein Teilnehmer', courseTitle),
              tTexts.cta,
              dashboardUrl
            )
          });
        } catch (emailErr) {
          console.error('Teacher cancellation notification failed:', emailErr);
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: isFreeCancellation ? 'Buchung storniert' : 'Buchung storniert — Guthaben gutgeschrieben',
      credit_amount_chf: creditAmountCHF,
      new_balance_chf: (newBalanceCents / 100).toFixed(2),
      credit_added: !isFreeCancellation
    });
  } catch (error) {
    console.error('Refund Error:', error);
    return res.status(500).json({ error: 'Interner Fehler' });
  }
}
