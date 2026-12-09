import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { getRequiredSanitizedEnv } from './_lib/env.js';
import { getBaseUrl } from './_lib/base-url.js';
import { getEmailConfig } from './_lib/email-config.js';
import { normalizeCaptureCourses, sendCaptureServiceEmails } from './_lib/capture-service.js';
import {
    calculateCaptureServicePricing,
    includedCaptureServicesForTier,
} from '../src/lib/captureServicePricing.js';

const GENERIC_ERROR = 'Es ist ein Fehler aufgetreten. Bitte versuche es später erneut.';

/** Wie Dashboard und Schreibschutz: abgelaufene Pakete (ausser Enterprise) zählen als Basic. */
function effectiveTier(profile, now = new Date()) {
    const tier = String(profile?.package_tier || 'basic').toLowerCase().trim();
    const expires = profile?.package_expires_at ? new Date(profile.package_expires_at) : null;
    if (tier !== 'enterprise' && expires && expires < now) return 'basic';
    return tier;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const supabaseUrl = process.env.SUPABASE_URL;
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!supabaseUrl || !supabaseServiceKey) {
            return res.status(500).json({ error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' });
        }
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Missing or invalid authorization header' });
        }
        const token = authHeader.replace('Bearer ', '');
        const { data: { user: authUser } = {}, error: authError } = await supabase.auth.getUser(token);
        if (authError || !authUser) {
            return res.status(401).json({ error: 'Ungültiges oder abgelaufenes Token' });
        }
        const userId = authUser.id;
        const userEmail = (authUser.email || '').toLowerCase();

        const normalized = normalizeCaptureCourses(req.body?.courses);
        if (!normalized.ok) {
            return res.status(400).json({ error: normalized.error });
        }
        const { courses } = normalized;

        const { data: profile, error: profileError } = await supabase
            .from('profiles')
            .select('package_tier, package_expires_at, stripe_customer_id, used_capture_services')
            .eq('id', userId)
            .single();
        if (profileError || !profile) {
            console.error('Capture service profile lookup error:', profileError);
            return res.status(500).json({ error: GENERIC_ERROR });
        }

        // Verbindliche Berechnung auf dem Server (Werte aus dem Browser werden ignoriert).
        const includedServices = includedCaptureServicesForTier(effectiveTier(profile));
        const usedServices = Math.max(0, Number(profile.used_capture_services) || 0);
        const pricing = calculateCaptureServicePricing(courses, includedServices - usedServices);

        const baseRequest = {
            user_id: userId,
            user_email: userEmail,
            courses,
            total_courses: courses.length,
            free_courses: pricing.freeCount,
            paid_courses: pricing.paidCount,
            free_units: pricing.freeServiceUnits,
            total_amount: pricing.total,
        };

        // --- Vollständig durch das Kontingent gedeckt -------------------------
        if (pricing.total === 0) {
            const { data: reservation, error: reserveError } = await supabase.rpc('reserve_capture_service_units', {
                p_user_id: userId,
                p_units: pricing.serviceUnits,
                p_included: includedServices,
            });
            const reserved = Array.isArray(reservation) ? reservation[0] : reservation;
            if (reserveError) {
                console.error('Capture service reserve error:', reserveError);
                return res.status(500).json({ error: GENERIC_ERROR });
            }
            if (!reserved?.reserved) {
                return res.status(409).json({
                    error: 'Dein inklusives Kursservice-Kontingent hat sich inzwischen geändert. Bitte lade die Seite neu und prüfe die Bestellung.',
                });
            }

            const { data: request, error: insertError } = await supabase
                .from('capture_service_requests')
                .insert({ ...baseRequest, status: 'paid', paid_at: new Date().toISOString() })
                .select('id, user_email, courses, total_courses, free_courses, paid_courses')
                .single();
            if (insertError || !request) {
                console.error('Capture service request insert error:', insertError);
                // Reservierung zurückgeben, damit kein Kontingent verloren geht.
                const { error: rollbackError } = await supabase.rpc('adjust_capture_service_usage', {
                    p_user_id: userId,
                    p_delta: -pricing.serviceUnits,
                });
                if (rollbackError) console.error('Capture service usage rollback failed:', rollbackError);
                return res.status(500).json({ error: 'Deine Bestellung konnte nicht gespeichert werden. Bitte versuche es erneut.' });
            }

            await sendCaptureServiceEmails({
                resend: new Resend(process.env.RESEND_API_KEY),
                emailConfig: getEmailConfig(),
                customerEmail: userEmail,
                request,
                amountChf: 0,
                labelPrefix: 'capture-service-free',
            });

            return res.status(200).json({
                success: true,
                message: 'Kostenlos gebucht - inkludierte Services verwendet',
                requestId: request.id,
                usedServices: reserved.used_after,
            });
        }

        // --- Zahlung erforderlich ---------------------------------------------
        const stripe = new Stripe(getRequiredSanitizedEnv('STRIPE_SECRET_KEY'));
        let customerId = profile.stripe_customer_id;
        if (!customerId) {
            const customer = await stripe.customers.create({ email: userEmail, metadata: { userId } });
            customerId = customer.id;
            await supabase.from('profiles').update({ stripe_customer_id: customerId }).eq('id', userId);
        }

        // Auftrag zuerst speichern: ohne gespeicherten Auftrag keine Zahlung.
        const { data: request, error: insertError } = await supabase
            .from('capture_service_requests')
            .insert({ ...baseRequest, status: 'pending' })
            .select('id')
            .single();
        if (insertError || !request) {
            console.error('Capture service request insert error:', insertError);
            return res.status(500).json({ error: 'Deine Bestellung konnte nicht gespeichert werden. Bitte versuche es erneut.' });
        }

        const baseUrl = getBaseUrl(req);
        const session = await stripe.checkout.sessions.create({
            customer: customerId,
            line_items: [
                {
                    price_data: {
                        currency: 'chf',
                        product_data: {
                            name: `Kursservice (${courses.length} Einträge)`,
                            description: pricing.freeCount > 0
                                ? `${pricing.paidCount} kostenpflichtige Einträge (${pricing.freeCount} inklusive Kursservice-Einträge bereits angerechnet)`
                                : `${courses.length} Einträge (neue Kurse / Aktualisierungen)`,
                        },
                        unit_amount: Math.round(pricing.total * 100),
                    },
                    quantity: 1,
                },
            ],
            mode: 'payment',
            success_url: `${baseUrl}/dashboard?capture_service=success&request_id=${request.id}`,
            cancel_url: `${baseUrl}/dashboard?capture_service=cancelled`,
            metadata: {
                userId,
                requestId: request.id,
                courseCount: courses.length.toString(),
                freeCount: pricing.freeCount.toString(),
                paidCount: pricing.paidCount.toString(),
                freeUnits: pricing.freeServiceUnits.toString(),
                type: 'capture_service',
            },
        });

        return res.status(200).json({ id: session.id, url: session.url });
    } catch (error) {
        console.error('Capture Service Checkout Error:', error);
        return res.status(500).json({ error: GENERIC_ERROR });
    }
}
