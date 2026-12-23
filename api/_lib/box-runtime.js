/**
 * Kurs-in-a-Box: gemeinsame Laufzeit-Helfer für api/box/*.
 */
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';

export function getBoxServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

/** Resend-Client oder null (dann wird nichts versendet, der Fluss läuft weiter). */
export function getBoxResend() {
  const key = String(process.env.RESEND_API_KEY || '').trim();
  return key ? new Resend(key) : null;
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  try {
    return JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : (req.body || '{}'));
  } catch {
    return {};
  }
}

export async function authenticateBearer(req, supabase) {
  const header = String(req.headers?.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  return data.user;
}
